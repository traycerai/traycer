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
# Ending the task can leave its detached runtime holding the executable.
$runtimeMarker = Join-Path $Root 'fixture-runtime.path'
if (-not [IO.File]::Exists($runtimeMarker)) { return }
$runtime = [IO.Path]::GetFullPath([IO.File]::ReadAllText($runtimeMarker))
$rootPrefix = [IO.Path]::GetFullPath($Root) + [IO.Path]::DirectorySeparatorChar
if (-not $runtime.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
    [IO.Path]::GetFileName($runtime) -ine 'traycer-host.exe') {
    throw 'The runtime cleanup path is outside the disposable fixture.'
}
$clock = [Diagnostics.Stopwatch]::StartNew()
do {
    $running = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='traycer-host.exe'" |
        Where-Object { $_.ExecutablePath -and [string]::Equals($_.ExecutablePath, $runtime, [StringComparison]::OrdinalIgnoreCase) })
    if ($running.Count -eq 0) { return }
    foreach ($fixtureProcess in $running) {
        Stop-ProofProcessInstance $fixtureProcess
    }
    Start-Sleep -Milliseconds 100
} while ($clock.Elapsed.TotalSeconds -lt 10)
throw "The disposable runtime is still present at $runtime"
