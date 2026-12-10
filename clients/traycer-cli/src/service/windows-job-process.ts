import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { powershellSingleQuoted } from "@traycer-clients/shared/platform/powershell-quote";
import type { ProcessRunner } from "./platforms/windows";
import {
  encodePowerShellCommand,
  renderWindowsLauncherScript,
  WINDOWS_NATIVE_EMIT_SCRIPT,
} from "./windows-native-emit";
import { windowsSystemPath } from "./windows-system-path";

type WindowsJobProcess = {
  readonly inJob: boolean;
  readonly startIdentity: string;
};

// A claimed worker waits on a handle to the caller incarnation, never on a
// second lookup of its PID after that PID might have been recycled.
const CALLER_EXIT_WAIT_MS = 120_000;
const PROCESS_PROBE_TIMEOUT_MS = 10_000;

async function runProbe(
  run: ProcessRunner,
  pid: number,
  waitForIdentity: string | null,
): Promise<string> {
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    (waitForIdentity !== null && !/^\d{1,20}$/u.test(waitForIdentity))
  ) {
    throw new Error("Invalid Windows process identity");
  }
  // `Handle` throws InvalidOperationException for a process that exited after
  // the lookup, whether or not another handle still holds it. To the wait, that
  // is the caller exit it is waiting for; any other failure stays an error.
  const openHandle =
    waitForIdentity === null
      ? "$handle = $p.Handle"
      : "try { $handle = $p.Handle } catch [System.InvalidOperationException] { [Console]::WriteLine('gone'); exit 0 }";
  const script = `$ErrorActionPreference = 'Stop'
${WINDOWS_NATIVE_EMIT_SCRIPT}
$native = New-TraycerNativeType 'TraycerJobProbe' @(
  @{Name='IsProcessInJob'; EntryPoint='IsProcessInJob'; ReturnType=[int]; ParameterTypes=[type[]]@([IntPtr],[IntPtr],[int].MakeByRefType())},
  @{Name='GetProcessTimes'; EntryPoint='GetProcessTimes'; ReturnType=[int]; ParameterTypes=[type[]]@([IntPtr],[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType())},
  @{Name='WaitForSingleObject'; EntryPoint='WaitForSingleObject'; ReturnType=[uint32]; ParameterTypes=[type[]]@([IntPtr],[uint32])}
)
try { $p = [System.Diagnostics.Process]::GetProcessById(${pid}) }
catch [System.ArgumentException] { [Console]::WriteLine('gone'); exit 0 }
try {
  ${openHandle}
  $times = [object[]]@($handle,[long]0,[long]0,[long]0,[long]0)
  if ($native.GetMethod('GetProcessTimes').Invoke($null,$times) -eq 0) { exit 1 }
  $created = $times[1].ToString([System.Globalization.CultureInfo]::InvariantCulture)
  if (${waitForIdentity === null ? "$false" : "$true"}) {
    if ($created -ne '${waitForIdentity ?? ""}' -or $native.GetMethod('WaitForSingleObject').Invoke($null,[object[]]@($handle,[uint32]${CALLER_EXIT_WAIT_MS})) -eq 0) {
      [Console]::WriteLine('gone'); exit 0
    }
    exit 1
  }
  $answer = [object[]]@($handle,[IntPtr]::Zero,[int]0)
  if ($native.GetMethod('IsProcessInJob').Invoke($null,$answer) -eq 0) { exit 1 }
  $membership = if ($answer[2] -eq 0) { 'outside' } else { 'inside' }
  [Console]::WriteLine($membership + ':' + $created)
} finally { $p.Dispose() }`;
  const result = await run(
    windowsSystemPath("WindowsPowerShell\\v1.0\\powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      env: undefined,
      cwd: undefined,
      timeoutMs:
        PROCESS_PROBE_TIMEOUT_MS +
        (waitForIdentity === null ? 0 : CALLER_EXIT_WAIT_MS),
      tolerateNonZeroExit: false,
    },
  );
  return result.stdout.trim();
}

export async function probeWindowsJobProcess(
  run: ProcessRunner,
  pid: number,
): Promise<WindowsJobProcess> {
  const result = await runProbe(run, pid, null);
  const match = /^(inside|outside):(\d{1,20})$/u.exec(result);
  if (match === null || match[2] === undefined)
    throw new Error("Windows did not confirm the process's job membership");
  return { inJob: match[1] === "inside", startIdentity: match[2] };
}

export async function waitForWindowsCallerExit(
  run: ProcessRunner,
  pid: number,
  startIdentity: string,
): Promise<void> {
  if ((await runProbe(run, pid, startIdentity)) !== "gone")
    throw new Error("Windows did not confirm the original command exited");
}

export async function windowsJobRefusesBreakaway(
  run: ProcessRunner,
): Promise<boolean> {
  const directory = await mkdtemp(join(tmpdir(), "traycer-job-"));
  const script = join(directory, "probe.ps1");
  const answer = join(directory, "answer");
  const refused = join(directory, "refused");
  try {
    await writeFile(
      script,
      `\uFEFF$ErrorActionPreference = 'Stop'
${WINDOWS_NATIVE_EMIT_SCRIPT}
$native = New-TraycerNativeType 'TraycerBreakawayProbe' @(
  @{Name='IsProcessInJob'; EntryPoint='IsProcessInJob'; ReturnType=[int]; ParameterTypes=[type[]]@([IntPtr],[IntPtr],[int].MakeByRefType())}
)
$probeArgs = [object[]]@([System.Diagnostics.Process]::GetCurrentProcess().Handle,[IntPtr]::Zero,[int]0)
$checked = $native.GetMethod('IsProcessInJob').Invoke($null,$probeArgs)
if ($checked -eq 0) { exit 1 }
$outside = $probeArgs[2] -eq 0
[System.IO.File]::WriteAllText(${powershellSingleQuoted(answer)}, $outside.ToString())`,
    );
    const launched = await run(
      windowsSystemPath("WindowsPowerShell\\v1.0\\powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        encodePowerShellCommand(renderWindowsLauncherScript(script, refused)),
      ],
      {
        env: undefined,
        cwd: undefined,
        timeoutMs: PROCESS_PROBE_TIMEOUT_MS,
        tolerateNonZeroExit: true,
      },
    );
    if (launched.exitCode !== 0)
      return (
        (await readFile(refused, "utf8").catch(() => null)) === "create-denied"
      );
    const deadline = performance.now() + PROCESS_PROBE_TIMEOUT_MS;
    while (performance.now() < deadline) {
      const result = await readFile(answer, "utf8").catch(() => null);
      if (result === "True") return false;
      if (result === "False") return true;
      await sleep(50);
    }
    return false;
  } catch {
    return false;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}
