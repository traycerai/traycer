param(
    [Parameter(Mandatory)] [ValidateSet('register', 'disable', 'remove', 'suspend', 'resume', 'observe-limited-stop', 'observe-instance', 'stop-instance')] [string] $Action,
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
if ($Action -in @('observe-limited-stop', 'observe-instance', 'stop-instance')) {
    $taskName = "Host-Dev-Restoreproof-$id"
    $taskFolder = '\Traycer'
    $taskPath = '\Traycer\'
    $capturedPath = Join-Path $Root 'captured-instance.json'
    if (-not [IO.File]::Exists($capturedPath)) {
        throw 'The captured disposable task instance is missing.'
    }
    $captured = [IO.File]::ReadAllText($capturedPath) | ConvertFrom-Json
    try {
        $expectedGuid = [Guid]::ParseExact([string]$captured.guid, 'B')
        $expectedEnginePid = [int]$captured.enginePid
        if ($expectedEnginePid -le 0) { throw 'Invalid EnginePID' }
    } catch {
        throw 'The captured disposable task instance is invalid.'
    }
    if ($Action -eq 'stop-instance') {
        $scheduler = New-Object -ComObject 'Schedule.Service'
        $scheduler.Connect()
        $registered = $scheduler.GetFolder($taskFolder).GetTask($taskName)
        $instances = $registered.GetInstances(0)
        $matching = @()
        for ($index = 1; $index -le $instances.Count; $index++) {
            $instance = $instances.Item($index)
            if ([Guid]::Parse($instance.InstanceGuid) -eq $expectedGuid) {
                $matching += $instance
            }
        }
        if (
            $registered.State -ne 4 -or
            $instances.Count -ne 1 -or
            $matching.Count -ne 1 -or
            [int]$matching[0].EnginePID -ne $expectedEnginePid
        ) {
            throw 'The captured task instance is no longer the one running instance.'
        }
        $matching[0].Stop()
        [Console]::Out.Write('stopped')
        return
    }
    if ($Action -eq 'observe-instance') {
        if (-not ('ProofTokenElevation' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ProofTokenElevation {
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int informationClass,
        out int information, int informationLength, out int returnLength);
    public static int GetType(IntPtr token) {
        int value, returned;
        if (!GetTokenInformation(token, 18, out value, sizeof(int), out returned))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return value;
    }
}
'@
        }
        $result = @{
            tokenLimited = $false
            taskRunning = $false
            instanceVisible = $false
            stopAttempted = $false
            stopAllowed = $false
        }
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $result.tokenLimited = ([ProofTokenElevation]::GetType($identity.Token) -eq 3)
        $scheduler = New-Object -ComObject 'Schedule.Service'
        $scheduler.Connect()
        $registered = $scheduler.GetFolder($taskFolder).GetTask($taskName)
        $result.taskRunning = ($registered.State -eq 4)
        $instances = $registered.GetInstances(0)
        $matching = @()
        for ($index = 1; $index -le $instances.Count; $index++) {
            $instance = $instances.Item($index)
            if ([Guid]::Parse($instance.InstanceGuid) -eq $expectedGuid) {
                $matching += $instance
            }
        }
        $result.instanceVisible = (
            $instances.Count -eq 1 -and
            $matching.Count -eq 1 -and
            [int]$matching[0].EnginePID -eq $expectedEnginePid
        )
        if ($result.tokenLimited -and $result.taskRunning -and $result.instanceVisible) {
            $result.stopAttempted = $true
            try {
                $matching[0].Stop()
                $result.stopAllowed = $true
            } catch {
                $errorCode = $_.Exception
                if ($errorCode.InnerException) { $errorCode = $errorCode.InnerException }
                if ($errorCode.HResult -notin @([int]0x80070005, [int]0x8004130B)) {
                    throw
                }
            }
        }
        $resultPath = Join-Path $Root 'limited-observer-result.json'
        $temporary = [IO.Path]::ChangeExtension($resultPath, '.tmp')
        [IO.File]::WriteAllText($temporary, (ConvertTo-Json -InputObject $result -Compress), [Text.UTF8Encoding]::new($false))
        [IO.File]::Move($temporary, $resultPath)
        return
    }
    $observerName = "Restoreproof-Limited-$id"
    $observerDescription = "Traycer restoreproof limited observer $id"
    $principalName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $scriptLiteral = "'" + $PSCommandPath.Replace("'", "''") + "'"
    $rootLiteral = "'" + $Root.Replace("'", "''") + "'"
    $observerScript = "& $scriptLiteral -Action observe-instance -Root $rootLiteral"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($observerScript))
    $powerShell = Join-Path $PSHOME 'powershell.exe'
    $observerAction = New-ScheduledTaskAction -Execute $powerShell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded"
    $observerTrigger = New-ScheduledTaskTrigger -AtLogOn -User $principalName
    $observerPrincipal = New-ScheduledTaskPrincipal -UserId $principalName -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskPath $taskPath -TaskName $observerName -Description $observerDescription -Action $observerAction -Trigger $observerTrigger -Principal $observerPrincipal | Out-Null
    try {
        $observer = Get-ScheduledTask -TaskPath $taskPath -TaskName $observerName
        if ($observer.Description -cne $observerDescription -or
            $observer.Principal.LogonType -ne 'Interactive' -or
            $observer.Principal.RunLevel -ne 'Limited') {
            throw 'The limited observer task principal was not retained.'
        }
        Start-ScheduledTask -TaskPath $taskPath -TaskName $observerName
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $resultPath = Join-Path $Root 'limited-observer-result.json'
        while (-not [IO.File]::Exists($resultPath) -and $clock.Elapsed.TotalSeconds -lt 20) {
            Start-Sleep -Milliseconds 50
        }
        if (-not [IO.File]::Exists($resultPath)) {
            throw 'The limited observer did not report its result.'
        }
        [Console]::Out.Write([IO.File]::ReadAllText($resultPath))
    } finally {
        try { Stop-ScheduledTask -TaskPath $taskPath -TaskName $observerName -ErrorAction SilentlyContinue } catch { }
        Unregister-ScheduledTask -TaskPath $taskPath -TaskName $observerName -Confirm:$false -ErrorAction SilentlyContinue
    }
    return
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
if ($Action -eq 'remove') {
    $observerName = "Restoreproof-Limited-$id"
    $observerDescription = "Traycer restoreproof limited observer $id"
    try {
        $observer = Get-ScheduledTask -TaskPath $taskPath -TaskName $observerName -ErrorAction Stop
    } catch {
        if ($_.FullyQualifiedErrorId -notmatch '^CmdletizationQuery_NotFound(?:_Task(?:Name|Path))?,Get-ScheduledTask$') { throw }
        $observer = $null
    }
    if ($null -ne $observer) {
        if ($observer.Description -cne $observerDescription) {
            throw 'The limited observer task could not be identified for cleanup.'
        }
        Stop-ScheduledTask -InputObject $observer -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -InputObject $observer -Confirm:$false
    }
}
# Task Scheduler can exit without joining detached descendants. The
# supervisor must exit before the runtime so it cannot launch another one.
$clock = [Diagnostics.Stopwatch]::StartNew()
foreach ($role in @('supervisor', 'runtime', 'supervisor-wrapper', 'task-launcher')) {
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
                if ($process.HasExited -or -not (Test-ProofProcessCreationTime $process $created)) { continue }
                $remaining = [Math]::Max(0, $proofProcessTerminationTimeoutMilliseconds - $clock.ElapsedMilliseconds)
                if ($remaining -le 0) { throw 'The fixture teardown deadline expired before process-tree termination.' }
                Stop-ProofProcessTree $process ([int]$remaining)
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
