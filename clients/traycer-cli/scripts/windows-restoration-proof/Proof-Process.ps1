$proofCaseTimeoutMilliseconds = 680000
$proofBootPrepareTimeoutMilliseconds = 60000
$proofProcessTerminationTimeoutMilliseconds = 5000
$proofProcessStreamDrainMilliseconds = 2000
$proofProcessExitAllowanceMilliseconds = $proofProcessTerminationTimeoutMilliseconds + 2 * $proofProcessStreamDrainMilliseconds
$proofDriverSchedulerAllowanceMilliseconds = 90000
$proofLogonDriverTimeoutMilliseconds = $proofCaseTimeoutMilliseconds + $proofProcessExitAllowanceMilliseconds + $proofDriverSchedulerAllowanceMilliseconds
$proofBootDriverTimeoutMilliseconds = $proofLogonDriverTimeoutMilliseconds + $proofBootPrepareTimeoutMilliseconds + $proofProcessExitAllowanceMilliseconds
$proofLogonProbeTimeoutSeconds = 15
$proofLauncherProbeTimeoutSeconds = 45
$proofArmedLogonCases = @('cold', 'legacy', 'busy-release', 'busy-deadline', 'disabled', 'receipt', 'instance-guid', 'ordinary-running')
$proofArmedDriversMilliseconds = $proofArmedLogonCases.Count * ($proofLogonDriverTimeoutMilliseconds + $proofProcessExitAllowanceMilliseconds) + 3 * ($proofBootDriverTimeoutMilliseconds + $proofProcessExitAllowanceMilliseconds)
$proofHostedResultTimeoutSeconds = $proofLauncherProbeTimeoutSeconds + $proofLogonProbeTimeoutSeconds +
    [Math]::Ceiling(($proofArmedDriversMilliseconds + $proofDriverSchedulerAllowanceMilliseconds) / 1000)

function Write-ProofLine([string] $Line, [string] $TranscriptPath) {
    [Console]::WriteLine($Line)
    if ($TranscriptPath) {
        [IO.File]::AppendAllText($TranscriptPath, $Line + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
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
            $process.Kill()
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
                    try { $process.Kill() } finally {
                        $null = $process.WaitForExit($proofProcessTerminationTimeoutMilliseconds)
                    }
                }
            } catch {}
            throw
        }
        $exited = $process.HasExited
        if (-not $exited) {
            $killError = 'the process remained active after termination'
            try {
                $process.Kill()
            } catch {
                $killError = $_.Exception.Message
            }
            if (-not $process.WaitForExit($proofProcessTerminationTimeoutMilliseconds)) {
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
