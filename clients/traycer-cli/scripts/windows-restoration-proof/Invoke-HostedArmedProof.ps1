[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Kit,
    [Parameter(Mandatory)] [string] $Transcript,
    [string] $CandidateRoot,
    [string] $ExpectedSid
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'Proof-Process.ps1')
$kitPath = (Get-Item -LiteralPath $Kit).FullName
$powerShell = Join-Path $PSHOME 'powershell.exe'

function Test-ProofBreakaway {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ProofBreakaway {
    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo {
        internal int size;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, xCount, yCount, fill, flags;
        public short show, reservedSize;
        public IntPtr reserved2, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo {
        internal IntPtr process, thread;
        public int processId, threadId;
    }
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool inJob);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string application, StringBuilder command,
        IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags,
        IntPtr environment, IntPtr directory, ref StartupInfo startup, out ProcessInfo child);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static bool InJob(IntPtr process) {
        bool inJob;
        if (!IsProcessInJob(process, IntPtr.Zero, out inJob))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return inJob;
    }

    public static string Measure(string exe) {
        var parentInJob = InJob(GetCurrentProcess());
        var parent = parentInJob ? "in-job" : "job-free";
        var startup = new StartupInfo { size = Marshal.SizeOf(typeof(StartupInfo)) };
        ProcessInfo child;
        // CREATE_BREAKAWAY_FROM_JOB | CREATE_NO_WINDOW | CREATE_SUSPENDED.
        // Query the actual child before it executes any instructions.
        if (!CreateProcess(exe, new StringBuilder("\"" + exe + "\""), IntPtr.Zero,
                IntPtr.Zero, false, 0x09000004, IntPtr.Zero, IntPtr.Zero, ref startup, out child)) {
            var error = Marshal.GetLastWin32Error();
            if (parentInJob && error == 5) return parent + "/denied";
            throw new Win32Exception(error);
        }
        try {
            return parent + (InJob(child.process) ? "/still-in-job" : "/job-free");
        } finally {
            try {
                if (!TerminateProcess(child.process, 0))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (WaitForSingleObject(child.process, 5000) != 0)
                    throw new InvalidOperationException("The suspended probe child did not exit.");
            } finally {
                CloseHandle(child.thread);
                CloseHandle(child.process);
            }
        }
    }
}
'@
    [ProofBreakaway]::Measure($powerShell)
}

if ($CandidateRoot) {
    $outcome = 'failed'
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = [Security.Principal.WindowsPrincipal]::new($identity)
        if ($identity.User.Value -cne $ExpectedSid -or
            -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            $outcome = 'wrong Windows account or elevation'
        } else {
            # The driver inherits the job of this very process. The real CLI
            # must independently arm and acknowledge the stop in every case.
            $capability = Test-ProofBreakaway
            [IO.File]::WriteAllText((Join-Path $CandidateRoot 'capability'), $capability)
            if ($capability.EndsWith('/job-free', [StringComparison]::Ordinal)) {
                & (Join-Path $kitPath 'Invoke-Proof.ps1') -Kit $kitPath -Transcript $Transcript
                $outcome = 'passed'
            } else {
                $outcome = 'job denies breakaway'
            }
        }
    } catch {
        [IO.File]::WriteAllText((Join-Path $CandidateRoot 'error'), $_.Exception.Message)
    } finally {
        $result = Join-Path $CandidateRoot 'result'
        [IO.File]::WriteAllText("$result.tmp", $outcome)
        [IO.File]::Move("$result.tmp", $result)
    }
    return
}

$transcriptPath = [IO.Path]::GetFullPath($Transcript)
$user = [Security.Principal.WindowsIdentity]::GetCurrent()
$runId = [Guid]::NewGuid().ToString('N')
$taskName = "Traycer-Restoration-Armed-$runId"
$root = Join-Path ([IO.Path]::GetTempPath()) $taskName
[void][IO.Directory]::CreateDirectory($root)

try {
    foreach ($route in @('Scheduler', 'WMI')) {
        $dir = Join-Path $root $route
        [void][IO.Directory]::CreateDirectory($dir)
        $candidateTranscript = Join-Path $dir 'proof.txt'
        $quoted = foreach ($argument in @($PSCommandPath, $kitPath, $candidateTranscript, $dir, $user.User.Value)) {
            "'" + $argument.Replace("'", "''") + "'"
        }
        $command = '& {0} -Kit {1} -Transcript {2} -CandidateRoot {3} -ExpectedSid {4}' -f $quoted
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
        $arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded"
        $taskRegistered = $false
        $candidatePid = $null
        $result = Join-Path $dir 'result'
        $probe = Join-Path $dir 'capability'
        Write-ProofLine "TRY hosted armed proof via $route" $transcriptPath
        try {
            if ($route -eq 'Scheduler') {
                try {
                    $action = New-ScheduledTaskAction -Execute $powerShell -Argument $arguments -WorkingDirectory $kitPath
                    $principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Highest
                    $taskCap = New-TimeSpan -Seconds ($proofHostedResultTimeoutSeconds + $proofLauncherProbeTimeoutSeconds)
                    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit $taskCap
                    Register-ScheduledTask -TaskPath '\' -TaskName $taskName -Action $action -Principal $principal -Settings $settings | Out-Null
                    $taskRegistered = $true
                    Start-ScheduledTask -TaskPath '\' -TaskName $taskName
                } catch {
                    Write-ProofLine "UNAVAILABLE $route launcher: $($_.Exception.Message)" $transcriptPath
                    continue
                }
            } else {
                try {
                    $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -OperationTimeoutSec 30 -Arguments @{
                        CommandLine = '"' + $powerShell + '" ' + $arguments
                        CurrentDirectory = $kitPath
                    }
                } catch {
                    Write-ProofLine "UNAVAILABLE $route launcher: $($_.Exception.Message)" $transcriptPath
                    continue
                }
                if ($created.ReturnValue -ne 0) {
                    Write-ProofLine "UNAVAILABLE $route launcher: Win32_Process.Create returned $($created.ReturnValue)" $transcriptPath
                    continue
                }
                $candidatePid = $created.ProcessId
            }

            $clock = [Diagnostics.Stopwatch]::StartNew()
            while (-not [IO.File]::Exists($result)) {
                $limit = if ([IO.File]::Exists($probe)) { $proofHostedResultTimeoutSeconds } else { $proofLauncherProbeTimeoutSeconds }
                if ($clock.Elapsed.TotalSeconds -ge $limit) {
                    if ([IO.File]::Exists($result)) { break }
                    if (-not [IO.File]::Exists($probe)) { break }
                    throw "The $route launcher did not produce a terminal result within $limit seconds."
                }
                Start-Sleep -Milliseconds 200
            }
            if (-not [IO.File]::Exists($result)) {
                Write-ProofLine "UNAVAILABLE $route launcher: no capability report before its deadline" $transcriptPath
                continue
            }
            $outcome = [IO.File]::ReadAllText($result)
            if ([IO.File]::Exists($probe)) {
                $capability = [IO.File]::ReadAllText($probe)
                $membership, $child = $capability -split '/'
                Write-ProofLine "PROBE $route parent=$membership breakaway-child=$child" $transcriptPath
            }
            if ($outcome -eq 'failed') {
                $detail = [IO.File]::ReadAllText((Join-Path $dir 'error'))
                throw "Hosted armed proof via $route failed: $detail"
            }
        } finally {
            try {
                if ([IO.File]::Exists($candidateTranscript)) {
                    foreach ($line in [IO.File]::ReadLines($candidateTranscript)) {
                        Write-ProofLine $line $transcriptPath
                    }
                }
            } finally {
                if ($taskRegistered) {
                    Stop-ScheduledTask -TaskPath '\' -TaskName $taskName -ErrorAction SilentlyContinue
                    Unregister-ScheduledTask -TaskPath '\' -TaskName $taskName -Confirm:$false
                }
                if ($null -ne $candidatePid -and -not [IO.File]::Exists($result)) {
                    $candidate = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $candidatePid" -OperationTimeoutSec 15
                    if ($null -ne $candidate -and $candidate.CommandLine -and $candidate.CommandLine.Contains($encoded)) {
                        Stop-ProofProcessInstance $candidate
                    }
                }
            }
        }
        if ($outcome -eq 'passed') {
            Write-ProofLine "PASS hosted armed proof via $route" $transcriptPath
            return
        }
        Write-ProofLine "UNAVAILABLE $route parent: $outcome" $transcriptPath
    }
    Write-ProofLine 'NOT RUN hosted armed proof: neither launcher provided a breakaway-capable parent. Run the kit on a separate Windows machine.' $transcriptPath
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
