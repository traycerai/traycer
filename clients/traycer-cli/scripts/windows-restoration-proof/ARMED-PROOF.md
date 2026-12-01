# Run the armed Windows CLI restoration proof

1. Use a fresh Windows x64 machine with Windows PowerShell 5.1, Task Scheduler, and Windows Script Host. Sign in interactively and open an elevated Windows PowerShell console in a context that permits a child to break away from its job. A console on the Windows desktop is suitable if its process is outside a job. The kit contains the test executables and needs no Traycer installation, account, credentials, Node, or Bun.
2. Open the dispatched **Test** run for the reviewed commit and download `windows-restoration-kit-<full commit SHA>` from **Artifacts**. The kit for `f5f7d7a7ccb3817f62be713d6a1ac4caca76392c` is on [run 46169796457](https://github.com/traycerai/traycer/actions/runs/46169796457). If given a later proof run, use the kit whose SHA matches that run. Extract the ZIP to a new folder and open the console in the folder containing `Invoke-Proof.ps1`, `traycer.exe`, and `traycer-live.exe`.
3. Run the armed proof and keep the console open until it exits. The workflow retains `windows-restoration-fallback.txt` and `windows-restoration-armed.txt` as separate transcripts. The fallback transcript must contain exactly one `PASS in-job Windows restart fallback`; the armed transcript must contain exactly one hosted armed verdict. To run either route directly, use its matching command below. `-ExecutionPolicy Bypass` applies to the child PowerShell process for this invocation.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Invoke-Proof.ps1 -Kit . -Transcript .\windows-restoration-armed.txt
   # Optional separate in-job fallback transcript:
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Invoke-Proof.ps1 -Kit . -InJobFallback -Transcript .\windows-restoration-fallback.txt
   ```

## Read the result

A pass exits with code `0` and retains separate fallback and armed transcripts. The armed transcript must end with exactly one `PASS hosted armed proof via Scheduler` or `PASS hosted armed proof via WMI` verdict. Check the armed transcript lines in order. Timing replaces `<ms>` and the driver wrapper prefixes some lines with its case name. `Preparing`, `BEGIN`, CLI result lines, and the successful Boot preparation may appear between them.

```text
Windows restoration proof: Armed handoff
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
PASS native task-instance Stop capability on this image (Logon); Limited token=<bool>; exact GUID visible=<bool>; Stop attempted=<bool>; Stop allowed=<bool>; selected route=<route>; one /Run; distinct ready runtime; exact host-to-engine binding=<bool>; parsed launcher argv=<json-array>; raw unquoted executable=<bool>; raw quoted executable=<bool>; EnginePID relation=<relation>; normal READY drain <ms> ms; this is native capability coverage, not CLI exact-stop integration
END instance-guid Logon driver exit=0
PASS ordinary finalizer recovery: production observed the captured task RUNNING with zero demand, then READY before one /Run; adoption completed for new supervisor PID <pid> and ready runtime PID <pid>; events=<ordered state/READY/demand/adoption history>
PASS ordinary recovery held-instance retirement and one ready successor; normal READY drain <ms> ms
END ordinary-running Logon driver exit=0
CLI decision: windows-restart-helper-armed
PASS cold Boot replacement answered ready in <ms> ms
END cold Boot driver exit=0
PASS native task-instance Stop capability on this image (Boot); Limited token=<bool>; exact GUID visible=<bool>; Stop attempted=<bool>; Stop allowed=<bool>; selected route=<route>; one /Run; distinct ready runtime; exact host-to-engine binding=<bool>; parsed launcher argv=<json-array>; raw unquoted executable=<bool>; raw quoted executable=<bool>; EnginePID relation=<relation>; normal READY drain <ms> ms; this is native capability coverage, not CLI exact-stop integration
END instance-guid Boot driver exit=0
PASS ordinary finalizer recovery: production observed the captured task RUNNING with zero demand, then READY before one /Run; adoption completed for new supervisor PID <pid> and ready runtime PID <pid>; events=<ordered state/READY/demand/adoption history>
PASS ordinary recovery held-instance retirement and one ready successor; normal READY drain <ms> ms
END ordinary-running Boot driver exit=0
PASS hosted armed proof via Scheduler
```

Each `windows-restart-helper-armed` decision follows the helper acknowledging the completed stop. Busy-release holds the update lock past 30 seconds, then checks the swap and replacement. Busy-deadline holds the lock through the recovery deadline and checks that the CLI remains unswapped and no replacement starts. Disabled checks the refusal to start a disabled task and the separate swap outcome. Receipt Logon forces receipt publication to fail and checks that a different runtime still answers ready. Before the held cases proceed, the transcript records the registered task's XML LogonType and RunLevel (including when omitted), COM enum values, whether COM UserId resolves to the runner SID, and whether COM MultipleInstances is `IgnoreNew`. The proof fixture omits Scheduler's RestartOnFailure setting so a barrier timeout cannot create an unrelated successor. If Scheduler does not expose one RUNNING instance within the 15-second poll budget, the failure line includes the last task State, visible GUIDs/EnginePIDs, and first-wrapper/supervisor markers; each synchronous COM query is capped by the remaining observation budget. The exact-instance rows are native task-instance Stop capability probes on this image, not CLI exact-stop integration: they hold the first wrapper after its supervisor exits, bind the captured GUID/EnginePID to the registered launcher ancestry, and Stop only that instance. They require Scheduler to report READY with no instances before releasing the wrapper, then demand one distinct ready runtime. The ancestry line records parsed launcher argv and whether the raw command line matches the quoted or unquoted form. The separate Windows controller tests cover the product's exact-stop path. The ordinary-recovery rows drive the same unacknowledged start branch used by the real finalizer. They record its successful State result without depending on command text, independently confirm the captured GUID/EnginePID remains RUNNING with zero new launches, and release promptly after the next task-scoped poll begins. The row then requires the product's READY observation and an independent READY/no-instances snapshot before one accepted `/Run`. After the start's adoption lease completes, it identifies one new supervisor, wrapper, WScript launcher, and ready runtime by process identity. The Boot cases use a task with a Boot trigger. Keep the machine running throughout the proof.

Each driver has its own bounded timeout: 240 seconds for cold, legacy, held, and ordinary rows; 330 seconds for in-job fallback; and 780 seconds for busy and receipt rows. In the last hosted run, cold, legacy, and in-job transitions took about 9–14 seconds, and busy-release took about 46 seconds, leaving more than 16 times those observed durations. The receipt rows can consume 335 seconds for stop and 366.5 seconds for recovery; the 780-second cap leaves 78.5 seconds beyond those windows. The busy-release row also waits five seconds past its 30-second admission interval before releasing the lock. The armed step is capped at 105 minutes for the calculated row budgets and route probes; the 165-minute job leaves up to 40 minutes for checkout, fixture build, and the separate 20-minute in-job proof. Each case root is registered in the parent transcript directory before the child starts, so a driver timeout can still remove its Scheduler task and recorded descendants.

A helper refusal or unconfirmed handoff, missing Logon marker, timed-out driver, nonzero exit, cleanup error, or missing hosted armed verdict fails the proof. Retain both `windows-restoration-fallback.txt` and `windows-restoration-armed.txt`, the run and commit SHA, and the exit code. Save any console error that appeared after the last transcript line.

## Cleanup

Each case uses a unique `%TEMP%\traycer-win-restore-<id>` home and a `\Traycer\Host-Dev-Restoreproof-<id>` task. The parent records fixture roots before launching each row, so it can resume a suspended helper, unregister the task, stop recorded process trees, and remove the root after a killed child driver. The hosted route and the in-job cleanup step also consume those registries if their runner step is terminated. The kit disables, ends, and unregisters each identified task and stops its recorded supervisors, runtimes, and launcher wrappers by PID and creation time. If removal fails, the driver reports the file holders Windows can identify and retains the path for recovery. It also removes the one-time Logon probe task and its temp directory, and deletes `\Traycer` only if the kit created the folder and it is empty. The downloaded ZIP, extracted kit, transcript, and any Windows event logs remain.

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
