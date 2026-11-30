# Run the armed Windows CLI restoration proof

1. Use a fresh Windows x64 machine with Windows PowerShell 5.1, Task Scheduler, and Windows Script Host. Sign in interactively and open an elevated Windows PowerShell console in a context that permits a child to break away from its job. A console on the Windows desktop is suitable if its process is outside a job. The kit contains the test executables and needs no Traycer installation, account, credentials, Node, or Bun.
2. Open the dispatched **Test** run for the reviewed commit and download `windows-restoration-kit-<full commit SHA>` from **Artifacts**. The kit for `f5f7d7a7ccb3817f62be713d6a1ac4caca76392c` is on [run 46169796457](https://github.com/traycerai/traycer/actions/runs/46169796457). If given a later proof run, use the kit whose SHA matches that run. Extract the ZIP to a new folder and open the console in the folder containing `Invoke-Proof.ps1`, `traycer.exe`, and `traycer-live.exe`.
3. Run this command and keep the console open until it exits. The absence of `-InJobFallback` selects the armed cases. `-ExecutionPolicy Bypass` applies to the child PowerShell process for this invocation.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Invoke-Proof.ps1 -Kit . -Transcript .\windows-restoration-armed.txt
   ```

## Read the result

A pass exits with code `0` and writes `windows-restoration-armed.txt` in the extracted folder. Check these transcript lines in order. Timing replaces `<ms>` and the driver wrapper prefixes some lines with its case name. `Preparing`, `BEGIN`, CLI result lines, and the successful Boot preparation may appear between them.

```text
Windows restoration proof
PASS Logon probe reached its InteractiveToken marker
CLI decision: windows-restart-helper-armed
PASS cold Logon replacement answered ready in <ms> ms
END cold Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS legacy Logon replacement answered ready in <ms> ms
END legacy Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS busy-release Logon replacement answered ready in <ms> ms
END busy-release Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS busy-deadline Logon refused with a terminal receipt
END busy-deadline Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS disabled Logon refused with a terminal receipt
END disabled Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS receipt Logon replacement answered ready in <ms> ms
END receipt Logon driver exit=0
PASS exact task-instance stop (<observed or unavailable; natural drain>); Limited token=<bool>; task RUNNING=<bool>; exact GUID visible=<bool>; Stop attempted=<bool>; Stop allowed=<bool>; one /Run; distinct ready runtime; exact launcher on host-to-EnginePID path=<bool>; production pin eligible=<bool>; raw unquoted executable=<bool>; raw quoted executable=<bool>; EnginePID relation=<relation>; equals wrapper=<bool>; equals wrapper parent=<bool>; equals wscript parent=<bool>; normal READY drain <ms> ms
END instance-guid Logon driver exit=0
PASS ordinary recovery observed Running, then made one acknowledged demand and proved its successor ready
PASS ordinary recovery held-instance retirement and one ready successor; normal READY drain <ms> ms
END ordinary-running Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS cold Boot replacement answered ready in <ms> ms
END cold Boot driver exit=0
PASS exact task-instance stop (<observed or unavailable; natural drain>); Limited token=<bool>; task RUNNING=<bool>; exact GUID visible=<bool>; Stop attempted=<bool>; Stop allowed=<bool>; one /Run; distinct ready runtime; exact launcher on host-to-EnginePID path=<bool>; production pin eligible=<bool>; raw unquoted executable=<bool>; raw quoted executable=<bool>; EnginePID relation=<relation>; equals wrapper=<bool>; equals wrapper parent=<bool>; equals wscript parent=<bool>; normal READY drain <ms> ms
END instance-guid Boot driver exit=0
PASS ordinary recovery observed Running, then made one acknowledged demand and proved its successor ready
PASS ordinary recovery held-instance retirement and one ready successor; normal READY drain <ms> ms
END ordinary-running Boot driver exit=0
```

Each `windows-restart-helper-armed` decision follows the helper acknowledging the completed stop. Busy-release holds the update lock past 30 seconds, then checks the swap and replacement. Busy-deadline holds the lock through the recovery deadline and checks that the CLI remains unswapped and no replacement starts. Disabled checks the refusal to start a disabled task and the separate swap outcome. Receipt Logon forces receipt publication to fail and checks that a different runtime still answers ready. The exact-instance cases hold the first wrapper after its supervisor exits, record the registered task GUID and EnginePID relationship to the generated wscript action, and exercise only the captured instance's Stop before one demand starts a distinct ready runtime. The ordinary-recovery cases hold the task in RUNNING after the predecessor host exits and require the recovery worker to wait for READY before its single acknowledged demand. The Boot cases use a task with a Boot trigger. Keep the machine running throughout the proof.

A helper refusal or unconfirmed handoff, missing Logon marker, timed-out driver, nonzero exit, or cleanup error fails the proof. Send the complete `windows-restoration-armed.txt`, the run and commit SHA, and the exit code. Save any console error that appeared after the last transcript line.

## Cleanup

Each case uses a unique `%TEMP%\traycer-win-restore-<id>` home and a `\Traycer\Host-Dev-Restoreproof-<id>` task. The kit releases its fixture lock and resumes a helper it suspended. It disables, ends, and unregisters the identified fixture task. It stops the recorded supervisors, runtimes, and launcher wrappers by PID and creation time, then removes the case home after their exits. If removal fails, the driver reports the file holders Windows can identify. It also removes the one-time Logon probe task and its temp directory, and deletes `\Traycer` only if the kit created the folder and it is empty. The downloaded ZIP, extracted kit, transcript, and any Windows event logs remain.

If cleanup fails or you interrupt the command, use the exact fixture directory in that case's `Preparing` or `Fixture cleanup failed` line. Wait for the case driver to exit. From the kit folder, run:

```powershell
$ErrorActionPreference = 'Stop'
$fixture = '<exact fixture directory>'
$pendingResume = Join-Path $fixture 'suspended-helper-restart.pid'
if (Test-Path -LiteralPath $pendingResume -PathType Leaf) {
    $restartPid = [int](Get-Content -LiteralPath $pendingResume -Raw)
    & .\Set-ProofTask.ps1 -Action resume -Root $fixture -RestartPid $restartPid -WaitForHelperExit
}
& .\Set-ProofTask.ps1 -Action remove -Root $fixture
Remove-Item -LiteralPath $fixture -Recurse -Force
```

The resume step verifies the fixture's arm and the helper's command line before resuming that process, then waits up to 60 seconds for it to exit. If helper identity is unavailable, it is still running, or cleanup fails, keep the fixture and transcript.
