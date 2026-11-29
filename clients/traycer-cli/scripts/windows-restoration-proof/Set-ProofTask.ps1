param(
    [Parameter(Mandatory)] [ValidateSet('register', 'disable', 'remove', 'suspend', 'resume')] [string] $Action,
    [Parameter(Mandatory)] [string] $Root,
    [int] $RestartPid,
    [switch] $WaitForHelperExit
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'Proof-Process.ps1')
if (((Get-Item -LiteralPath $Root).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'The disposable scheduler fixture must be a real directory.'
}
$id = [IO.File]::ReadAllText((Join-Path $Root 'fixture.id'))
if ($id -cnotmatch '^[a-f0-9]{32}$' -or
    [IO.Path]::GetFileName($Root) -cne "traycer-win-restore-$id") {
    throw 'The disposable scheduler fixture path is invalid.'
}
if ($Action -in @('suspend', 'resume')) {
    if ($RestartPid -le 0) { throw 'A disposable restart process is required.' }
    $scratch = Join-Path $Root 'scratch'
    $arms = @(Get-ChildItem -LiteralPath $scratch -Filter '*.armed' -File |
        Where-Object { $_.Name -cmatch "^traycer-cli-finalize-dev-[0-9]+-$RestartPid-[a-f0-9]+\.armed$" })
    if ($arms.Count -ne 1) { throw 'The disposable helper arm was not identified.' }
    $helperPid = [int] [IO.File]::ReadAllText($arms[0].FullName)
    $script = [IO.Path]::ChangeExtension($arms[0].FullName, '.ps1')
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DisposableHelper {
    [DllImport("ntdll.dll")]
    public static extern int NtSuspendProcess(IntPtr process);
    [DllImport("ntdll.dll")]
    public static extern int NtResumeProcess(IntPtr process);
}
'@
    $process = [Diagnostics.Process]::GetProcessById($helperPid)
    try {
        $handle = $process.Handle
        $listed = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$helperPid" -OperationTimeoutSec 15
        if ($null -eq $listed -or -not $listed.CommandLine -or
            -not $listed.CommandLine.Contains('"' + $script + '"') -or $process.HasExited -or
            -not (Test-ProofProcessCreationTime $process $listed.CreationDate)) {
            throw 'The disposable helper process does not own the arm.'
        }
        $result = if ($Action -eq 'suspend') {
            [DisposableHelper]::NtSuspendProcess($handle)
        } else {
            [DisposableHelper]::NtResumeProcess($handle)
        }
        if ($result -ne 0) { throw 'The disposable helper fault could not be controlled.' }
        if ($Action -eq 'resume' -and $WaitForHelperExit) {
            if (-not $process.WaitForExit(60000)) { throw 'The identified fixture helper is still running.' }
            Remove-Item -LiteralPath (Join-Path $Root 'suspended-helper-restart.pid') -ErrorAction Stop
        }
    } finally { $process.Dispose() }
    return
}
$taskPath = '\Traycer\'
$name = "Host-Dev-Restoreproof-$id"
$description = "Traycer Host (Dev restoreproof-$id)"
try {
    $task = Get-ScheduledTask -TaskPath $taskPath -TaskName $name -ErrorAction Stop
} catch {
    if ($_.FullyQualifiedErrorId -notmatch '^CmdletizationQuery_NotFound(?:_Task(?:Name|Path))?,Get-ScheduledTask$') { throw }
    $task = $null
}
if ($Action -eq 'register') {
    if ($null -ne $task) { throw 'The disposable scheduler task already exists.' }
    $xml = [IO.File]::ReadAllText((Join-Path $Root 'task.xml'))
    [xml] $definition = $xml
    if ($definition.Task.RegistrationInfo.Description -cne $description) {
        throw 'The disposable scheduler definition has the wrong identity.'
    }
    Register-ScheduledTask -TaskPath $taskPath -TaskName $name -Xml $xml | Out-Null
    return
}
if ($null -ne $task -and $task.Description -cne $description) {
    throw 'The disposable scheduler task could not be identified.'
}
if ($Action -eq 'disable') {
    if ($null -eq $task) { throw 'The disposable scheduler task could not be identified.' }
    Disable-ScheduledTask -InputObject $task | Out-Null
    Stop-ScheduledTask -InputObject $task
    return
}
if ($null -ne $task) {
    Disable-ScheduledTask -InputObject $task | Out-Null
    Stop-ScheduledTask -InputObject $task
    Unregister-ScheduledTask -InputObject $task -Confirm:$false
}
# Task Scheduler can exit without joining detached descendants. The
# supervisor must exit before the runtime so it cannot launch another one.
$clock = [Diagnostics.Stopwatch]::StartNew()
foreach ($role in @('supervisor', 'runtime', 'supervisor-wrapper')) {
    $records = Get-ChildItem -LiteralPath $Root -Filter "$role.*.json" -File
    foreach ($record in $records) {
        if ($record.Name -cnotmatch "^$role\.([1-9][0-9]*)\.json$") {
            throw "Invalid disposable process record: $($record.FullName)"
        }
        $processId = [int]$Matches[1]
        $identity = [IO.File]::ReadAllText($record.FullName) | ConvertFrom-Json
        if ($identity.pid -ne $processId -or
            $identity.processStartIdentity -cnotmatch '^win32:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z)$') {
            throw "Invalid disposable process identity: $($record.FullName)"
        }
        $created = [DateTimeOffset]::ParseExact(
            $Matches[1], "yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal
        ).UtcDateTime
        try {
            $process = [Diagnostics.Process]::GetProcessById($processId)
        } catch [ArgumentException] {
            continue
        }
        try {
            try {
                $null = $process.Handle
                if ($process.HasExited -or $process.StartTime.ToUniversalTime() -ne $created) { continue }
                $process.Kill()
                $remaining = [Math]::Max(0, $proofProcessTerminationTimeoutMilliseconds - $clock.ElapsedMilliseconds)
                if (-not $process.WaitForExit([int]$remaining)) { throw 'Exit was not observed before the teardown deadline.' }
            } catch {
                $stopFailure = $_
                $exited = $false
                try { $exited = $process.HasExited } catch {}
                if (-not $exited) {
                    throw "Could not stop fixture $role (PID $processId, created $created): $($stopFailure.Exception.Message)"
                }
            }
        } finally {
            $process.Dispose()
        }
    }
}
