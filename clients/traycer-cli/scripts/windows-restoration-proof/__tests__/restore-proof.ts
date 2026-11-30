import commands from "../commands.cjs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  buildScheduledTaskXml,
  queryScheduledTaskXml,
  parseWindowsTaskExecAction,
  buildWindowsTaskActionForLauncher,
  windowsHiddenHostLauncherPath,
} from "../../../src/service/platforms/windows";
import { serviceLabelFor, windowsTaskName } from "../../../src/service/label";
import {
  cliInstallHomeDir,
  cliLogPath,
  cliManifestPath,
  cliSharedHomeDir,
  hostHomeDir,
  hostInstallDir,
} from "../../../src/store/paths";
import {
  writeAndCheckProofInstall,
  proofLauncher,
  proofHostVersion,
  proofStagedCliVersion as stagedVersion,
  writeProofCliEvidence,
} from "./first-start-fixture";
import { writeCliManifest } from "../../../src/manifest/cli-manifest";
import {
  readHostPidMetadata,
  type HostPidMetadata,
} from "../../../src/host/pid-metadata";
import { getPublishedProcessIdentityVerdict } from "../../../src/store/process-identity";
import { probeHostReady } from "@traycer-clients/shared/host-client/host-activity-probe";
import { acquireUpdateAttemptLock } from "@traycer-clients/shared/host-update";
import {
  WINDOWS_RESTART_RECOVERY_ADMISSION_MS,
  WINDOWS_RESTART_STOP_WAIT_MS,
  WINDOWS_RESTART_RECOVERY_MS,
} from "../../../src/upgrade/finalize-helper";
import {
  WINDOWS_RESTORE_RECEIPT_WRITE_WARNING,
  WINDOWS_RESTORE_UNCONFIRMED,
} from "../../../src/service/windows-task-restoration";

const flags = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i],
    value = process.argv[i + 1];
  if (
    key === undefined ||
    !key.startsWith("--") ||
    value === undefined ||
    flags.has(key)
  ) {
    throw new Error("Invalid proof arguments");
  }
  flags.set(key, value);
}
function flag(name: string): string {
  const value = flags.get(name);
  if (value === undefined || value === "")
    throw new Error("Missing proof argument");
  return value;
}
const root = resolve(flag("--root"));
const id = readFileSync(join(root, "fixture.id"), "utf8");
const mode = flag("--mode");
const proofCase = flag("--case");
const cli = resolve(flag("--cli"));
const oldCli = flags.get("--old-cli");
if (
  process.platform !== "win32" ||
  !/^[a-f0-9]{32}$/.test(id) ||
  !root.endsWith(`traycer-win-restore-${id}`) ||
  !["Logon", "Boot"].includes(mode) ||
  (proofCase === "legacy"
    ? mode !== "Logon" || !oldCli
    : oldCli !== undefined) ||
  ![
    "cold",
    "legacy",
    "prepare",
    "in-job",
    "busy-release",
    "busy-deadline",
    "disabled",
    "receipt",
    "hold-lock",
  ].includes(proofCase)
) {
  throw new Error("A disposable Windows logon or boot fixture is required");
}

const slot = `restoreproof-${id}`;
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.DEV_DESKTOP_SLOT = slot;
const windows = process.env.SystemRoot ?? "C:\\Windows";
const powershell = join(
  windows,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const whoami = join(windows, "System32", "whoami.exe");
const label = serviceLabelFor("dev");
const task = windowsTaskName(label);
if (!task.endsWith(id) || task !== flag("--task"))
  throw new Error("Task does not match fixture");
const version = proofHostVersion;
const installedExe = join(hostInstallDir("dev"), "traycer-host.exe");
const hostPath = join(hostHomeDir("dev"), "pid.json");
const proofHost = join(dirname(cli), "traycer-win-restore-test-host.exe");
const liveCli = join(root, "traycer.exe");
const scratch = join(root, "scratch");
const supervisorStderr = join(root, "supervisor.stderr");
const cliHome = cliInstallHomeDir("dev");
const hostHome = hostHomeDir("dev");
for (const path of [cliHome, hostHome, cliSharedHomeDir()]) {
  if (
    !resolve(path)
      .toLowerCase()
      .startsWith(root.toLowerCase() + sep)
  ) {
    throw new Error("The Traycer fixture must use its disposable home");
  }
}
process.env.TEMP = scratch;
process.env.TMP = scratch;
const stagedCli = join(root, "staged-traycer.exe");

function command(path: string, args: string[]): string {
  const result = spawnSync(path, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 25_000,
  });
  if (result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.trim();
    throw new Error(
      `Disposable command ${path} failed (exit ${result.status}): ${detail}`,
    );
  }
  return result.stdout;
}
function changeFixtureTask(action: "register" | "disable"): void {
  command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(dirname(cli), "Set-ProofTask.ps1"),
    "-Action",
    action,
    "-Root",
    root,
  ]);
}

const initialVersion = "1.4.0";
const initialCli = join(dirname(cli), "traycer-live.exe");
const armedProgress = "windows-restart-helper-armed";
const parentFallbackProgress = "windows-restart-helper-parent-fallback";
const armProofDurations = [
  "elapsedMs",
  "entryCheckedMs",
  "incumbentCheckedMs",
  "launcherSpawnedMs",
  "launcherExitedMs",
  "sentinelsCheckedMs",
  "armedSentinelMs",
  "refusalSentinelMs",
  "pipeConnectedMs",
  "beginConfirmedMs",
] as const;
const armProofFlags = [
  "launcherExited",
  "launcherSucceeded",
  "armedSentinelObserved",
  "refusalSentinelObserved",
] as const;

function printArmProof(message: string): void {
  const snapshot: unknown = JSON.parse(message);
  if (snapshot === null || typeof snapshot !== "object") return;
  const fields = new Map<string, number | boolean | null>();
  for (const key of armProofDurations) {
    const value: unknown = Reflect.get(snapshot, key);
    if (
      value === null ||
      (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    )
      fields.set(key, value);
  }
  for (const key of armProofFlags) {
    const value: unknown = Reflect.get(snapshot, key);
    if (typeof value === "boolean") fields.set(key, value);
  }
  if (fields.size === armProofDurations.length + armProofFlags.length)
    console.log(`CLI arm proof: ${JSON.stringify(Object.fromEntries(fields))}`);
}

function recoveryStartFailureClass(value: unknown): string {
  if (typeof value !== "string") return "unavailable";
  if (value === WINDOWS_RESTORE_UNCONFIRMED) return "recovery-edge-unconfirmed";
  if (value === "host-start supervisor did not acknowledge its spawn")
    return "spawn-ack-timeout";
  if (value.startsWith("schtasks /Run failed for "))
    return "scheduler-demand-failed";
  if (
    value.startsWith("schtasks /Run for ") &&
    value.includes("accepted the request but no host spawn evidence appeared")
  ) {
    return "scheduler-demand-without-spawn";
  }
  return "unclassified";
}

function printRecoveryStartProof(lines: readonly string[]): void {
  let swapAt = NaN;
  let startFailure: string | null = null;
  let swapToFailureMs: number | null = null;
  let initialSupervisorInvoked = false;
  let secondSupervisorInvoked = false;
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.message === "Host supervisor command invoked") {
        secondSupervisorInvoked ||= initialSupervisorInvoked;
        initialSupervisorInvoked = true;
      } else if (entry.message === "Finalize-upgrade swap attempted") {
        swapAt = Date.parse(entry.timestamp);
      } else if (entry.message === "Finalize-upgrade service start failed") {
        startFailure = recoveryStartFailureClass(entry.fields?.errorMessage);
        const elapsed = Date.parse(entry.timestamp) - swapAt;
        swapToFailureMs =
          Number.isSafeInteger(elapsed) && elapsed >= 0 ? elapsed : null;
      }
    } catch {
      // A partial log line carries no proof.
    }
  }
  console.error(
    `Fixture recovery start proof: ${JSON.stringify({
      startFailure,
      initialSupervisorInvoked,
      secondSupervisorInvoked,
      swapToFailureMs,
    })}`,
  );
}

const sha256 = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

function signal(name: string): void {
  writeFileSync(join(root, name), "1");
}

async function waitFor<T>(
  explanation: string,
  timeoutMs: number,
  observe: () => T | null | Promise<T | null>,
): Promise<T> {
  const end = performance.now() + timeoutMs;
  do {
    const value = await observe();
    if (performance.now() >= end) break;
    if (value !== null) return value;
    await delay(50);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${explanation}`);
}

function fixtureProcess(
  binary: string,
  args: string[],
  observeLine: ((line: string) => void) | null,
): { child: ChildProcess; done: Promise<number | null> } {
  const child = spawn(binary, args, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const done = new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("close", resolveExit);
  });
  void done.catch(() => undefined);
  let partial = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    const lines = (partial + chunk).split(/\r?\n/u);
    partial = lines.pop() ?? "";
    for (const line of lines) {
      observeLine?.(line);
      try {
        const event = JSON.parse(line);
        if (event?.type === "result" && event.status === "ok") {
          console.log("CLI result: ok");
        } else if (event?.type === "result" && event.status === "error") {
          console.error(
            `CLI result: ${event.error.code}: ${event.error.message}`,
          );
        } else if (
          event?.type === "progress" &&
          event.stage === "windows-restart-arm-proof" &&
          typeof event.message === "string"
        ) {
          printArmProof(event.message);
        } else if (
          event?.type === "progress" &&
          typeof event.stage === "string" &&
          event.stage.startsWith("windows-restart-helper-")
        ) {
          console.log(`CLI decision: ${event.stage}`);
        }
      } catch {}
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    console.error(chunk.trimEnd());
  });
  return { child, done };
}

function runCli(args: string[], observeLine: ((line: string) => void) | null) {
  return fixtureProcess(liveCli, args, observeLine);
}

interface ServingRuntime {
  readonly pid: number;
  readonly processStartIdentity: HostPidMetadata["processStartIdentity"];
}

async function serving(
  afterPid: number | null,
): Promise<ServingRuntime | null> {
  const metadata = await readHostPidMetadata("dev");
  if (
    metadata === null ||
    metadata.pid === afterPid ||
    (await getPublishedProcessIdentityVerdict(
      metadata.pid,
      metadata.processStartIdentity,
    )) !== "current"
  )
    return null;
  return (await probeHostReady(metadata.websocketUrl, 1000))
    ? { pid: metadata.pid, processStartIdentity: metadata.processStartIdentity }
    : null;
}

async function waitForOriginalRuntimeExit(
  runtime: ServingRuntime,
): Promise<void> {
  await waitFor("the original runtime to exit", 30_000, async () => {
    const verdict = await getPublishedProcessIdentityVerdict(
      runtime.pid,
      runtime.processStartIdentity,
    );
    return verdict === "dead" || verdict === "mismatch" ? true : null;
  });
}

async function registrationXml(): Promise<string> {
  const result = await queryScheduledTaskXml(task);
  if (result.kind !== "xml")
    throw new Error(`The registered task XML was not readable: ${result.kind}`);
  return result.xml;
}

function fixtureReceiptPath(parentPid: number): string | null {
  const prefix = /^traycer-cli-finalize-dev-[0-9]+-([0-9]+)-[a-f0-9]+\.ps1$/u;
  for (const name of readdirSync(scratch)) {
    if (prefix.exec(name)?.[1] !== String(parentPid)) continue;
    const script = join(scratch, name);
    if (!existsSync(script.replace(/\.ps1$/u, ".armed"))) continue;
    const receiptName =
      /post-finalize\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json/u.exec(
        readFileSync(script, "utf8"),
      )?.[0];
    if (receiptName !== undefined) return join(cliHome, receiptName);
  }
  return null;
}

function helperControl(action: "suspend" | "resume", parentPid: number): void {
  command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(dirname(cli), "Set-ProofTask.ps1"),
    "-Action",
    action,
    "-Root",
    root,
    "-RestartPid",
    String(parentPid),
  ]);
}

async function holdFixtureLock(): Promise<void> {
  signal("lock-holder-ready");
  await waitFor("the restart to begin stopping", 60_000, () =>
    existsSync(join(root, "contend-lock")) ? true : null,
  );
  const lock = await acquireUpdateAttemptLock({
    hostHomeDir: hostHome,
    reason: "host-restart",
    waitMs: 15_000,
    pollIntervalMs: 50,
  });
  if (lock.kind !== "acquired")
    throw new Error("The disposable update lock was not acquired");
  try {
    signal("lock-held");
    await waitFor(
      "release of the disposable lock",
      WINDOWS_RESTART_STOP_WAIT_MS + WINDOWS_RESTART_RECOVERY_MS,
      () => (existsSync(join(root, "release-lock")) ? true : null),
    );
  } finally {
    await lock.handle.release();
  }
}

async function writePendingUpgrade(): Promise<void> {
  copyFileSync(cli, stagedCli);
  if (oldCli !== undefined) {
    if (
      resolve(oldCli) !==
      join(dirname(cli), "traycer-win-restore-legacy-writer.exe")
    )
      throw new Error("The legacy writer does not belong to this proof kit");
    command(oldCli, [root, liveCli, stagedCli]);
    return;
  }

  await writeProofCliEvidence(stagedCli, root);
  const now = new Date().toISOString();
  await writeCliManifest("dev", {
    version: initialVersion,
    installedAt: now,
    binaryPath: liveCli,
    source: "manual",
    pendingUpgrade: {
      version: stagedVersion,
      stagedBinaryPath: stagedCli,
      stagedAt: now,
      reason: "binary-locked",
      allowDowngrade: false,
      windowsEvidence: "signed-feed-v1",
    },
  });
}

async function prepareTask(): Promise<void> {
  mkdirSync(dirname(installedExe), { recursive: true });
  mkdirSync(dirname(windowsHiddenHostLauncherPath(label)), { recursive: true });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(root, "fixture-runtime.path"), installedExe);
  copyFileSync(proofHost, installedExe);
  copyFileSync(initialCli, liveCli);
  if (
    sha256(initialCli) === sha256(cli) ||
    command(liveCli, ["--version"]).trim() !== initialVersion ||
    command(cli, ["--version"]).trim() !== stagedVersion
  )
    throw new Error(
      "The live and staged CLI fixtures do not have distinct build identities",
    );
  writeFileSync(
    join(dirname(installedExe), "t18-fixture.json"),
    JSON.stringify({
      root,
      pidFile: hostPath,
      hostVersion: version,
      powerShellPath: powershell,
    }),
  );
  await writeAndCheckProofInstall(installedExe);
  const user = command(whoami, ["/user", "/fo", "csv", "/nh"]).match(
    /S-1(?:-\d+){3,}/,
  )?.[0];
  if (user === undefined)
    throw new Error("The ordinary Windows principal was not confirmed");
  const argumentsForCli = {
    command: liveCli,
    args: commands.supervisor,
  };
  const launcherPath = windowsHiddenHostLauncherPath(label);
  const fixtureVariables = [
    ["HOME", root],
    ["USERPROFILE", root],
    ["DEV_DESKTOP_SLOT", slot],
    ["TEMP", scratch],
    ["TMP", scratch],
  ] as const;
  writeFileSync(
    launcherPath,
    proofLauncher({
      cli: argumentsForCli,
      label,
      fixtureVariables,
      supervisorStderr,
      powerShellPath: powershell,
    }),
  );
  const taskXmlPath = join(root, "task.xml");
  const taskXml = buildScheduledTaskXml(
    {
      label,
      cli: argumentsForCli,
      windowsBootRunLevel: mode === "Boot" ? "HighestAvailable" : null,
    },
    user,
    true,
  );
  writeFileSync(taskXmlPath, `\uFEFF${taskXml}`, "utf16le");
}

let ownsTask = false;
let parent: ChildProcess | null = null;
let locker: { child: ChildProcess; done: Promise<number | null> } | null = null;
let suspendedParent: number | null = null;
const suspendedHelperMarker = join(root, "suspended-helper-restart.pid");

function resumeFixtureHelper(parentPid: number): void {
  helperControl("resume", parentPid);
  rmSync(suspendedHelperMarker, { force: true });
}

async function run(): Promise<void> {
  console.log(`Preparing ${proofCase} ${mode}: ${root}`);
  if (proofCase === "hold-lock") return holdFixtureLock();
  if (proofCase === "prepare") return prepareTask();
  if (mode === "Logon") {
    await prepareTask();
    changeFixtureTask("register");
  } else {
    const xml = await registrationXml();
    const action = parseWindowsTaskExecAction(xml);
    const expected = buildWindowsTaskActionForLauncher(
      windowsHiddenHostLauncherPath(label),
    );
    const bootTrigger = /<BootTrigger(?:\s[^>]*)?>/u.test(xml);
    if (
      !bootTrigger ||
      action?.command.toLowerCase() !== expected.command.toLowerCase() ||
      action.argumentsLine.trim() !== expected.argumentsLine
    ) {
      console.error(
        `Boot task action: ${JSON.stringify(action)} (BootTrigger: ${bootTrigger})`,
      );
      console.error(`Intended launcher action: ${JSON.stringify(expected)}`);
      throw new Error("The boot task does not match its disposable launcher");
    }
  }
  ownsTask = true;
  const first = runCli(commands.serviceStart, null);
  parent = first.child;
  if ((await first.done) !== 0)
    throw new Error("The original service did not start");
  const incumbent = await waitFor("original serving runtime", 30_000, () =>
    serving(null),
  );
  const stagedDigest = sha256(cli);
  await writePendingUpgrade();

  const busy = proofCase === "busy-release" || proofCase === "busy-deadline";
  if (busy) {
    locker = fixtureProcess(
      process.execPath,
      [
        "--case",
        "hold-lock",
        "--mode",
        mode,
        "--root",
        root,
        "--cli",
        cli,
        "--task",
        task,
      ],
      null,
    );
    await waitFor("the external holder to be ready to contend", 15_000, () =>
      existsSync(join(root, "lock-holder-ready")) ? true : null,
    );
  }

  let helperPath: string | null = null;
  const startedAt = performance.now();
  const restart = runCli(commands.restart, (line) => {
    try {
      const event = JSON.parse(line);
      if (
        busy &&
        event.type === "progress" &&
        event.stage === "lifecycle-wait" &&
        event.message === "stopping the host service for a restart"
      )
        signal("contend-lock");
      if (
        event.type === "progress" &&
        typeof event.stage === "string" &&
        event.stage.startsWith("windows-restart-helper-")
      )
        helperPath = event.stage;
    } catch {}
  });
  parent = restart.child;
  const pid = parent.pid;
  if (pid === undefined) throw new Error("The real host restart did not start");
  if (proofCase === "in-job") {
    if ((await restart.done) !== 0 || helperPath !== parentFallbackProgress)
      throw new Error(
        `The real restart did not take the in-job parent fallback: ${helperPath ?? "no helper decision"}`,
      );
    await waitFor("a new runtime after the in-job parent restart", 30_000, () =>
      serving(incumbent.pid),
    );
    const manifest = JSON.parse(readFileSync(cliManifestPath("dev"), "utf8"));
    await waitForOriginalRuntimeExit(incumbent);
    if (
      runtimePids().length !== 2 ||
      manifest.pendingUpgrade?.version !== stagedVersion ||
      sha256(liveCli) !== sha256(initialCli) ||
      command(liveCli, ["--version"]).trim() !== initialVersion
    )
      throw new Error(
        "The in-job parent fallback did not preserve the pending upgrade",
      );
    console.log(
      `PASS in-job ${mode} parent stopped and started once, upgrade pending in ${Math.round(performance.now() - startedAt)} ms`,
    );
    return;
  }
  const receiptPath = await waitFor(
    "the completed stop taken by the real helper",
    60_000,
    () => {
      if (helperPath !== null && helperPath !== armedProgress)
        throw new Error(`The real restart did not arm: ${helperPath}`);
      if (parent?.exitCode !== null && helperPath === null)
        throw new Error(
          "The real host restart exited before confirming an owner",
        );
      return helperPath === armedProgress ? fixtureReceiptPath(pid) : null;
    },
  );
  if (proofCase === "disabled" || proofCase === "receipt") {
    writeFileSync(suspendedHelperMarker, String(pid), { flag: "wx" });
    console.log(
      `Suspending the identified helper for restart PID ${pid} in ${root}`,
    );
    suspendedParent = pid;
    helperControl("suspend", pid);
  }

  const exit = await restart.done;
  if (exit !== 0) throw new Error(`The real restart command exited ${exit}`);

  if (busy) {
    await waitFor("external update lock", 15_000, () =>
      existsSync(join(root, "lock-held")) ? true : null,
    );
    if (
      existsSync(receiptPath) ||
      sha256(liveCli) !== sha256(initialCli) ||
      runtimePids().length !== 1
    )
      throw new Error(
        "The external lock did not win admission before recovery",
      );
    if (proofCase === "busy-release") {
      // Exercise waiting beyond the old independent 30-second lock timeout.
      await delay(WINDOWS_RESTART_RECOVERY_ADMISSION_MS + 5_000);
      if (existsSync(receiptPath))
        throw new Error("The helper gave up before the external lock released");
      signal("release-lock");
      if (locker === null || (await locker.done) !== 0)
        throw new Error("The disposable lock holder did not release cleanly");
    }
  } else if (proofCase === "disabled") {
    changeFixtureTask("disable");
  } else if (proofCase === "receipt") {
    // A directory at the generated receipt pathname prevents file publication.
    mkdirSync(receiptPath);
  }
  if (suspendedParent !== null) {
    resumeFixtureHelper(suspendedParent);
    suspendedParent = null;
  }

  if (proofCase === "receipt") {
    await waitFor(
      "the bounded receipt-write warning",
      WINDOWS_RESTART_RECOVERY_MS,
      () =>
        existsSync(cliLogPath("dev")) &&
        readFileSync(cliLogPath("dev"), "utf8").includes(
          WINDOWS_RESTORE_RECEIPT_WRITE_WARNING,
        )
          ? true
          : null,
    );
    if (!statSync(receiptPath).isDirectory())
      throw new Error("An unwritable receipt was published");
  } else {
    const receipt = await waitFor(
      "the real coordinator's receipt",
      WINDOWS_RESTART_STOP_WAIT_MS + WINDOWS_RESTART_RECOVERY_MS,
      () =>
        existsSync(receiptPath)
          ? JSON.parse(readFileSync(receiptPath, "utf8"))
          : null,
    );
    const swapDeferred = proofCase === "busy-deadline";
    const expectedStatus = swapDeferred ? "start-only" : "swapped";
    const failedStart = proofCase === "disabled" || swapDeferred;
    if (
      receipt.status !== expectedStatus ||
      receipt.serviceStartError !==
        (failedStart ? WINDOWS_RESTORE_UNCONFIRMED : null) ||
      receipt.serviceObservation?.status !==
        (failedStart ? "not-ready" : "endpoint-ready") ||
      (!failedStart &&
        (receipt.serviceObservation.metadataRuntimeVersion !== version ||
          receipt.serviceObservation.pidRecordCurrentBeforeAndAfter !== true))
    )
      throw new Error(
        `Unexpected terminal receipt for ${proofCase}: ${receipt.status}, ${JSON.stringify(receipt.serviceObservation)}`,
      );
    if (failedStart) {
      if (
        proofCase === "disabled" &&
        !/<Settings>[\s\S]*?<Enabled>false<\/Enabled>[\s\S]*?<\/Settings>/u.test(
          await registrationXml(),
        )
      )
        throw new Error("The recovery changed the disabled task");
      if (
        swapDeferred &&
        (locker?.child.exitCode !== null ||
          performance.now() - startedAt <
            WINDOWS_RESTART_STOP_WAIT_MS +
              WINDOWS_RESTART_RECOVERY_ADMISSION_MS)
      )
        throw new Error(
          "The external lock was not held through the admission deadline",
        );
      if ((await serving(null)) !== null || runtimePids().length !== 1)
        throw new Error("A recovery runtime started despite the refusal");
      const manifest = JSON.parse(readFileSync(cliManifestPath("dev"), "utf8"));
      if (
        swapDeferred
          ? manifest.pendingUpgrade?.version !== stagedVersion ||
            sha256(liveCli) !== sha256(initialCli)
          : manifest.pendingUpgrade !== null || sha256(liveCli) !== stagedDigest
      )
        throw new Error(
          "The separate swap outcome did not match the installed CLI",
        );
      console.log(`PASS ${proofCase} ${mode} refused with a terminal receipt`);
      return;
    }
  }

  await waitFor(
    "a different runtime answering ready after recovery",
    30_000,
    () => serving(incumbent.pid),
  );
  await waitForOriginalRuntimeExit(incumbent);
  if (runtimePids().length !== 2) {
    throw new Error("The recovery spawned more than one replacement");
  }
  const manifest = JSON.parse(readFileSync(cliManifestPath("dev"), "utf8"));
  if (manifest.pendingUpgrade !== null)
    throw new Error(
      "The coordinator applied the wrong pending upgrade outcome",
    );
  if (
    sha256(liveCli) !== stagedDigest ||
    command(liveCli, ["--version"]).trim() !== stagedVersion
  )
    throw new Error(
      "The installed CLI did not change to the staged bytes and version",
    );
  const elapsedMs = Math.round(performance.now() - startedAt);
  console.log(
    `PASS ${proofCase} ${mode} replacement answered ready in ${elapsedMs} ms`,
  );
}

function runtimePids(): string[] {
  return readdirSync(root).filter((name) =>
    /^runtime\.[0-9]+\.json$/u.test(name),
  );
}

export const proofRun = run()
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "The restoration fixture failed",
    );
    if (ownsTask) {
      const cliLog = cliLogPath("dev");
      console.error(`Fixture CLI log: ${cliLog}`);
      if (existsSync(cliLog)) {
        const lines = readFileSync(cliLog, "utf8")
          .trim()
          .split(/\r?\n/u)
          .slice(-50);
        printRecoveryStartProof(lines);
        for (const line of lines) {
          try {
            const entry = JSON.parse(line);
            if (typeof entry.message === "string")
              console.error(`Fixture CLI: ${entry.message}`);
            if (typeof entry.error?.message === "string")
              console.error(`Fixture CLI error: ${entry.error.message}`);
          } catch {}
        }
      }
      console.error(`Fixture supervisor stderr: ${supervisorStderr}`);
      if (existsSync(supervisorStderr))
        console.error(readFileSync(supervisorStderr, "utf8").trimEnd());
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    if (proofCase === "hold-lock" || proofCase === "prepare") return;
    try {
      if (suspendedParent !== null) resumeFixtureHelper(suspendedParent);
    } finally {
      if (parent?.exitCode === null) parent.kill();
      if (locker?.child.exitCode === null) {
        signal("contend-lock");
        signal("release-lock");
      }
      if (locker !== null && (await locker.done) !== 0)
        throw new Error("The disposable lock holder did not release cleanly");
    }
  })
  .catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : "The restoration fixture could not clean up",
    );
    process.exitCode = 1;
  });
