[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Kit,
    [Parameter(Mandatory)] [string] $Transcript,
    [string] $RegistryRoot,
    [switch] $DemandStartRecordingPassed,
    [switch] $InJobFallback
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'Proof-Process.ps1')
$transcriptPath = [IO.Path]::GetFullPath($Transcript)
$kitPath = (Get-Item -LiteralPath $Kit).FullName
$powerShell = Join-Path $PSHOME 'powershell.exe'
$ownsRegistry = -not $RegistryRoot
if ($ownsRegistry) {
    $RegistryRoot = Join-Path ([IO.Path]::GetTempPath()) ("proof-registry-" + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($RegistryRoot)
}
$probeRootsPath = Join-Path $RegistryRoot 'lg.roots'
$fixtureRootsPath = Join-Path $RegistryRoot 'fx.roots'
[IO.File]::WriteAllText($probeRootsPath, '', [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText($fixtureRootsPath, '', [Text.UTF8Encoding]::new($false))
$signature = [Guid]::NewGuid().ToString('N')
$probe = "Traycer-Restoration-Logon-$signature"
$probeRoot = Join-Path ([IO.Path]::GetTempPath()) $probe
$marker = Join-Path $probeRoot 'interactive-task-started'
[IO.File]::WriteAllText($transcriptPath, '', [Text.UTF8Encoding]::new($false))
if ($ownsRegistry) { Write-ProofLine "Cleanup registry: $RegistryRoot" $transcriptPath }
[IO.File]::AppendAllText($probeRootsPath, "$probe`t$probeRoot$([Environment]::NewLine)", [Text.UTF8Encoding]::new($false))
$heading = if ($InJobFallback) { 'In-job fallback' } else { 'Armed handoff' }
Write-ProofLine "Windows restoration proof: $heading" $transcriptPath
if ($DemandStartRecordingPassed) {
    Write-ProofLine 'PASS disabled and unreadable task issued no /Run (recording process runner)' $transcriptPath
}

function Invoke-Driver([string] $Case, [string] $Mode) {
    $id = [Guid]::NewGuid().ToString('N')
    $root = Join-Path ([IO.Path]::GetTempPath()) "traycer-win-restore-$id"
    [void][IO.Directory]::CreateDirectory($root)
    [IO.File]::WriteAllText((Join-Path $root 'fixture.id'), $id)
    [IO.File]::AppendAllText($fixtureRootsPath, $root + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    Write-ProofLine "FIXTURE $Case $Mode root=$root" $transcriptPath
    $driverArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        (Join-Path $PSScriptRoot 'Run-RestartCase.ps1'), '-Kit', $kitPath, '-FixtureRoot', $root, '-Case', $Case, '-Mode', $Mode)
    $timeout = Get-ProofDriverTimeoutMilliseconds $Case $Mode
    $driverFailure = $null
    try {
        Invoke-ProofProcess -File $powerShell -Arguments $driverArgs -Case "$Case $Mode driver" `
            -TimeoutMilliseconds $timeout -TranscriptPath $transcriptPath
    } catch {
        $driverFailure = $_
    }
    $cleanupFailure = $null
    try {
        Remove-ProofFixtureRoot $kitPath $root
    } catch {
        $cleanupFailure = $_
    }
    if ($null -ne $driverFailure -and $null -ne $cleanupFailure) {
        throw "Driver failed: $($driverFailure.Exception.Message); fixture cleanup failed: $($cleanupFailure.Exception.Message)"
    }
    if ($null -ne $cleanupFailure) { throw $cleanupFailure }
    if ($null -ne $driverFailure) { throw $driverFailure }
}

$failures = [Collections.Generic.List[string]]::new()
$canRunLogon = $false
try {
    [void][IO.Directory]::CreateDirectory($probeRoot)
    $principal = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $probeCommand = "[IO.File]::WriteAllText('$($marker.Replace("'", "''"))', 'started')"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($probeCommand))
    $action = New-ScheduledTaskAction -Execute $powerShell -Argument "-NoProfile -NonInteractive -EncodedCommand $encoded"
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $principal
    $identity = New-ScheduledTaskPrincipal -UserId $principal -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $probe -Action $action -Trigger $trigger -Principal $identity `
        -Description "Traycer restoration logon probe $signature" | Out-Null
    $probeError = $null
    try {
        Start-ScheduledTask -TaskName $probe
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (-not [IO.File]::Exists($marker) -and $clock.Elapsed.TotalSeconds -lt $proofLogonProbeTimeoutSeconds) {
            Start-Sleep -Milliseconds 100
        }
    } catch {
        $probeError = $_.Exception
    }
    $canRunLogon = [IO.File]::Exists($marker)
    if ($canRunLogon) {
        Write-ProofLine 'PASS Logon probe reached its InteractiveToken marker' $transcriptPath
    } else {
        $probeResult = 'unknown'
        try {
            $probeResult = '0x{0:X8}' -f (Get-ScheduledTaskInfo -TaskName $probe).LastTaskResult
        } catch {
            Write-ProofLine $_.Exception.Message $transcriptPath
        }
        if ($probeResult -eq '0x80041320' -or ($null -ne $probeError -and
            ('0x{0:X8}' -f $probeError.HResult) -eq '0x80041320')) {
            throw 'no interactive task session (0x80041320)'
        } else {
            $detail = if ($null -ne $probeError) { ": $($probeError.Message)" } else { '' }
            throw "interactive probe failed before its marker (LastTaskResult: $probeResult)$detail"
        }
    }
} catch {
    $failures.Add("Logon probe failed: $($_.Exception.Message)")
    Write-ProofLine "END Logon probe failed: $($_.Exception.Message)" $transcriptPath
} finally {
    try {
        if (Get-ScheduledTask -TaskName $probe -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $probe -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $probe -Confirm:$false
        }
    } catch {
        $canRunLogon = $false
        $failures.Add("Logon probe task cleanup failed: $($_.Exception.Message)")
        Write-ProofLine "END Logon probe task cleanup failed: $($_.Exception.Message)" $transcriptPath
    }
    try {
        if ([IO.Directory]::Exists($probeRoot)) {
            Remove-Item -LiteralPath $probeRoot -Recurse -Force
        }
    } catch {
        $canRunLogon = $false
        $failures.Add("Logon probe directory cleanup failed: $($_.Exception.Message)")
        Write-ProofLine "END Logon probe directory cleanup failed: $($_.Exception.Message)" $transcriptPath
    }
}
try {
    Remove-ProofLogonProbeRootsFromRegistry $probeRootsPath
} catch {
    $canRunLogon = $false
    $failures.Add("Logon probe recovery failed: $($_.Exception.Message)")
    Write-ProofLine "END Logon probe recovery failed: $($_.Exception.Message)" $transcriptPath
}

$scheduler = $null
$createdTaskFolder = $false
$taskFolderFailure = $null
try {
    $scheduler = New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    $null = $scheduler.GetFolder('\Traycer')
} catch {
    try {
        if ($null -eq $scheduler) { throw }
        $null = $scheduler.GetFolder('\').CreateFolder('Traycer', $null)
        $createdTaskFolder = $true
    } catch {
        $taskFolderFailure = $_
        $failures.Add("Task Scheduler folder setup failed: $($_.Exception.Message)")
        Write-ProofLine "END Task Scheduler folder setup failed: $($_.Exception.Message)" $transcriptPath
    }
}
try {
    $logonCases = if ($InJobFallback) { @('in-job') } else {
        $proofArmedLogonCases
    }
    $bootCases = if ($InJobFallback) { @('in-job') } else { $proofArmedBootCases }
    if ($canRunLogon) {
        foreach ($case in $logonCases) {
            try {
                if ($null -ne $taskFolderFailure) { throw $taskFolderFailure }
                Invoke-Driver $case 'Logon'
            } catch {
                $failures.Add("$case Logon: $($_.Exception.Message)")
                Write-ProofLine "FAIL $case Logon: $($_.Exception.Message)" $transcriptPath
            }
        }
    } else {
        foreach ($case in $logonCases) {
            Write-ProofLine "SKIP $case Logon: the interactive task probe did not pass" $transcriptPath
        }
    }
    foreach ($case in $bootCases) {
        try {
            if ($null -ne $taskFolderFailure) { throw $taskFolderFailure }
            Invoke-Driver $case 'Boot'
        } catch {
            $failures.Add("$case Boot: $($_.Exception.Message)")
            Write-ProofLine "FAIL $case Boot: $($_.Exception.Message)" $transcriptPath
        }
    }
    if ($failures.Count -gt 0) { throw ($failures -join '; ') }
    if ($ownsRegistry) { Remove-Item -LiteralPath $RegistryRoot -Recurse -Force }
    if ($InJobFallback) {
        Write-ProofLine 'PASS in-job Windows restart fallback' $transcriptPath
    } else {
        Write-ProofLine 'PASS Windows restoration driver rows' $transcriptPath
    }
} finally {
    if ($createdTaskFolder -and $null -ne $scheduler) {
        $folder = $scheduler.GetFolder('\Traycer')
        if ($folder.GetTasks(1).Count -eq 0 -and $folder.GetFolders(0).Count -eq 0) {
            $scheduler.GetFolder('\').DeleteFolder('Traycer', 0)
        }
    }
}
