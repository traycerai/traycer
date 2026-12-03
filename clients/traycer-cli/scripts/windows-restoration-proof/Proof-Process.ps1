$proofBootPrepareTimeoutMilliseconds = 60000
$proofProcessTerminationTimeoutMilliseconds = 10000
$proofProcessStreamDrainMilliseconds = 2000
$proofProcessExitAllowanceMilliseconds = $proofProcessTerminationTimeoutMilliseconds + 2 * $proofProcessStreamDrainMilliseconds
$proofDriverSchedulerAllowanceMilliseconds = 60000
$proofLogonProbeTimeoutSeconds = 15
$proofLauncherProbeTimeoutSeconds = 45
$proofArmedLogonCases = @('cold', 'legacy', 'busy-release', 'busy-deadline', 'disabled', 'receipt', 'instance-guid', 'ordinary-running')
$proofArmedBootCases = @('cold', 'instance-guid', 'ordinary-running')

function Get-ProofCaseTimeoutMilliseconds([string] $Case) {
    switch ($Case) {
        'in-job' { return 330000 }
        'instance-guid' { return 240000 }
        'ordinary-running' { return 240000 }
        # These rows can consume the stop and recovery receipt windows.
        'busy-release' { return 780000 }
        'busy-deadline' { return 780000 }
        'disabled' { return 780000 }
        'receipt' { return 780000 }
        default { return 240000 }
    }
}

function Get-ProofDriverTimeoutMilliseconds([string] $Case, [string] $Mode) {
    $budget = (Get-ProofCaseTimeoutMilliseconds $Case) + $proofProcessExitAllowanceMilliseconds + $proofDriverSchedulerAllowanceMilliseconds
    if ($Mode -eq 'Boot') {
        $budget += $proofBootPrepareTimeoutMilliseconds + $proofProcessExitAllowanceMilliseconds
    }
    return $budget
}

$proofArmedDriversMilliseconds = 0
foreach ($armedCase in $proofArmedLogonCases) {
    $proofArmedDriversMilliseconds += (Get-ProofDriverTimeoutMilliseconds $armedCase 'Logon') + $proofProcessExitAllowanceMilliseconds
}
foreach ($armedCase in $proofArmedBootCases) {
    $proofArmedDriversMilliseconds += (Get-ProofDriverTimeoutMilliseconds $armedCase 'Boot') + $proofProcessExitAllowanceMilliseconds
}
$proofHostedResultTimeoutSeconds = $proofLauncherProbeTimeoutSeconds + $proofLogonProbeTimeoutSeconds +
    [Math]::Ceiling(($proofArmedDriversMilliseconds + $proofDriverSchedulerAllowanceMilliseconds) / 1000)

function Write-ProofLine([string] $Line, [string] $TranscriptPath) {
    [Console]::WriteLine($Line)
    if ($TranscriptPath) {
        [IO.File]::AppendAllText($TranscriptPath, $Line + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    }
}

function Stop-ProofProcessTree([Diagnostics.Process] $Process, [int] $TimeoutMilliseconds) {
    if ($Process.HasExited) { return }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    $info = [Diagnostics.ProcessStartInfo]::new($taskkill, "/PID $($Process.Id) /T /F")
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $terminator = [Diagnostics.Process]::Start($info)
    try {
        $remaining = [Math]::Max(0, $TimeoutMilliseconds - $clock.ElapsedMilliseconds)
        if (-not $terminator.WaitForExit([int]$remaining)) {
            $terminator.Kill()
            $remaining = [Math]::Max(0, $TimeoutMilliseconds - $clock.ElapsedMilliseconds)
            if ($remaining -gt 0) { $null = $terminator.WaitForExit([int]$remaining) }
            throw 'The fixture process-tree terminator exceeded its deadline.'
        }
        if ($terminator.ExitCode -ne 0) {
            throw "taskkill could not terminate the fixture process tree (exit $($terminator.ExitCode))."
        }
    } finally {
        $terminator.Dispose()
    }
    $remaining = [Math]::Max(0, $TimeoutMilliseconds - $clock.ElapsedMilliseconds)
    if ($remaining -le 0 -or -not $Process.WaitForExit([int]$remaining)) {
        throw 'The fixture process tree remained active after termination.'
    }
}

function Remove-ProofFixtureRoot([string] $Kit, [string] $Root) {
    $fullRoot = [IO.Path]::GetFullPath($Root)
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (-not $fullRoot.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The fixture root is outside the temporary directory.'
    }
    $leaf = [IO.Path]::GetFileName($fullRoot)
    if ($leaf -cnotmatch '^traycer-win-restore-([a-f0-9]{32})$') {
        throw 'The fixture root has an invalid disposable name.'
    }
    $id = $Matches[1]
    if (-not [IO.Directory]::Exists($fullRoot)) { return }
    $marker = Join-Path $fullRoot 'fixture.id'
    if (-not [IO.File]::Exists($marker) -or
        [IO.File]::ReadAllText($marker).Trim() -cne $id) {
        throw 'The fixture root identity did not match its disposable name.'
    }
    $failures = [Collections.Generic.List[string]]::new()
    $pendingResume = Join-Path $fullRoot 'suspended-helper-restart.pid'
    if ([IO.File]::Exists($pendingResume)) {
        try {
            $restartPid = [int][IO.File]::ReadAllText($pendingResume)
            & (Join-Path $Kit 'Set-ProofTask.ps1') -Action resume -Root $fullRoot -RestartPid $restartPid -WaitForHelperExit
        } catch {
            $failures.Add("helper resume failed: $($_.Exception.Message)")
        }
    }
    try {
        & (Join-Path $Kit 'Set-ProofTask.ps1') -Action remove -Root $fullRoot
    } catch {
        $failures.Add("fixture task cleanup failed: $($_.Exception.Message)")
    }
    if ($failures.Count -gt 0) {
        throw "Fixture cleanup failed: $($failures -join '; ')"
    }
    Remove-Item -LiteralPath $fullRoot -Recurse -Force
}

function Remove-ProofFixtureRootsFromRegistry([string] $Kit, [string] $RegistryPath) {
    if (-not [IO.File]::Exists($RegistryPath)) { return }
    $failures = [Collections.Generic.List[string]]::new()
    foreach ($root in [IO.File]::ReadAllLines($RegistryPath)) {
        if ([string]::IsNullOrWhiteSpace($root)) { continue }
        try {
            Remove-ProofFixtureRoot $Kit $root
        } catch {
            $failures.Add("$root : $($_.Exception.Message)")
        }
    }
    if ($failures.Count -gt 0) {
        throw "Fixture root recovery failed: $($failures -join '; ')"
    }
}

function Remove-ProofLogonProbeRootsFromRegistry([string] $RegistryPath) {
    if (-not [IO.File]::Exists($RegistryPath)) { return }
    $failures = [Collections.Generic.List[string]]::new()
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    foreach ($line in [IO.File]::ReadAllLines($RegistryPath)) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $separator = $line.IndexOf("`t")
        if ($separator -le 0) {
            $failures.Add("invalid probe registry entry: $line")
            continue
        }
        $taskName = $line.Substring(0, $separator)
        $root = [IO.Path]::GetFullPath($line.Substring($separator + 1))
        if ($taskName -cnotmatch '^Traycer-Restoration-Logon-[a-f0-9]{32}$') {
            $failures.Add("invalid probe registry entry: $line")
            continue
        }
        if (-not $root.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -or
            [IO.Path]::GetFileName($root) -cne $taskName) {
            $failures.Add("invalid probe root: $root")
            continue
        }
        try {
            $task = Get-ScheduledTask -TaskPath '\' -TaskName $taskName -ErrorAction SilentlyContinue
            if ($null -ne $task) {
                if ($task.Description -cne "Traycer restoration logon probe $($taskName.Substring('Traycer-Restoration-Logon-'.Length))") {
                    throw 'The probe task identity did not match its registered root.'
                }
                Stop-ScheduledTask -InputObject $task -ErrorAction SilentlyContinue
                Unregister-ScheduledTask -InputObject $task -Confirm:$false
            }
            if ([IO.Directory]::Exists($root)) { Remove-Item -LiteralPath $root -Recurse -Force }
        } catch {
            $failures.Add("$root : $($_.Exception.Message)")
        }
    }
    if ($failures.Count -gt 0) {
        throw "Logon probe recovery failed: $($failures -join '; ')"
    }
}

function Test-ProofProcessCreationTime([Diagnostics.Process] $Process, [DateTime] $Created) {
    $difference = $Process.StartTime.ToUniversalTime() - $Created.ToUniversalTime()
    # CIM carries microseconds while the held process handle reports ticks.
    return [Math]::Abs($difference.TotalMilliseconds) -lt 1
}

function Stop-ProofProcessInstance($RecordedProcess) {
    try {
        $process = [Diagnostics.Process]::GetProcessById([int]$RecordedProcess.ProcessId)
    } catch [ArgumentException] {
        return
    }
    try {
        try {
            $null = $process.Handle
            if ($process.HasExited -or -not (Test-ProofProcessCreationTime $process $RecordedProcess.CreationDate)) { return }
            Stop-ProofProcessTree $process $proofProcessTerminationTimeoutMilliseconds
        } catch {
            if (-not $process.HasExited) { throw }
        }
    } finally {
        $process.Dispose()
    }
}

function Receive-ProofProcessLines($Streams, [string] $Case, [string] $TranscriptPath) {
    foreach ($stream in $Streams) {
        if ($stream.Read -ne $null -and $stream.Read.IsCompleted) {
            $line = $stream.Read.GetAwaiter().GetResult()
            if ($null -eq $line) {
                $stream.Read = $null
            } else {
                if ($line.Length -gt 0) { Write-ProofLine "[$Case $($stream.Name)] $line" $TranscriptPath }
                $stream.Read = $stream.Reader.ReadLineAsync()
            }
        }
    }
    $pending = @($Streams | ForEach-Object { if ($null -ne $_.Read) { $_.Read } })
    if ($pending.Count -eq 0) {
        Start-Sleep -Milliseconds 50
    } else {
        $null = [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]$pending, 50)
    }
}

function Invoke-ProofProcess {
    param(
        [string] $File,
        [string[]] $Arguments,
        [string] $Case,
        [int] $TimeoutMilliseconds,
        [string] $TranscriptPath
    )
    Write-ProofLine "BEGIN $Case" $TranscriptPath
    try {
        # The proof passes fixed options and Windows paths, which cannot contain quotes.
        $quoted = foreach ($argument in $Arguments) {
            if ($argument.Contains('"')) { throw 'A proof process argument contains a quote.' }
            '"' + ($argument -replace '(\\+)$', '$1$1') + '"'
        }
        $info = [Diagnostics.ProcessStartInfo]::new($File, ($quoted -join ' '))
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $info.StandardOutputEncoding = [Text.Encoding]::UTF8
        $info.StandardErrorEncoding = [Text.Encoding]::UTF8
        $process = [Diagnostics.Process]::Start($info)
    } catch {
        Write-ProofLine "END $Case launch-failed: $($_.Exception.Message)" $TranscriptPath
        throw
    }
    try {
        try {
            $streams = @(
                @{ Name = 'stdout'; Reader = $process.StandardOutput; Read = $process.StandardOutput.ReadLineAsync() },
                @{ Name = 'stderr'; Reader = $process.StandardError; Read = $process.StandardError.ReadLineAsync() }
            )
            $clock = [Diagnostics.Stopwatch]::StartNew()
            while (-not $process.HasExited -and $clock.ElapsedMilliseconds -lt $TimeoutMilliseconds) {
                Receive-ProofProcessLines $streams $Case $TranscriptPath
            }
        } catch {
            try {
                if (-not $process.HasExited) {
                    Stop-ProofProcessTree $process $proofProcessTerminationTimeoutMilliseconds
                }
            } catch {
                Write-ProofLine "CLEANUP $Case failed: $($_.Exception.Message)" $TranscriptPath
            }
            Write-ProofLine "END $Case output-failed: $($_.Exception.Message)" $TranscriptPath
            throw
        }
        $exited = $process.HasExited
        if (-not $exited) {
            $killError = 'the process remained active after termination'
            try {
                Stop-ProofProcessTree $process $proofProcessTerminationTimeoutMilliseconds
            } catch {
                $killError = $_.Exception.Message
            }
            if (-not $process.HasExited) {
                Write-ProofLine "END $Case termination-failed" $TranscriptPath
                throw "Proof process could not be terminated: $Case ($killError)"
            }
        }
        $clock.Restart()
        while ($clock.ElapsedMilliseconds -lt 2 * $proofProcessStreamDrainMilliseconds -and
               ($null -ne $streams[0].Read -or $null -ne $streams[1].Read)) {
            Receive-ProofProcessLines $streams $Case $TranscriptPath
        }
        foreach ($stream in $streams) {
            if ($null -ne $stream.Read) {
                Write-ProofLine "[$Case $($stream.Name)] output stream did not close" $TranscriptPath
            }
        }
        if (-not $exited) {
            Write-ProofLine "END $Case timeout" $TranscriptPath
            throw "Proof process timed out: $Case"
        }
        $code = $process.ExitCode
        Write-ProofLine "END $Case exit=$code" $TranscriptPath
        if ($code -ne 0) { throw "Proof process failed: $Case (exit $code)" }
    } finally {
        $process.Dispose()
    }
}

function Get-ProofFileHolders([string[]] $Files) {
    if ($Files.Count -eq 0) { return }
    if (-not ('ProofFileHolders' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ProofFileHolders {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessInfo {
        public int Pid;
        public uint CreatedLow;
        public uint CreatedHigh;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Application;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
        public uint Type;
        public uint Status;
        public uint Session;
        [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int RmStartSession(out uint session, uint flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", ExactSpelling = true)]
    private static extern int RmEndSession(uint session);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int RmRegisterResources(uint session, uint count,
        [MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr)] string[] files,
        uint appCount, IntPtr apps, uint serviceCount, IntPtr services);
    [DllImport("rstrtmgr.dll", ExactSpelling = true)]
    private static extern int RmGetList(uint session, out uint needed, ref uint count,
        [In, Out] ProcessInfo[] processes, out uint reasons);

    private static void Check(int result) {
        if (result != 0) throw new Win32Exception(result);
    }

    public static string[] Find(string[] files) {
        uint session;
        Check(RmStartSession(out session, 0, new StringBuilder(33)));
        try {
            Check(RmRegisterResources(session, (uint)files.Length, files, 0, IntPtr.Zero, 0, IntPtr.Zero));
            uint needed, reasons, count = 0;
            int result = RmGetList(session, out needed, ref count, null, out reasons);
            if (result != 234) {
                Check(result);
                return new string[0];
            }
            count = needed;
            var processes = new ProcessInfo[count];
            Check(RmGetList(session, out needed, ref count, processes, out reasons));
            var names = new List<string>();
            for (int i = 0; i < count; i++) {
                var process = processes[i];
                string name = String.IsNullOrEmpty(process.Service) ? process.Application : process.Service;
                names.Add(String.Format("{0} (PID {1})", String.IsNullOrEmpty(name) ? "Process" : name, process.Pid));
            }
            return names.ToArray();
        } finally {
            RmEndSession(session);
        }
    }
}
'@
    }
    [ProofFileHolders]::Find($Files)
}
