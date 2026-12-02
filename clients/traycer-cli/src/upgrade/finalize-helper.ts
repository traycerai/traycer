import { DRAIN_WATCHDOG_MS } from "../runner/exit";
import type { WindowsRestartIncumbent } from "../host/windows-restart-incumbent";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { spawn, type SpawnOptions } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { HOST_START_ADOPTION_MAX_AGE_MS } from "@traycer-clients/shared/host-start-adoption/spawn-edge-bounds";
import {
  HARD_EXIT_DEADLINE_MS,
  SHUTDOWN_FORCE_EXIT_MS,
  WINDOWS_RESTART_SEQUENCE_TIMEOUT_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import { powershellSingleQuoted } from "@traycer-clients/shared/platform/powershell-quote";
import {
  probeProcessLivenessAsync,
  type ProcessLivenessVerdict,
} from "@traycer/protocol/config/process-liveness";
import { windowsSystemPath } from "../service/windows-system-path";
import {
  WINDOWS_FINALIZE_FILE_IO_MS,
  WINDOWS_RESTART_READINESS_SAMPLE_MAX_MS,
  WINDOWS_RESTORE_RECEIPT_WRITE_WARNING,
  WINDOWS_RESTORE_UNCONFIRMED,
} from "../service/windows-task-restoration";
import {
  clearPendingUpgrade,
  readCliManifest,
  type CliPendingUpgrade,
} from "../manifest/cli-manifest";
import { readCliBinaryVersion } from "../store/cli-binary-version";
import type { Environment } from "../runner/environment";
import { isErrnoException } from "../runner/errors";
import {
  readAuthenticatedWindowsCliVersion,
  UNVERIFIED_WINDOWS_CLI_MESSAGE,
} from "./windows-cli-publication";
import {
  cliLogPath,
  cliPostFinalizeMarkerPath,
  ensureCliInstallHomeDir,
  newCliPostFinalizeReceiptPath,
} from "../store/paths";

// Pending CLI upgrade finalize - detached helper path.
//
// `traycer cli upgrade` stages a new CLI binary on disk and records
// `pendingUpgrade` in the install manifest when it can't atomically
// replace the live binary (Windows: the live `.exe` is held open by
// the current CLI process or its supervisor; cross-platform: the
// install dir is read-only). `traycer host restart` then tries to
// finalise the swap in-process between service stop and service start.
//
// That in-process attempt is sufficient on POSIX, where rename
// succeeds even on an open file. On Windows the *current* CLI process
// that's running `host restart` is itself running from the live
// .exe, so even after the host supervisor releases its lock the
// MoveFileEx in renameSync fails with EBUSY. We can't release that
// lock without exiting the CLI process.
//
// The detached helper closes that gap:
//
//   1. The CLI writes a short PowerShell (Windows) or POSIX shell
//      script to a temp path, with the parent CLI's pid baked in, and
//      launches it so that it outlives the CLI (see "Launching on
//      Windows" below for why that is not a detached spawn there).
//   2. On Windows the script proves it is outside every job object and
//      verifies its private executable copy before publishing "armed".
//      The CLI waits up to `HELPER_ARM_WAIT_MS` for a complete PID.
//      During a Windows restart the helper acknowledges the completed stop
//      before taking recovery. The commit admits only the optional swap.
//   3. Parent exit releases the live binary for the swap. The Windows helper
//      can attempt recovery without waiting for that exit.
//   4. The Windows helper runs its workers from a digest-bound private copy
//      of the parent CLI. The finalizer acquires the same cli-lock as other
//      mutations.
//   5. The Windows coordinator can authorize one guarded start and records
//      the swap separately from the service observation.
//   6. The next `host restart` reconciles the receipts. Later successful
//      starts supersede prior start failures. Doctor reads without consuming.
//
// Fail-safe: if the helper cannot complete (the script never arms, the
// swap fails, the lock times out, the OS service start fails), the
// marker either isn't written or records "swap-failed", and
// `pendingUpgrade` stays populated. Doctor continues to emit
// `CLI_UPGRADE_PENDING` and Settings/Doctor surface it via the existing
// card.
//
// Launching on Windows. `spawn(..., { detached: true })` there is
// DETACHED_PROCESS (libuv v1.52.1, the version Node 24.20 bundles,
// `src/win/process.c:1052-1064`): PowerShell starts with no console and
// exits 0 without running a line of the script. That was measured on
// Windows Server 2022 from node and bun, over ssh and in the console
// session, and it is why this helper used to never run. So the CLI
// spawns a NON-detached `powershell.exe` launcher and awaits it. The
// launcher calls CreateProcessW with CREATE_BREAKAWAY_FROM_JOB |
// CREATE_NO_WINDOW on the helper script:
//
//  - The launcher runs without a console window (`windowsHide` with no
//    inherited stdio is CREATE_NO_WINDOW, `process.c:1034-1043`). The
//    helper also uses CREATE_NO_WINDOW; neither process inherits the
//    CLI's stdio handles.
//  - libuv assigns the launcher to a kill-on-close job
//    (`process.c:1082-1100`), and an outer supervisor may assign the CLI
//    to another. Win32-OpenSSH, for example, puts an exec-mode session in
//    a KILL_ON_JOB_CLOSE | BREAKAWAY_OK job. SILENT_BREAKAWAY_OK on libuv's
//    job alone does not release the helper from that outer ssh job.
//    Explicit breakaway requests escape from each permitting job in the
//    chain. Before writing `armed`, the helper checks IsProcessInJob with
//    a NULL job handle, which tests membership in ANY job. If it remains
//    in a job or the check fails, it writes a fixed `.not-armed` reason
//    and exits. The CLI then relaunches the host with the upgrade pending.
//  - The launcher's own script travels as `-EncodedCommand` (UTF-16LE,
//    base64), so the CLI never quotes a path on its command line. The
//    helper path inside it is a PowerShell single-quoted literal before
//    the launcher passes it as a quoted argument to CreateProcessW.
//  - Its stdio is ignored, never piped. A helper that inherited a pipe
//    would hold it open, and the CLI could not exit until the helper did
//    - while the helper waits for the CLI to exit.
//  - The `.ps1` starts with a UTF-8 BOM. Windows PowerShell 5.1 reads a
//    BOM-less `-File` script in the ANSI code page, which garbles a
//    non-ASCII path before its quoting matters.

export interface ScheduleHelperOptions {
  readonly environment: Environment;
  readonly stagedBinaryPath: string;
  readonly stagedSha256?: string | null;
  readonly currentWindowsRunner?: WindowsFinalizeRunner;
  readonly incumbent?: WindowsRestartIncumbent;
  readonly livePath: string;
  // pid of the current CLI process. The helper waits for this pid to
  // exit before attempting the binary swap.
  readonly parentPid: number;
  // Maximum seconds the helper will wait for parent exit before giving
  // up and writing a "parent-still-alive" marker.
  readonly parentExitTimeoutSeconds: number;
  // Platform the helper script targets. Threaded through explicitly
  // (instead of reading os.platform()) so tests can validate the
  // Windows code path from a POSIX dev machine.
  readonly platform: NodeJS.Platform;
  // Test seam - replace the actual spawn() / writeFileSync() calls
  // with stubs that record arguments instead of touching the OS.
  readonly spawnImpl: SpawnImpl;
  readonly writeImpl: WriteImpl;
  // The clock the wait for the armed sentinel runs on. Tests pass a fake
  // one, so the bound is proven without being waited out.
  readonly armWait: HelperArmWaitDeps;
  readonly observeWindowsArm?: (stage: WindowsHelperArmObservation) => void;
}

export type WindowsHelperArmObservation =
  | "launcher-spawned"
  | "launcher-exited"
  | "launcher-succeeded"
  | "sentinels-checked"
  | "armed-sentinel"
  | "refusal-sentinel";

interface WindowsFinalizeRunner {
  readonly path: string;
  readonly sha256: string;
  readonly legacyDetached: boolean;
}

// Narrow surface of `child_process.spawn` we use. Tests substitute a
// stub that records the spawn call without launching anything.
export type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => SpawnedProcess;

export interface SpawnedProcess {
  readonly pid: number | undefined;
  unref: () => void;
  kill: () => void;
  // Settles once the process has exited or failed to start; never
  // rejects. Only the Windows launcher is awaited - the POSIX helper IS
  // the spawned process, and is left running.
  readonly exited: Promise<SpawnedProcessExit>;
}

export interface SpawnedProcessExit {
  // null when the process never started or was killed by a signal.
  readonly exitCode: number | null;
  // Why there is no exit code: the start error, or the signal.
  readonly errorMessage: string | null;
}

export type WriteImpl = (path: string, body: string) => Promise<void>;

export interface HelperArmWaitDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly waitMs: number;
  readonly pollIntervalMs: number;
}

// On the Windows review VM, four runs of the exact generated launcher and a
// stand-in helper using the production arm guard reached `.armed` in
// 725.96-1028.60 ms (upper bounds from Node invocation), including CJK TEMP.
// This measures the fixture handoff, not the full production helper.
// Keep the 10 s bound for slow PowerShell starts under antivirus, while a
// helper that never runs still brings the host back in seconds.
// The restart holds the CLI lock while it arms the helper before stopping the host.
export const HELPER_ARM_WAIT_MS = 10_000;
export const WINDOWS_HELPER_DID_NOT_ARM = "The CLI upgrade helper did not arm.";

export const defaultHelperArmWaitDeps: HelperArmWaitDeps = {
  // Keep the arm allowance independent of wall-clock corrections.
  now: () => performance.now(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  waitMs: HELPER_ARM_WAIT_MS,
  pollIntervalMs: 100,
};

export interface ScheduleHelperResult {
  // `armed`: the Windows helper is outside every job and holds the
  // verified copy. The acknowledgement does not transfer restoration.
  readonly status: "armed" | "skipped" | "failed";
  readonly platform: NodeJS.Platform;
  readonly scriptPath: string | null;
  // The sentinel the script writes only after it has escaped every job.
  readonly armedPath: string | null;
  readonly markerPath: string;
  // The helper script's own pid, as it wrote it into the sentinel.
  readonly helperPid: number | null;
  readonly errorMessage: string | null;
  readonly restartHandoff?: WindowsRestartHandoff;
  readonly refusalReason?: ArmRefusalReason;
}

export interface WindowsRestartHandoff {
  readonly pipe: string;
  readonly commitPath: string;
  readonly helperPid: number;
}

export interface WindowsRestartControl {
  begin(): Promise<void>;
  stopped(
    monotonicStopMs: number,
    stopRequestedAt: string,
  ): Promise<"taking" | "not-sent" | "unconfirmed">;
  close(): void;
}

async function* windowsRestartControlLines(
  socket: Socket,
): AsyncGenerator<string> {
  let buffered = "";
  for await (const bytes of socket) {
    if (!Buffer.isBuffer(bytes)) return;
    buffered += bytes.toString("utf8");
    let end = buffered.indexOf("\n");
    while (end >= 0) {
      yield buffered.slice(0, end).replace(/\r$/u, "");
      buffered = buffered.slice(end + 1);
      end = buffered.indexOf("\n");
    }
    if (buffered.length > 32) return;
  }
}

export async function connectWindowsRestartControl(
  handoff: WindowsRestartHandoff,
  timeoutMs: number,
): Promise<WindowsRestartControl> {
  const socket = createConnection(`\\\\.\\pipe\\${handoff.pipe}`);
  const iterator = windowsRestartControlLines(socket);
  let takingDeadline: NodeJS.Timeout | undefined;
  const close = (): void => {
    clearTimeout(connectDeadline);
    clearTimeout(takingDeadline);
    socket.destroy();
  };
  const armUntil = performance.now() + timeoutMs;
  const connectDeadline = setTimeout(close, Math.max(1, timeoutMs));
  socket.on("error", close);
  try {
    const ready = await iterator.next();
    if (ready.done || ready.value !== "armed") {
      throw new Error(WINDOWS_HELPER_DID_NOT_ARM);
    }
    return {
      begin: async () => {
        socket.write("stop\n");
        const acknowledged = await iterator.next();
        if (
          acknowledged.done ||
          acknowledged.value !== "owned" ||
          performance.now() >= armUntil
        ) {
          throw new Error(WINDOWS_HELPER_DID_NOT_ARM);
        }
        clearTimeout(connectDeadline);
      },
      stopped: async (monotonicStopMs, stopRequestedAt) => {
        if (socket.destroyed || !socket.writable) return "not-sent";
        const takingUntil = performance.now() + HELPER_ARM_WAIT_MS;
        takingDeadline = setTimeout(close, HELPER_ARM_WAIT_MS);
        try {
          socket.write(`stopped ${monotonicStopMs} ${stopRequestedAt}\n`);
          const acknowledged = await iterator.next();
          return !acknowledged.done &&
            acknowledged.value === "taking" &&
            performance.now() < takingUntil
            ? "taking"
            : "unconfirmed";
        } catch {
          // Once the write was attempted, the helper may own restoration even
          // if its acknowledgement never reaches the parent.
          return "unconfirmed";
        } finally {
          close();
        }
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

// Real implementations used by `host restart` in production. Exposed
// for tests that want to round-trip a real helper invocation; the
// scheduling tests substitute their own.
export const defaultSpawnImpl: SpawnImpl = (command, args, options) => {
  const child = spawn(command, [...args], options);
  const exited = new Promise<SpawnedProcessExit>((resolve) => {
    // A start failure (ENOENT for a missing powershell.exe) arrives as an
    // `error` event, never a throw, and an unlistened one crashes the
    // CLI. `on`, not `once`: a later `kill` can emit one too.
    child.on("error", (err) => {
      resolve({ exitCode: null, errorMessage: err.message });
    });
    child.once("exit", (code, signal) => {
      resolve({
        exitCode: code,
        errorMessage: signal === null ? null : `killed by ${signal}`,
      });
    });
  });
  return {
    pid: child.pid,
    unref: () => child.unref(),
    kill: () => {
      child.kill();
    },
    exited,
  };
};

export const defaultWriteImpl: WriteImpl = async (path, body) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, { encoding: "utf8", mode: 0o700 });
};

// Schedule the helper and wait for it to arm. Returns a structured result
// so the host-restart command can surface the outcome in its NDJSON
// payload without throwing on best-effort failures. Throws only for
// programmer errors (e.g. an unsupported platform reached this path).
export async function scheduleFinalizationHelper(
  opts: ScheduleHelperOptions,
): Promise<ScheduleHelperResult> {
  const platform = opts.platform;
  const markerPath = newCliPostFinalizeReceiptPath(opts.environment);
  if (platform !== "win32" && platform !== "linux" && platform !== "darwin") {
    return {
      status: "skipped",
      platform,
      scriptPath: null,
      armedPath: null,
      markerPath,
      helperPid: null,
      errorMessage: `finalize helper does not support platform '${platform}'`,
    };
  }
  const windowsRunner = opts.currentWindowsRunner ?? null;
  if (platform === "win32" && windowsRunner === null) {
    return {
      status: "failed",
      platform,
      scriptPath: null,
      armedPath: null,
      markerPath,
      helperPid: null,
      errorMessage: UNVERIFIED_WINDOWS_CLI_MESSAGE,
    };
  }
  try {
    await ensureCliInstallHomeDir(opts.environment);
  } catch (error) {
    if (platform !== "win32") throw error;
    return {
      status: "failed",
      platform,
      scriptPath: null,
      armedPath: null,
      markerPath,
      helperPid: null,
      errorMessage: "The CLI upgrade helper could not prepare its files.",
    };
  }

  const files = makeHelperFilePaths(opts.environment, platform);
  const restartPipe =
    platform === "win32" ? `traycer-cli-restart-${randomUUID()}` : null;
  const scriptBody =
    restartPipe !== null && windowsRunner !== null
      ? renderWindowsHelperScript({
          parentPid: opts.parentPid,
          stagedBinaryPath: opts.stagedBinaryPath,
          runner: windowsRunner,
          expectedPendingSha256: opts.stagedSha256 ?? null,
          livePath: opts.livePath,
          markerPath,
          logPath: cliLogPath(opts.environment),
          armedPath: files.armedPath,
          notArmedPath: files.notArmedPath,
          committedPath: files.committedPath,
          timeoutSeconds: opts.parentExitTimeoutSeconds,
          restartPipe,
          incumbent: opts.incumbent ?? { supervisor: null, runtime: null },
        })
      : renderPosixHelperScript({
          parentPid: opts.parentPid,
          stagedBinaryPath: opts.stagedBinaryPath,
          livePath: opts.livePath,
          markerPath,
          armedPath: files.armedPath,
          abandonedPath: files.abandonedPath,
          timeoutSeconds: opts.parentExitTimeoutSeconds,
        });
  const failed = (errorMessage: string): ScheduleHelperResult => ({
    status: "failed",
    platform,
    scriptPath: files.scriptPath,
    armedPath: files.armedPath,
    markerPath,
    helperPid: null,
    errorMessage,
  });

  try {
    await opts.writeImpl(files.scriptPath, scriptBody);
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err));
  }

  const spawnDescriptor = buildSpawnDescriptor({
    platform,
    scriptPath: files.scriptPath,
    notArmedPath: files.notArmedPath,
  });
  let launched: SpawnedProcess;
  try {
    launched = opts.spawnImpl(
      spawnDescriptor.command,
      spawnDescriptor.args,
      spawnDescriptor.options,
    );
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err));
  }

  if (platform === "win32") opts.observeWindowsArm?.("launcher-spawned");
  const armed = await awaitHelperArmed({
    platform,
    launched,
    armedPath: files.armedPath,
    notArmedPath: files.notArmedPath,
    wait: opts.armWait,
    observeWindowsArm: opts.observeWindowsArm ?? null,
  }).catch(() => ({
    status: "failed" as const,
    helperPid: null,
    errorMessage: WINDOWS_HELPER_DID_NOT_ARM,
    refusalReason: undefined,
  }));
  if (armed.status === "armed") {
    return {
      status: "armed",
      platform,
      scriptPath: files.scriptPath,
      armedPath: files.armedPath,
      markerPath,
      helperPid: armed.helperPid,
      errorMessage: null,
      ...(restartPipe === null || armed.helperPid === null
        ? {}
        : {
            restartHandoff: {
              pipe: restartPipe,
              commitPath: files.committedPath,
              helperPid: armed.helperPid,
            },
          }),
    };
  }
  if (platform !== "win32") {
    try {
      await opts.writeImpl(files.abandonedPath, "");
    } catch {
      // The caller still owns the relaunch.
    }
  }
  return {
    ...failed(armed.errorMessage ?? "the finalize helper did not arm"),
    ...(armed.refusalReason === undefined
      ? {}
      : { refusalReason: armed.refusalReason }),
  };
}

// Wait, within one `wait.waitMs` budget, for the launcher to exit (Windows
// only) and then for the helper to write `armedPath` or `notArmedPath`.
async function awaitHelperArmed(opts: {
  readonly platform: NodeJS.Platform;
  readonly launched: SpawnedProcess;
  readonly armedPath: string;
  readonly notArmedPath: string;
  readonly wait: HelperArmWaitDeps;
  readonly observeWindowsArm:
    | ((stage: WindowsHelperArmObservation) => void)
    | null;
}): Promise<
  Pick<
    ScheduleHelperResult,
    "status" | "helperPid" | "errorMessage" | "refusalReason"
  >
> {
  const { launched, wait } = opts;
  const deadline = wait.now() + wait.waitMs;
  if (opts.platform === "win32") {
    // Awaited: the launcher exits as soon as CreateProcessW returns. A
    // non-zero exit means the helper could not be created.
    const launcher: { exit: SpawnedProcessExit | null } = { exit: null };
    void launched.exited.then((exit) => {
      launcher.exit = exit;
      opts.observeWindowsArm?.("launcher-exited");
      if (exit.exitCode === 0) opts.observeWindowsArm?.("launcher-succeeded");
    });
    while (launcher.exit === null) {
      if (wait.now() >= deadline) {
        // A ref'd child would also hold this CLI open.
        launched.kill();
        return {
          status: "failed",
          helperPid: null,
          errorMessage: `the finalize helper launcher did not exit within ${wait.waitMs} ms`,
        };
      }
      await wait.sleep(wait.pollIntervalMs);
    }
    if (launcher.exit.exitCode !== 0) {
      const reason = await readNotArmedReason(opts.notArmedPath);
      opts.observeWindowsArm?.("sentinels-checked");
      if (reason !== null) opts.observeWindowsArm?.("refusal-sentinel");
      return {
        status: "failed",
        helperPid: null,
        ...(isArmRefusal(reason) ? { refusalReason: reason } : {}),
        errorMessage: `the finalize helper launcher failed (${
          reason ??
          launcher.exit.errorMessage ??
          `exit code ${launcher.exit.exitCode}`
        })`,
      };
    }
  } else {
    // The detached `/bin/sh` is the helper itself.
    launched.unref();
  }
  for (;;) {
    if (opts.platform === "win32") {
      const reason = await readNotArmedReason(opts.notArmedPath);
      if (reason !== null) {
        opts.observeWindowsArm?.("sentinels-checked");
        opts.observeWindowsArm?.("refusal-sentinel");
        return {
          status: "failed",
          helperPid: null,
          ...(isArmRefusal(reason) ? { refusalReason: reason } : {}),
          errorMessage:
            reason === "runner-unverified"
              ? UNVERIFIED_WINDOWS_CLI_MESSAGE
              : `the finalize helper did not arm (${reason})`,
        };
      }
    }
    const sentinel = await readArmedSentinel(opts.armedPath);
    if (opts.platform === "win32") {
      opts.observeWindowsArm?.("sentinels-checked");
      if (sentinel.present) opts.observeWindowsArm?.("armed-sentinel");
    }
    const expired = wait.now() >= deadline;
    if (sentinel.armed && !expired) {
      return { status: "armed", helperPid: sentinel.pid, errorMessage: null };
    }
    if (expired) {
      return {
        status: "failed",
        helperPid: null,
        errorMessage: `the finalize helper did not start within ${wait.waitMs} ms`,
      };
    }
    await wait.sleep(wait.pollIntervalMs);
  }
}

type ArmRefusalReason = "runner-unverified" | "in-job" | "job-check-failed";

function isArmRefusal(
  reason: NotArmedReason | null,
): reason is ArmRefusalReason {
  return (
    reason === "runner-unverified" ||
    reason === "in-job" ||
    reason === "job-check-failed"
  );
}

type NotArmedReason =
  | "runner-unverified"
  | "arm-publish-failed"
  | "in-job"
  | "job-check-failed"
  | "create-denied"
  | "create-failed"
  | "launcher-failed"
  | "unrecognized-refusal";

// The helper and launcher write only these fixed reason codes. Treat any
// other contents as an unrecognized refusal, never echoing a temp-file
// payload into the restart result.
async function readNotArmedReason(
  path: string,
): Promise<NotArmedReason | null> {
  let reason: string;
  try {
    reason = (await readFile(path, "utf8")).trim();
  } catch {
    return null;
  }
  if (
    reason === "runner-unverified" ||
    reason === "arm-publish-failed" ||
    reason === "in-job" ||
    reason === "job-check-failed" ||
    reason === "create-denied" ||
    reason === "create-failed" ||
    reason === "launcher-failed"
  ) {
    return reason;
  }
  return "unrecognized-refusal";
}

// The Windows helper publishes a complete PID only after job and digest
// verification. Missing, malformed, or unreadable content is not an arm.
async function readArmedSentinel(
  armedPath: string,
): Promise<
  | { readonly present: boolean; readonly armed: false }
  | { readonly present: true; readonly armed: true; readonly pid: number }
> {
  let text: string;
  try {
    text = await readFile(armedPath, "utf8");
  } catch {
    return { present: false, armed: false };
  }
  const contents = text.trim();
  const pid = Number(contents);
  return /^[1-9][0-9]*$/u.test(contents) && Number.isSafeInteger(pid)
    ? { present: true, armed: true, pid }
    : { present: true, armed: false };
}

// The script and its sidecar files, side by side:
// `<stem>.ps1` (or `.sh`), `<stem>.armed`, `<stem>.not-armed`,
// `<stem>.abandoned`.
function makeHelperFilePaths(
  environment: Environment,
  platform: NodeJS.Platform,
): {
  readonly scriptPath: string;
  readonly armedPath: string;
  readonly notArmedPath: string;
  readonly abandonedPath: string;
  readonly committedPath: string;
} {
  const ext = platform === "win32" ? ".ps1" : ".sh";
  const stamp = `${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  const stem = join(tmpdir(), `traycer-cli-finalize-${environment}-${stamp}`);
  return {
    scriptPath: `${stem}${ext}`,
    armedPath: `${stem}.armed`,
    notArmedPath: `${stem}.not-armed`,
    abandonedPath: `${stem}.abandoned`,
    committedPath: `${stem}.committed`,
  };
}

function buildSpawnDescriptor(opts: {
  readonly platform: NodeJS.Platform;
  readonly scriptPath: string;
  readonly notArmedPath: string;
}): {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
} {
  if (opts.platform === "win32") {
    // Never `detached`: see "Launching on Windows" at the top of this file.
    return {
      command: windowsSystemPath("WindowsPowerShell\\v1.0\\powershell.exe"),
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encodePowerShellCommand(
          renderWindowsLauncherScript(opts.scriptPath, opts.notArmedPath),
        ),
      ],
      options: {
        detached: false,
        stdio: "ignore",
        windowsHide: true,
        // The system PowerShell path is explicit.
        env: process.env,
      },
    };
  }
  return {
    command: "/bin/sh",
    args: [opts.scriptPath],
    options: {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
    },
  };
}

// Build only in-memory P/Invoke metadata. Windows PowerShell 5.1's Add-Type
// invokes a compiler through TEMP, which can fail before the launcher runs
// when a user profile or chosen TEMP path contains non-ASCII characters.
const WINDOWS_NATIVE_EMIT_SCRIPT = `function New-TraycerNativeType {
  param([string]$Name, [object[]]$Methods)
  $assemblyName = [System.Reflection.AssemblyName]::new($Name)
  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly(
    $assemblyName, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
  $module = $assembly.DefineDynamicModule($Name)
  $typeFlags = [System.Reflection.TypeAttributes]::Public -bor
    [System.Reflection.TypeAttributes]::Sealed -bor
    [System.Reflection.TypeAttributes]::Abstract
  $builder = $module.DefineType($Name, $typeFlags)
  $methodFlags = [System.Reflection.MethodAttributes]::Public -bor
    [System.Reflection.MethodAttributes]::Static -bor
    [System.Reflection.MethodAttributes]::PinvokeImpl
  $importCtor = [System.Runtime.InteropServices.DllImportAttribute].GetConstructor([type[]]@([string]))
  $importFields = [System.Reflection.FieldInfo[]]@(
    [System.Runtime.InteropServices.DllImportAttribute].GetField('SetLastError'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('EntryPoint'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('CharSet'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('CallingConvention'),
    [System.Runtime.InteropServices.DllImportAttribute].GetField('ExactSpelling'))
  $createMethod = $null
  $createParameters = $null
  foreach ($spec in $Methods) {
    $parameters = [type[]]$spec.ParameterTypes
    # The convenience P/Invoke API writes an import map before SetCustomAttribute.
    # On .NET Framework that first map keeps SetLastError=false even when
    # the later DllImport attribute says true. DefineMethod plus ONE full
    # import attribute preserves the native error for the immediate wrapper.
    $method = $builder.DefineMethod(
      $spec.Name, $methodFlags, $spec.ReturnType, $parameters)
    $import = [System.Reflection.Emit.CustomAttributeBuilder]::new(
      $importCtor, [object[]]@('kernel32.dll'), $importFields,
      [object[]]@(
        $true, $spec.EntryPoint,
        [System.Runtime.InteropServices.CharSet]::Unicode,
        [System.Runtime.InteropServices.CallingConvention]::Winapi, $true))
    $method.SetCustomAttribute($import)
    $method.SetImplementationFlags(
      $method.GetMethodImplementationFlags() -bor
      [System.Reflection.MethodImplAttributes]::PreserveSig)
    if ($spec.Name -eq 'CreateProcessNative') {
      $createMethod = $method
      $createParameters = $parameters
    }
  }
  if ($null -ne $createMethod) {
    # Capture Marshal's saved native error in the same emitted method as
    # CreateProcessW. PowerShell calls between the P/Invoke and a later
    # GetLastWin32Error query clobber it on Windows PowerShell 5.1.
    $wrapperFlags = [System.Reflection.MethodAttributes]::Public -bor
      [System.Reflection.MethodAttributes]::Static
    $wrapper = $builder.DefineMethod(
      'TryCreateProcess', $wrapperFlags, [int], $createParameters)
    $il = $wrapper.GetILGenerator()
    for ($index = 0; $index -lt $createParameters.Length; $index++) {
      $il.Emit([System.Reflection.Emit.OpCodes]::Ldarg_S, [byte]$index)
    }
    $il.Emit([System.Reflection.Emit.OpCodes]::Call, $createMethod)
    $failed = $il.DefineLabel()
    $il.Emit([System.Reflection.Emit.OpCodes]::Brfalse_S, $failed)
    $il.Emit([System.Reflection.Emit.OpCodes]::Ldc_I4_0)
    $il.Emit([System.Reflection.Emit.OpCodes]::Ret)
    $il.MarkLabel($failed)
    $errorMethod = [System.Runtime.InteropServices.Marshal].GetMethod(
      'GetLastWin32Error', [type[]]@())
    $il.Emit([System.Reflection.Emit.OpCodes]::Call, $errorMethod)
    $il.Emit([System.Reflection.Emit.OpCodes]::Ret)
  }
  return $builder.CreateType()
}`;

// The command and STARTUPINFO are allocated as native Unicode buffers.
// Keeping the P/Invoke signature primitive avoids another emitted struct
// layout, while the offsets below are the documented x86/x64 Win32 layouts.
function renderWindowsLauncherScript(
  scriptPath: string,
  notArmedPath: string,
): string {
  return `$ErrorActionPreference = 'Stop'
$notArmedPath = ${psString(notArmedPath)}
$application = [IntPtr]::Zero
$command = [IntPtr]::Zero
$startup = [IntPtr]::Zero
$processInfo = [IntPtr]::Zero
$exitCode = 1
try {
${WINDOWS_NATIVE_EMIT_SCRIPT}
  $native = New-TraycerNativeType 'TraycerLauncherNative' @(
    @{
      Name = 'CreateProcessNative'
      EntryPoint = 'CreateProcessW'
      ReturnType = [int]
      ParameterTypes = [type[]]@(
        [IntPtr], [IntPtr], [IntPtr], [IntPtr], [int], [uint32],
        [IntPtr], [IntPtr], [IntPtr], [IntPtr])
    },
    @{
      Name = 'CloseHandle'
      EntryPoint = 'CloseHandle'
      ReturnType = [int]
      ParameterTypes = [type[]]@([IntPtr])
    })
  $powershellExe = Join-Path $PSHOME 'powershell.exe'
  $commandLine = '"' + $powershellExe +
    '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ${psString(scriptPath)} + '"'
  $application = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($powershellExe)
  $command = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($commandLine)
  $startupSize = if ([IntPtr]::Size -eq 8) { 104 } else { 68 }
  $processInfoSize = if ([IntPtr]::Size -eq 8) { 24 } else { 16 }
  $startup = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($startupSize)
  $processInfo = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($processInfoSize)
  $zeroBytes = [byte[]]([System.Array]::CreateInstance([byte], $startupSize))
  [System.Runtime.InteropServices.Marshal]::Copy($zeroBytes, 0, $startup, $startupSize)
  [System.Runtime.InteropServices.Marshal]::Copy($zeroBytes, 0, $processInfo, $processInfoSize)
  [System.Runtime.InteropServices.Marshal]::WriteInt32($startup, $startupSize)
  $flags = [uint32](0x01000000 -bor 0x08000000)
  $createError = [int]$native.GetMethod('TryCreateProcess').Invoke(
    $null, [object[]]@(
      $application, $command, [IntPtr]::Zero, [IntPtr]::Zero, [int]0,
      $flags, [IntPtr]::Zero, [IntPtr]::Zero, $startup, $processInfo))
  if ($createError -ne 0) {
    $reason = if ($createError -eq 5) { 'create-denied' } else { 'create-failed' }
    [System.IO.File]::WriteAllText($notArmedPath, $reason)
  } else {
    $processHandle = [System.Runtime.InteropServices.Marshal]::ReadIntPtr($processInfo, 0)
    $threadHandle = [System.Runtime.InteropServices.Marshal]::ReadIntPtr(
      $processInfo, [IntPtr]::Size)
    [void]$native.GetMethod('CloseHandle').Invoke($null, [object[]]@($threadHandle))
    [void]$native.GetMethod('CloseHandle').Invoke($null, [object[]]@($processHandle))
    $exitCode = 0
  }
} catch {
  # A binding, allocation or setup failure must also be a prompt, fixed
  # refusal. The scheduler then relaunches the host with upgrade pending.
  try { [System.IO.File]::WriteAllText($notArmedPath, 'launcher-failed') } catch {}
} finally {
  if ($application -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($application)
  }
  if ($command -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($command)
  }
  if ($startup -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($startup)
  }
  if ($processInfo -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($processInfo)
  }
}
exit $exitCode`;
}

// `powershell.exe -EncodedCommand` takes base64 of the script's UTF-16LE
// bytes.
function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

const UTF8_BOM = "\uFEFF";

// IsProcessInJob with a NULL job handle tests membership in any job,
// including a nested outer job inherited after the breakaway request.

// The PowerShell helper waits for the parent process before invoking
// `cli finalize-upgrade` from the verified private executable.
//
// Starts with a UTF-8 BOM, then checks all job membership before arming:
// a helper that will die with a job cannot acknowledge the handoff.
function renderWindowsHelperScript(opts: {
  readonly parentPid: number;
  readonly stagedBinaryPath: string;
  readonly runner: WindowsFinalizeRunner;
  readonly expectedPendingSha256: string | null;
  readonly livePath: string;
  readonly markerPath: string;
  readonly logPath: string;
  readonly armedPath: string;
  readonly notArmedPath: string;
  readonly committedPath: string;
  readonly timeoutSeconds: number;
  readonly restartPipe: string;
  readonly incumbent: WindowsRestartIncumbent;
}): string {
  const receiptId = basename(opts.markerPath).slice(
    "post-finalize.".length,
    -".json".length,
  );
  const finalizerArguments = [
    "cli",
    "finalize-upgrade",
    ...(opts.runner.legacyDetached ? ["--legacy-windows-handoff"] : []),
    `--expected-staged-path=${opts.stagedBinaryPath}`,
    ...(opts.expectedPendingSha256 === null
      ? []
      : [`--expected-staged-sha256=${opts.expectedPendingSha256}`]),
    `--windows-worker-receipt-id=${receiptId}`,
  ]
    .map(quoteWorkerArgument)
    .join(" ");
  return `${UTF8_BOM}$ErrorActionPreference = 'Stop'
$NotArmedPath = ${psString(opts.notArmedPath)}
function Publish-ExclusiveFile([string]$Destination, [byte[]]$Bytes, [switch]$IgnoreDestinationCollision) {
  # A longer path can fail on Windows PowerShell 5.1 even when the destination fits.
  $name = ".r-$PID-$([Guid]::NewGuid().ToString('N').Substring(0, 24))"
  $scratch = [IO.Path]::Combine([IO.Path]::GetDirectoryName($Destination), $name)
  $stream = [System.IO.File]::Open($scratch, 'CreateNew', 'Write', 'None')
  try {
    try {
      $stream.Write($Bytes, 0, $Bytes.Length)
    } finally {
      $stream.Dispose()
    }
    try {
      [System.IO.File]::Move($scratch, $Destination)
    } catch {
      # HRESULT_FROM_WIN32(ERROR_FILE_EXISTS or ERROR_ALREADY_EXISTS).
      $result = $_.Exception.GetBaseException().HResult
      if ($IgnoreDestinationCollision -and
          ($result -eq -2147024816 -or $result -eq -2147024713) -and
          [IO.File]::Exists($Destination)) { return }
      throw
    }
  } finally {
    Remove-Item -LiteralPath $scratch -Force -ErrorAction SilentlyContinue
  }
}
$MarkerPath = ${psString(opts.markerPath)}
$StagedBinary = ${psString(opts.stagedBinaryPath)}
$LiveBinary = ${psString(opts.livePath)}
function Write-Marker(
  [hashtable]$Payload,
  [string]$MarkerPath,
  [string]$LiveBinary,
  [string]$StagedBinary
) {
  $Payload["attemptedAt"] = (Get-Date).ToUniversalTime().ToString("o")
  $Payload["livePath"] = $LiveBinary
  $Payload["stagedBinaryPath"] = $StagedBinary
  try {
    $json = $Payload | ConvertTo-Json -Depth 6
    $dir = Split-Path -Parent $MarkerPath
    [System.IO.Directory]::CreateDirectory($dir) | Out-Null
    $encoding = [System.Text.UTF8Encoding]::new($false)
    Publish-ExclusiveFile $MarkerPath ($encoding.GetBytes($json)) -IgnoreDestinationCollision
  } catch {
    $warning = ${psString(WINDOWS_RESTORE_RECEIPT_WRITE_WARNING)}
    try {
      $line = @{
        timestamp = (Get-Date).ToUniversalTime().ToString("o")
        level = 'warn'
        message = $warning
        fields = @{}
        error = $null
      } | ConvertTo-Json -Compress
      [IO.File]::AppendAllText(${psString(opts.logPath)}, $line + [Environment]::NewLine)
    } catch {
      try { [Console]::Error.WriteLine($warning) } catch {}
    }
  }
}


$jobCheckFailed = $false
$inJob = $true
$resultPtr = [IntPtr]::Zero
try {
${WINDOWS_NATIVE_EMIT_SCRIPT}
  $native = New-TraycerNativeType 'TraycerHelperNative' @(
    @{
      Name = 'GetCurrentProcess'
      EntryPoint = 'GetCurrentProcess'
      ReturnType = [IntPtr]
      ParameterTypes = [type[]]@()
    },
    @{
      Name = 'IsProcessInJob'
      EntryPoint = 'IsProcessInJob'
      ReturnType = [int]
      ParameterTypes = [type[]]@([IntPtr], [IntPtr], [IntPtr])
    },
    @{
      Name = 'GetTickCount64'
      EntryPoint = 'GetTickCount64'
      ReturnType = [UInt64]
      ParameterTypes = [type[]]@()
    },
    @{
      Name = 'GetNamedPipeClientProcessId'
      EntryPoint = 'GetNamedPipeClientProcessId'
      ReturnType = [int]
      ParameterTypes = [type[]]@([IntPtr], [IntPtr])
    })
  $resultPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(4)
  [System.Runtime.InteropServices.Marshal]::WriteInt32($resultPtr, 0)
  $current = $native.GetMethod('GetCurrentProcess').Invoke(
    $null, [object[]]@())
  $ok = $native.GetMethod('IsProcessInJob').Invoke(
    $null, [object[]]@($current, [IntPtr]::Zero, $resultPtr))
  if ([int]$ok -eq 0) {
    $jobCheckFailed = $true
  } else {
    $inJob = [System.Runtime.InteropServices.Marshal]::ReadInt32($resultPtr) -ne 0
  }
} catch {
  $jobCheckFailed = $true
} finally {
  if ($resultPtr -ne [IntPtr]::Zero) {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($resultPtr)
  }
}
if ($jobCheckFailed) {
  [System.IO.File]::WriteAllText($NotArmedPath, 'job-check-failed')
  exit 1
}
if ($inJob) {
  [System.IO.File]::WriteAllText($NotArmedPath, 'in-job')
  exit 0
}
$CommittedPath = ${psString(opts.committedPath)}
$stagedHandle = $null
$invokeDir = $null
function Close-VerifiedCopy {
  if ($null -ne $stagedHandle) { $stagedHandle.Dispose() }
  if ($null -ne $invokeDir) {
    Remove-Item -LiteralPath $invokeDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
$RefusalReason = 'runner-unverified'
try {
  $invokeDir = (New-Item -ItemType Directory -ErrorAction Stop -Path (
    Join-Path (Split-Path -Parent $MarkerPath) (".x-$PID-$([Guid]::NewGuid().ToString('N').Substring(0, 24))")
  )).FullName
  $invokeBinary = Join-Path $invokeDir 'traycer.exe'
  [System.IO.File]::Copy(${psString(opts.runner.path)}, $invokeBinary, $false)
  # Hold read sharing only from verification until the finalizer exits.
  $stagedHandle = [System.IO.File]::Open($invokeBinary, 'Open', 'Read', 'Read')
  $digest = (Get-FileHash -InputStream $stagedHandle -Algorithm SHA256 -ErrorAction Stop).Hash
  if ($digest -ine ${psString(opts.runner.sha256)}) { throw 'finalizer digest changed' }
  $RefusalReason = 'arm-publish-failed'
  $control = [IO.Pipes.NamedPipeServerStream]::new(
    ${psString(opts.restartPipe)}, [IO.Pipes.PipeDirection]::InOut, 1,
    [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
  $connect = $control.WaitForConnectionAsync()
  $ArmedPath = ${psString(opts.armedPath)}
  Publish-ExclusiveFile $ArmedPath ([System.Text.Encoding]::ASCII.GetBytes([string]$PID))
} catch {
  Close-VerifiedCopy
  Publish-ExclusiveFile $NotArmedPath ([System.Text.Encoding]::ASCII.GetBytes($RefusalReason))
  exit 1
}
# END ARM GUARD
# traycer-cli pending-upgrade finalize helper (Windows).
$ParentPid = ${opts.parentPid}
${renderWindowsRestartCoordinator(finalizerArguments, opts.incumbent)}
`;
}

// A single allowance from the ownership ACK covers shutdown, the task sweep
// and observing any remaining incumbent.
export const WINDOWS_RESTART_STOP_WAIT_MS =
  WINDOWS_RESTART_SEQUENCE_TIMEOUT_MS +
  SHUTDOWN_FORCE_EXIT_MS +
  HARD_EXIT_DEADLINE_MS;

export const WINDOWS_RESTART_RECOVERY_ADMISSION_MS = 30_000;
// Allow a full readiness sample and the CLI terminator to drain and exit.
export const WINDOWS_RESTART_WORKER_EXIT_MARGIN_MS =
  WINDOWS_RESTART_READINESS_SAMPLE_MAX_MS + DRAIN_WATCHDOG_MS;
export const WINDOWS_RESTART_RECOVERY_MS =
  HELPER_ARM_WAIT_MS +
  WINDOWS_RESTART_RECOVERY_ADMISSION_MS +
  HOST_START_ADOPTION_MAX_AGE_MS +
  WINDOWS_RESTART_WORKER_EXIT_MARGIN_MS +
  2 * WINDOWS_FINALIZE_FILE_IO_MS;

function renderWindowsRestartCoordinator(
  workerArguments: string,
  incumbent: WindowsRestartIncumbent,
): string {
  const carriedIncumbent = Buffer.from(
    JSON.stringify(incumbent),
    "utf8",
  ).toString("base64url");
  return `
function Get-BootMilliseconds {
  [long]$native.GetMethod('GetTickCount64').Invoke($null, [object[]]@())
}
function Read-Remaining([long]$Until) {
  [int][Math]::Max(0, $Until - (Get-BootMilliseconds))
}
function Read-StopFrame([IO.StreamReader]$Reader, [long]$Until) {
  $character = [char[]]::new(1)
  $line = [Text.StringBuilder]::new()
  while ($line.Length -lt 64 -and (Read-Remaining $Until) -gt 0) {
    $read = $Reader.ReadAsync($character, 0, 1)
    if (-not $read.Wait((Read-Remaining $Until)) -or $read.Result -ne 1) { return $null }
    if ($character[0] -eq [char]10 -and (Read-Remaining $Until) -gt 0) { return $line.ToString() }
    $null = $line.Append($character[0])
  }
  return $null
}
function Read-WorkerOutcome([Diagnostics.Process]$Child, [long]$Until, [hashtable]$Outcome) {
  $terminal = $null
  while ((Read-Remaining $Until) -gt 0) {
    $read = $Child.StandardOutput.ReadLineAsync()
    if (-not $read.Wait((Read-Remaining $Until))) { return }
    $line = $read.Result
    if ($null -eq $line) { break }
    try {
      $event = ConvertFrom-Json -InputObject $line
      if ($event.type -ceq 'progress' -and
          $event.stage -cmatch '^windows-finalize-swap-(deferred|swapped|manifest-update-failed|swap-failed|unknown)$') {
        $Outcome.swapStatus = $Matches[1]
        $Outcome.pendingStagedAtBase64 = $event.message
      } elseif ($event.type -ceq 'result' -and $event.status -ceq 'ok') {
        $terminal = $event.data
      }
    } catch {}
  }

  if ($null -eq $terminal -or -not $Child.WaitForExit((Read-Remaining $Until)) -or $Child.ExitCode -ne 0) { return }
  if ($terminal.swapStatus -cmatch '^(deferred|swapped|manifest-update-failed|swap-failed|unknown)$') {
    $Outcome.swapStatus = $terminal.swapStatus
    $Outcome.pendingStagedAtBase64 = $terminal.pendingStagedAtBase64
  }
  $Outcome.serviceObservation = $terminal.serviceObservation
}
function Get-WorkerReceipt([hashtable]$Restart) {
  $observation = $Restart.serviceObservation
  if ($null -eq $observation) { $observation = @{ status = 'not-observed' } }
  $startError = $null
  if ($observation.status -ceq 'not-ready' -or $observation.status -ceq 'not-observed') {
    $startError = ${psString(WINDOWS_RESTORE_UNCONFIRMED)}
  }
  $status = 'start-only'
  $swapError = $null
  $pendingStagedAt = $null
  try {
    if ($null -ne $Restart.pendingStagedAtBase64) {
      $pendingStagedAt = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Restart.pendingStagedAtBase64))
    }
  } catch {}
  if ($Restart.swapStatus -ceq 'swapped' -or $Restart.swapStatus -ceq 'manifest-update-failed') {
    $status = 'swapped'
    if ($null -eq $pendingStagedAt) {
      $status = 'swap-unknown'
      $swapError = 'The CLI upgrade outcome could not be confirmed.'
    } elseif ($Restart.swapStatus -ceq 'manifest-update-failed') { $swapError = 'The CLI upgrade could not finish.' }
  } elseif ($Restart.swapStatus -ceq 'swap-failed') {
    $status = 'swap-failed'
    $swapError = 'The CLI upgrade is still pending.'
  } elseif ($Restart.swapStatus -ceq 'unknown') {
    $status = 'swap-unknown'
    $swapError = 'The CLI upgrade outcome could not be confirmed.'
  }
  return @{
    status = $status
    errorMessage = $swapError
    serviceStartError = $startError
    serviceObservation = $observation
    pendingStagedAt = $pendingStagedAt
  }
}
function Invoke-Worker([string]$Mode, [long]$LaunchUntil, [long]$ExitUntil, [hashtable]$Outcome) {
  # A late CreateProcess completion never gets an admission line.
  $info = [Diagnostics.ProcessStartInfo]::new(
    $invokeBinary, ${psString(`--json ${workerArguments}`)})
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $launcher = [PowerShell]::Create()
  $null = $launcher.AddScript({ param($info) [Diagnostics.Process]::Start($info) }).AddArgument($info)
  $launch = $launcher.BeginInvoke()
  if (-not $launch.AsyncWaitHandle.WaitOne((Read-Remaining $LaunchUntil))) { return $null }
  $child = $launcher.EndInvoke($launch)[0]
  $launcher.Dispose()
  try {
    if ((Read-Remaining $LaunchUntil) -eq 0) { return $null }
    $child.StandardInput.WriteLine($Mode)
    $child.StandardInput.Close()
    Read-WorkerOutcome $child $ExitUntil $Outcome
  } finally {
    if (-not $child.HasExited) { $child.Kill() }
    $child.Dispose()
  }
}

try {
  if (-not $connect.Wait(${HELPER_ARM_WAIT_MS})) { exit 0 }
  $clientPtr = [Runtime.InteropServices.Marshal]::AllocHGlobal(4)
  try {
    $valid = $native.GetMethod('GetNamedPipeClientProcessId').Invoke(
      $null, [object[]]@($control.SafePipeHandle.DangerousGetHandle(), $clientPtr))
    if ($valid -eq 0 -or [Runtime.InteropServices.Marshal]::ReadInt32($clientPtr) -ne $ParentPid) {
      exit 0
    }
  } finally {
    [Runtime.InteropServices.Marshal]::FreeHGlobal($clientPtr)
  }

  $parent = [Diagnostics.Process]::GetProcessById($ParentPid)
  $null = $parent.Handle
  $controlReader = [IO.StreamReader]::new($control)
  $controlWriter = [IO.StreamWriter]::new($control)
  $controlWriter.AutoFlush = $true
  $controlWriter.WriteLine('armed')
  $begin = $controlReader.ReadLineAsync()
  if (-not $begin.Wait(${HELPER_ARM_WAIT_MS}) -or $begin.Result -cne 'stop') { exit 0 }
  $controlWriter.WriteLine('owned')
  $ownedUntil = (Get-BootMilliseconds) + ${WINDOWS_RESTART_STOP_WAIT_MS}
  try {
    $frame = Read-StopFrame $controlReader $ownedUntil
    if ($frame -cmatch '^stopped ([0-9]{1,16}) ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z)$') {
      try { $controlWriter.WriteLine('taking') } catch {}
    } else {
      exit 0
    }
  } finally {
    $control.Dispose()
  }
  # Node's Windows uptime and this clock both read GetTickCount64.
  $stopMs = [Math]::Min((Get-BootMilliseconds), [long]$Matches[1])
  $stopRequestedAt = $Matches[2]
  $swapLaunchUntil = $stopMs + ${HELPER_ARM_WAIT_MS}
  $startAdmitUntil = $ownedUntil + ${WINDOWS_RESTART_RECOVERY_ADMISSION_MS}
  $startUntil = $startAdmitUntil + ${HOST_START_ADOPTION_MAX_AGE_MS}
  $workerExitUntil = $startUntil + ${WINDOWS_RESTART_WORKER_EXIT_MARGIN_MS}
  $deadline = $workerExitUntil + ${WINDOWS_FINALIZE_FILE_IO_MS}
  $swapMode = 'start-only'
  if ($parent.WaitForExit((Read-Remaining $swapLaunchUntil))) {
    try {
      $reader = [PowerShell]::Create()
      $null = $reader.AddScript({
        param($path, $helperPid)
        [IO.File]::ReadAllText($path) -ceq $helperPid
      }).AddArgument($CommittedPath).AddArgument([string]$PID)
      $read = $reader.BeginInvoke()
      if ($read.AsyncWaitHandle.WaitOne((Read-Remaining $swapLaunchUntil))) {
        $committed = $reader.EndInvoke($read)[0]
        $reader.Dispose()
        if ($committed -eq $true) { $swapMode = 'swap' }
      }
    } catch {
      # Optional swap work cannot take ownership of the start.
    }
  }

  $restart = @{
    swapStatus = $(if ($swapMode -ceq 'swap') { 'unknown' } else { 'deferred' })
    serviceObservation = $null
    pendingStagedAtBase64 = $null
  }
  try {
    $admission = "restart $swapMode $startAdmitUntil $ownedUntil ${carriedIncumbent} $stopRequestedAt $ParentPid"
    Invoke-Worker $admission $startAdmitUntil $workerExitUntil $restart
  } catch {}
  $payload = Get-WorkerReceipt $restart
  if ($null -ne $payload.serviceStartError) {
    [Console]::Error.WriteLine($payload.serviceStartError)
  }
  $receiptLive = $LiveBinary
  $receiptStaged = $StagedBinary
  if ($restart.swapStatus -ceq 'swapped') { $receiptStaged = '' }
  if ($null -ne $stagedHandle) { $stagedHandle.Dispose(); $stagedHandle = $null }
  try {
    $receiptUntil = [Math]::Min($deadline, (Get-BootMilliseconds) + ${WINDOWS_FINALIZE_FILE_IO_MS})
    $writer = [PowerShell]::Create()
    $null = $writer.AddScript({
      param($write, $publish, $payload, $path, $live, $staged, $copyDir, $commitPath)
      Set-Item -Path 'Function:\\Publish-ExclusiveFile' -Value ([scriptblock]::Create($publish))
      try {
        if ($null -ne $payload) { & ([scriptblock]::Create($write)) $payload $path $live $staged }
      } finally {
        Remove-Item -LiteralPath $commitPath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $copyDir -Recurse -Force -ErrorAction SilentlyContinue
      }
    }).AddArgument((Get-Item 'Function:\\Write-Marker').ScriptBlock.ToString())
    $null = $writer.AddArgument((Get-Item 'Function:\\Publish-ExclusiveFile').ScriptBlock.ToString())
    $null = $writer.AddArgument($payload).AddArgument($MarkerPath)
    $null = $writer.AddArgument($receiptLive).AddArgument($receiptStaged).AddArgument($invokeDir).AddArgument($CommittedPath)
    $writing = $writer.BeginInvoke()
    if ($writing.AsyncWaitHandle.WaitOne((Read-Remaining $receiptUntil))) {
      $null = $writer.EndInvoke($writing)
      $writer.Dispose()
    } elseif ($null -ne $payload) {
      [Console]::Error.WriteLine(${psString(WINDOWS_RESTORE_RECEIPT_WRITE_WARNING)})
    }
  } catch {
    if ($null -ne $payload) { [Console]::Error.WriteLine(${psString(WINDOWS_RESTORE_RECEIPT_WRITE_WARNING)}) }
  }
} finally {
  $control.Dispose()
  if ($null -ne $stagedHandle) { Close-VerifiedCopy }
}
[Environment]::Exit(0)
`;
}

function quoteWorkerArgument(argument: string): string {
  return `"${argument.replace(
    /(\\*)("|$)/gu,
    (_whole, slashes: string, quote: string) =>
      slashes + slashes + (quote === "" ? "" : '\\"'),
  )}"`;
}

function psString(value: string): string {
  return powershellSingleQuoted(value);
}

// POSIX helper. We don't strictly need a detached helper on POSIX
// (rename succeeds on open files there), but the same shape is
// useful for read-only-install cases and lets test rigs exercise
// the marker reconciler on a POSIX dev machine. Once the parent CLI
// exits, the binary swap + service start hand off to the staged CLI's
// own hidden `cli finalize-upgrade` command - see the module doc
// comment above for why (own PID + start-time identity for the
// cli-lock acquisition).
function renderPosixHelperScript(opts: {
  readonly parentPid: number;
  readonly stagedBinaryPath: string;
  readonly livePath: string;
  readonly markerPath: string;
  readonly armedPath: string;
  readonly abandonedPath: string;
  readonly timeoutSeconds: number;
}): string {
  return `#!/usr/bin/env sh
printf '%s' "$$" > ${shString(opts.armedPath)}
# traycer-cli pending-upgrade finalize helper (POSIX).
set -u
PARENT_PID=${shString(String(opts.parentPid))}
STAGED=${shString(opts.stagedBinaryPath)}
LIVE=${shString(opts.livePath)}
MARKER=${shString(opts.markerPath)}
ABANDONED=${shString(opts.abandonedPath)}
TIMEOUT=${shString(String(opts.timeoutSeconds))}

# JSON construction for the parent-still-alive marker: prefer python3
# (universally available on standard macOS / Linux release runners,
# including hosted GitHub runners) so trusted-comment edge characters
# in STAGED / LIVE never produce a malformed marker. Falls back to a
# strict-escape printf path that rejects \\b\\f\\r and replaces
# \\ " \\n \\t per RFC 8259 §7.
write_marker() {
  status="$1"; errmsg="$2"
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  mkdir -p "$(dirname "$MARKER")"
  scratch="$(mktemp "$(dirname "$MARKER")/.r$(printf '%08x' "$$")XXXXXX")" || return
  if (
    if command -v python3 >/dev/null 2>&1; then
      python3 -c 'import json,sys; sys.stdout.write(json.dumps({"status":sys.argv[1],"attemptedAt":sys.argv[2],"livePath":sys.argv[3],"stagedBinaryPath":sys.argv[4],"errorMessage":(sys.argv[5] or None),"serviceStartError":None}))' \\
        "$status" "$ts" "$LIVE" "$STAGED" "$errmsg"
    else
      safe_status="$(strict_escape "$status")"
      safe_ts="$(strict_escape "$ts")"
      safe_live="$(strict_escape "$LIVE")"
      safe_staged="$(strict_escape "$STAGED")"
      safe_err="$(json_str "$errmsg")"
      printf '{"status":"%s","attemptedAt":"%s","livePath":"%s","stagedBinaryPath":"%s","errorMessage":%s,"serviceStartError":null}\\n' \\
        "$safe_status" "$safe_ts" "$safe_live" "$safe_staged" "$safe_err"
    fi
  ) > "$scratch"; then
    ln "$scratch" "$MARKER"
  fi
  rm -f "$scratch"
}

# Escape backslash, double-quote, newline, tab. Anything else passes
# through. Sufficient for the absolute filesystem paths the helper sees
# in practice.
strict_escape() {
  printf '%s' "$1" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g' -e ':a;N;$!ba;s/\\n/\\\\n/g' -e 's/\\t/\\\\t/g'
}

json_str() {
  if [ -z "$1" ]; then
    printf 'null'
  else
    printf '"%s"' "$(strict_escape "$1")"
  fi
}

deadline=$(( $(date +%s) + TIMEOUT ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  if ! kill -0 "$PARENT_PID" 2>/dev/null; then break; fi
  sleep 1
done
# The CLI stopped waiting for this script to arm; see the Windows script.
if [ -e "$ABANDONED" ]; then exit 0; fi
if kill -0 "$PARENT_PID" 2>/dev/null; then
  write_marker "parent-still-alive" "parent CLI process $PARENT_PID did not exit within $TIMEOUT seconds"
  exit 0
fi

# Hand off the binary swap + service start to the staged CLI's own
# hidden 'cli finalize-upgrade' command. It acquires the cli-lock under
# its own process identity (this invocation's PID + start time), swaps
# the binary, starts the service, and writes its own post-finalize
# marker (or writes nothing and defers to the next 'host restart' if
# the lock acquisition times out) - this script's job ends here.
"$STAGED" cli finalize-upgrade >/dev/null 2>&1
exit 0
`;
}

function shString(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export type PostFinalizeMarkerStatus =
  | "swapped"
  | "swap-failed"
  | "parent-still-alive"
  | "start-only"
  | "swap-unknown";

export type WindowsServiceObservation =
  | {
      readonly status: "endpoint-ready";
      readonly metadataRuntimeVersion: string;
      readonly pidRecordCurrentBeforeAndAfter: true;
    }
  | {
      readonly status:
        | "incumbent-not-proven-gone"
        | "not-observed"
        | "not-ready"
        | "superseded-by-later-stop";
    };

export interface PostFinalizeMarker {
  readonly status: PostFinalizeMarkerStatus;
  readonly attemptedAt: string;
  readonly livePath: string;
  readonly stagedBinaryPath: string;
  readonly errorMessage: string | null;
  readonly serviceStartError: string | null;
  readonly serviceObservation?: WindowsServiceObservation;
  /** Required on worker receipts. Null only when no completed swap is known. */
  readonly pendingStagedAt?: string | null;
}

export async function writePostFinalizeMarkerFile(
  markerPath: string,
  marker: PostFinalizeMarker,
): Promise<void> {
  await publishFinalizeReceipt(markerPath, marker, false);
}

async function publishFinalizeReceipt(
  markerPath: string,
  marker: PostFinalizeMarker,
  replace: boolean,
): Promise<void> {
  const directory = dirname(markerPath);
  await mkdir(directory, { recursive: true });
  // Keep the scratch leaf within the legacy post-finalize.json path budget.
  const owner = process.pid.toString(16).padStart(8, "0");
  const scratch = join(
    directory,
    `.r${owner}${randomBytes(6).toString("base64url")}`,
  );
  const handle = await open(scratch, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(marker));
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (replace) {
      await rename(scratch, markerPath);
    } else {
      try {
        await link(scratch, markerPath);
      } catch (error) {
        if (isErrnoException(error) && error.code === "EEXIST")
          throw new Error(WINDOWS_RESTORE_RECEIPT_WRITE_WARNING);
        throw error;
      }
    }
  } finally {
    await rm(scratch, { force: true }).catch(() => undefined);
  }
}

/** Publish only after a swap has committed, while the CLI lock still
 * binds its pending record. The released CLI reads this name. */
export async function publishLegacySwapRecovery(input: {
  readonly environment: Environment;
  readonly livePath: string;
  readonly pending: CliPendingUpgrade;
  readonly errorMessage: string;
}): Promise<void> {
  const marker: PostFinalizeMarker = {
    status: "swapped",
    attemptedAt: new Date().toISOString(),
    livePath: input.livePath,
    stagedBinaryPath: input.pending.stagedBinaryPath,
    pendingStagedAt: input.pending.stagedAt,
    errorMessage: input.errorMessage,
    serviceStartError: null,
  };
  await publishFinalizeReceipt(
    cliPostFinalizeMarkerPath(input.environment),
    marker,
    true,
  );
}

function isPostFinalizeMarker(value: unknown): value is PostFinalizeMarker {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (
    obj.status !== "swapped" &&
    obj.status !== "swap-failed" &&
    obj.status !== "parent-still-alive" &&
    obj.status !== "start-only" &&
    obj.status !== "swap-unknown"
  ) {
    return false;
  }
  if (typeof obj.attemptedAt !== "string") return false;
  if (typeof obj.livePath !== "string") return false;
  if (typeof obj.stagedBinaryPath !== "string") return false;
  if (obj.errorMessage !== null && typeof obj.errorMessage !== "string") {
    return false;
  }
  if (
    obj.serviceStartError !== null &&
    obj.serviceStartError !== undefined &&
    typeof obj.serviceStartError !== "string"
  ) {
    return false;
  }
  const observation = obj.serviceObservation;
  const pendingStagedAt = obj.pendingStagedAt;
  if (observation === undefined && pendingStagedAt === undefined) return true;
  if (
    pendingStagedAt === null
      ? obj.status === "swapped"
      : typeof pendingStagedAt !== "string" ||
        !Number.isFinite(Date.parse(pendingStagedAt))
  )
    return false;
  if (observation === undefined) return true;
  if (
    observation === null ||
    typeof observation !== "object" ||
    !("status" in observation)
  )
    return false;
  switch (observation.status) {
    case "endpoint-ready":
      return (
        "metadataRuntimeVersion" in observation &&
        typeof observation.metadataRuntimeVersion === "string" &&
        "pidRecordCurrentBeforeAndAfter" in observation &&
        observation.pidRecordCurrentBeforeAndAfter === true
      );
    case "incumbent-not-proven-gone":
    case "not-observed":
    case "not-ready":
    case "superseded-by-later-stop":
      return true;
    default:
      return false;
  }
}

// Narrow a validated payload to the declared `PostFinalizeMarker`, collapsing
// an OMITTED `serviceStartError` to `null`.
//
// The validator above deliberately accepts the field being absent, because
// legacy markers, including prior `parent-still-alive` markers, can omit it. That tolerance quietly made the type a lie: the interface says
// `string | null`, so every reader is entitled to test `=== null` for "no
// error", and an `undefined` slipping through fails that test. Doctor's
// `swapped` card did exactly that and rendered "the helper could not start
// the host service afterwards: undefined" for a perfectly clean legacy
// marker. `reconcilePostFinalizeMarker` had been papering over the same gap
// with `?? null` at each use site; normalising once, here, means no future
// reader has to remember.
function toPostFinalizeMarker(value: PostFinalizeMarker): PostFinalizeMarker {
  return { ...value, serviceStartError: value.serviceStartError ?? null };
}

// What a read-only caller learns from the post-finalize marker.
// `"absent"` and `"invalid"` are kept distinct because they license
// different statements: absent means the helper wrote nothing (it never
// ran, or it is still running), while invalid means it wrote something
// this CLI cannot interpret - a fault worth naming rather than silence.
export type PostFinalizeMarkerRead =
  | { readonly status: "absent" }
  // The file was READ but its contents are not a marker (bad JSON, wrong
  // shape). `reconcilePostFinalizeMarker` unlinks this, so a lifecycle command
  // genuinely clears it.
  | { readonly status: "invalid"; readonly errorMessage: string }
  // The file could not be read AT ALL (EACCES, EIO, an unsearchable parent).
  // Split from `invalid` because the two license different advice: nothing in
  // the CLI can clear this one - reconciliation's own `readFile` fails the
  // same way and returns without unlinking - so telling someone to run a
  // lifecycle command would promise a repair that cannot happen. The auth and
  // identity probes in `doctor/engine.ts` draw exactly this line for the same
  // reason (`HOST_AUTH_DIR_INACCESSIBLE`).
  | { readonly status: "unreadable"; readonly errorMessage: string }
  | { readonly status: "present"; readonly marker: PostFinalizeMarker };

// Read the marker WITHOUT consuming it or touching the manifest.
//
// This exists because `reconcilePostFinalizeMarker` below is a mutation, and
// two very different callers wanted the same information. `host restart` is
// entitled to mutate - it is a lifecycle command, and folding the helper's
// outcome into the manifest between stop and start is part of its job.
// `host doctor` is not: a command whose entire contract is "look at the
// machine and tell me what you see" was deleting the marker file and
// rewriting the CLI install manifest as a side effect of being asked a
// question (audit finding CLI-007). A diagnostic that mutates the state it
// diagnoses cannot be run twice and be trusted, and cannot be run at all by
// someone who only wanted to look.
//
// So doctor reads through here and reports what it finds; reconciliation
// stays in `host restart`, which is also the fix doctor points at.
//
// Never throws.
export async function readPostFinalizeMarker(opts: {
  readonly environment: Environment;
}): Promise<
  | { readonly status: "absent" }
  | (Exclude<PostFinalizeMarkerRead, { status: "absent" }> & {
      readonly path: string;
    })
> {
  const latest = (await readFinalizeReceipts(opts.environment, "inspect")).at(
    -1,
  );
  if (latest === undefined || latest.receipt.status === "absent") {
    return { status: "absent" };
  }
  return { ...latest.receipt, path: latest.path };
}

interface LocatedFinalizeReceipt {
  readonly path: string;
  readonly receipt: PostFinalizeMarkerRead;
  readonly claimDir?: string;
}

const LEGACY_FINALIZE_CLAIM_PREFIX = ".post-finalize-legacy-";
const WINDOWS_RECEIPT_SCRATCH = /^\.r-([1-9]\d*)-[a-f0-9]{24}$/u;
const COMPACT_RECEIPT_SCRATCH =
  /^\.r([a-f0-9]{8})(?:[a-zA-Z0-9]{6}|[a-zA-Z0-9_-]{8})$/u;
const WINDOWS_RUNNER_COPY = /^\.x-([1-9]\d*)-[a-f0-9]{24}$/u;

async function removeRetiredFinalizeScratch(
  directory: string,
  names: readonly string[],
): Promise<void> {
  const verdicts = new Map<number, Promise<ProcessLivenessVerdict>>();
  for (const name of names) {
    const receipt = WINDOWS_RECEIPT_SCRATCH.exec(name);
    const compact = COMPACT_RECEIPT_SCRATCH.exec(name);
    const runner = WINDOWS_RUNNER_COPY.exec(name);
    const owner = receipt?.[1] ?? runner?.[1];
    const pid =
      compact?.[1] === undefined
        ? Number(owner)
        : Number.parseInt(compact[1], 16);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) continue;
    const verdict = verdicts.get(pid) ?? probeProcessLivenessAsync(pid);
    verdicts.set(pid, verdict);
    if ((await verdict) !== "dead") continue;
    const path = join(directory, name);
    if (receipt !== null || compact !== null) {
      await safeUnlink(path);
    } else {
      const stats = await lstat(path).catch(() => null);
      if (stats?.isDirectory() !== true) continue;
      // An inherited worker may still be running after its helper dies.
      // Windows refuses deletion while it has the executable mapped.
      await safeUnlink(join(path, "traycer.exe"));
      await rmdir(path).catch(() => undefined);
    }
  }
}

async function removeRetiredWindowsCommits(
  environment: Environment,
): Promise<void> {
  const temp = tmpdir();
  const prefix = `traycer-cli-finalize-${environment}-`;
  const names = await readdir(temp).catch(() => []);
  for (const name of names) {
    if (
      !name.startsWith(prefix) ||
      !/^\d+-[1-9]\d*-[a-f0-9]{1,6}\.committed$/u.test(
        name.slice(prefix.length),
      )
    )
      continue;
    const path = join(temp, name);
    const stats = await lstat(path).catch(() => null);
    if (stats?.isFile() !== true || stats.size > 10) continue;
    const sentinel = await readArmedSentinel(path);
    if (
      sentinel.armed &&
      (await probeProcessLivenessAsync(sentinel.pid)) === "dead"
    )
      await safeUnlink(path);
  }
}

async function readFinalizeReceipts(
  environment: Environment,
  mode: "inspect" | "reconcile",
): Promise<readonly LocatedFinalizeReceipt[]> {
  const legacyPath = cliPostFinalizeMarkerPath(environment);
  const dir = dirname(legacyPath);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    const receipt = finalizeReceiptReadFailure(error);
    return receipt.status === "absent" ? [] : [{ path: legacyPath, receipt }];
  }
  if (mode === "reconcile") {
    await removeRetiredFinalizeScratch(dir, names);
    if (process.platform === "win32")
      await removeRetiredWindowsCommits(environment);
  }
  const existing = names.flatMap<
    Pick<LocatedFinalizeReceipt, "path" | "claimDir">
  >((name) => {
    if (
      /^post-finalize\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
        name,
      )
    ) {
      return [{ path: join(dir, name) }];
    }
    if (
      name.startsWith(LEGACY_FINALIZE_CLAIM_PREFIX) &&
      /^[a-z0-9]{6}$/iu.test(name.slice(LEGACY_FINALIZE_CLAIM_PREFIX.length))
    ) {
      const claimDir = join(dir, name);
      return [{ path: join(claimDir, basename(legacyPath)), claimDir }];
    }
    return [];
  });
  const receipts = await Promise.all([
    readFinalizeReceipt(legacyPath).then(async (receipt) => {
      if (
        mode === "inspect" ||
        receipt.status === "absent" ||
        (receipt.status === "present" && receipt.marker.status === "swapped")
      ) {
        return { path: legacyPath, receipt };
      }
      const claimed = await readClaimedLegacyFinalizeReceipt(legacyPath);
      if (
        claimed.receipt.status === "present" &&
        claimed.receipt.marker.status === "swapped"
      ) {
        return restoreClaimedLegacyFinalizeReceipt(legacyPath, claimed);
      }
      return claimed;
    }),
    ...existing.map(async (entry) => {
      const receipt = await readFinalizeReceipt(entry.path);
      if (
        mode === "reconcile" &&
        receipt.status === "absent" &&
        entry.claimDir !== undefined
      ) {
        await rmdir(entry.claimDir).catch(() => undefined);
      }
      return { ...entry, receipt };
    }),
  ]);
  return receipts
    .filter(({ receipt }) => receipt.status !== "absent")
    .sort((a, b) => receiptTime(a.receipt) - receiptTime(b.receipt));
}

async function readClaimedLegacyFinalizeReceipt(
  legacyPath: string,
): Promise<LocatedFinalizeReceipt> {
  let claimDir: string | undefined;
  let path: string;
  try {
    await lstat(legacyPath);
    // Reserve a private destination. Once renamed, a new legacy publication
    // can reuse the shared name while reconciliation handles this copy.
    claimDir = await mkdtemp(
      join(dirname(legacyPath), LEGACY_FINALIZE_CLAIM_PREFIX),
    );
    path = join(claimDir, basename(legacyPath));
    await rename(legacyPath, path);
  } catch (error) {
    if (claimDir !== undefined) await rmdir(claimDir).catch(() => undefined);
    return { path: legacyPath, receipt: finalizeReceiptReadFailure(error) };
  }
  return { path, claimDir, receipt: await readFinalizeReceipt(path) };
}

async function restoreClaimedLegacyFinalizeReceipt(
  legacyPath: string,
  claimed: LocatedFinalizeReceipt,
): Promise<LocatedFinalizeReceipt> {
  if (claimed.claimDir === undefined) return claimed;
  try {
    await link(claimed.path, legacyPath);
  } catch {
    // Another publication or a filesystem refusal leaves the claim for the next reader.
    return claimed;
  }
  await safeUnlink(claimed.path);
  await rmdir(claimed.claimDir).catch(() => undefined);
  return { path: legacyPath, receipt: claimed.receipt };
}

function finalizeReceiptReadFailure(error: unknown): PostFinalizeMarkerRead {
  if (isErrnoException(error) && error.code === "ENOENT") {
    return { status: "absent" };
  }
  return {
    status: "unreadable",
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

function receiptTime(receipt: PostFinalizeMarkerRead): number {
  if (receipt.status !== "present") return 0;
  return Date.parse(receipt.marker.attemptedAt) || 0;
}

async function readFinalizeReceipt(
  markerPath: string,
): Promise<PostFinalizeMarkerRead> {
  let raw: string;
  try {
    raw = await readFile(markerPath, "utf8");
  } catch (error) {
    return finalizeReceiptReadFailure(error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      status: "invalid",
      errorMessage: `marker JSON parse failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!isPostFinalizeMarker(parsed)) {
    return {
      status: "invalid",
      errorMessage: "marker payload does not match expected shape",
    };
  }
  return { status: "present", marker: toPostFinalizeMarker(parsed) };
}

// The identity of the operation a marker describes, as far as the marker
// format can express it.
export interface MarkerUpgradeIdentity {
  readonly stagedBinaryPath: string;
  readonly livePath: string;
  readonly stagedAt: string;
}

// Does this marker describe THIS pending upgrade?
//
// Lives here, exported, because two callers need the identical answer and the
// cost of them drifting is concrete rather than theoretical: doctor reporting
// an upgrade as already applied while `host restart` discards the same marker
// as stale was an actual defect in this PR's history, found in review. Two
// copies of the predicate put that one edit away from returning.
//
// A same-version retry can reuse both paths. The worker copies the exact
// staging timestamp from the pending record it reads under the CLI lock.
// Legacy markers only have their completion time, so they keep the older
// ordering check against the pending record. Parse those timestamps as
// instants because the writers use different fractional-second precision.
export function markerDescribesUpgrade(
  marker: PostFinalizeMarker,
  pending: MarkerUpgradeIdentity,
): boolean {
  if (marker.stagedBinaryPath !== pending.stagedBinaryPath) return false;
  if (marker.livePath !== pending.livePath) return false;
  if (marker.pendingStagedAt !== undefined)
    return marker.pendingStagedAt === pending.stagedAt;
  const markerAt = Date.parse(marker.attemptedAt);
  const stagedAt = Date.parse(pending.stagedAt);
  if (!Number.isFinite(markerAt) || !Number.isFinite(stagedAt)) return false;
  return markerAt >= stagedAt;
}

export type ReconcileOutcome =
  | { readonly status: "no-marker" }
  | { readonly status: "marker-invalid"; readonly errorMessage: string }
  | {
      readonly status: "applied-swapped";
      readonly previousVersion: string;
      readonly version: string;
      readonly serviceStartError: string | null;
    }
  | {
      readonly status: "applied-swap-failed";
      readonly errorMessage: string;
      // A failed service start is independent of the failed swap.
      readonly serviceStartError: string | null;
    }
  | { readonly status: "applied-parent-still-alive" }
  // The marker on disk describes a DIFFERENT staged upgrade than the one the
  // manifest is currently pending, so it was not evidence about this
  // operation and nothing was applied from it.
  | {
      readonly status: "stale-marker-discarded";
      readonly markerStagedBinaryPath: string;
      readonly pendingStagedBinaryPath: string;
      readonly markerLivePath: string;
      readonly manifestBinaryPath: string;
      readonly markerAttemptedAt: string;
      readonly pendingStagedAt: string;
    };

// Reconcile published receipts from completed finalization attempts.
// Invalid receipts are discarded. Unreadable receipts and unpublished
// scratch files stay in place.
//
// Called ONLY from the host-restart command, to apply marker effects before
// the next stop/start cycle. The Doctor engine used to call it too, so its
// report would reflect the most recent helper outcome - but that made a
// diagnostic delete the marker and rewrite the manifest as a side effect of
// being asked a question (audit finding CLI-007). Doctor now uses the
// read-only `readPostFinalizeMarker` above and reports what it sees, naming
// `traycer host restart` - i.e. this function - as the thing that applies it.
export async function reconcilePostFinalizeMarker(opts: {
  readonly environment: Environment;
}): Promise<ReconcileOutcome> {
  let outcome: ReconcileOutcome = { status: "no-marker" };
  const legacyPath = cliPostFinalizeMarkerPath(opts.environment);
  const receipts = await readFinalizeReceipts(opts.environment, "reconcile");
  const mostRecentReady = receipts.findLast(
    ({ receipt }) =>
      receipt.status === "present" &&
      receipt.marker.serviceObservation?.status === "endpoint-ready",
  );
  for (const { path, receipt, claimDir } of receipts) {
    if (receipt.status === "absent") continue;
    let handled: ReconcileOutcome;
    if (receipt.status === "present") {
      const superseded =
        mostRecentReady !== undefined &&
        receiptTime(receipt) < receiptTime(mostRecentReady.receipt);
      const marker = superseded
        ? { ...receipt.marker, serviceStartError: null }
        : receipt.marker;
      handled = await reconcileFinalizeReceipt(opts.environment, marker);
      if (marker.serviceStartError === null) {
        if (path === legacyPath) {
          // Until manifest commit succeeds a released reader must still see
          // the recovery receipt. Claim only after applying it. A released
          // helper can publish a different receipt while we hold the lock.
          const claimed = await readClaimedLegacyFinalizeReceipt(path);
          if (claimed.claimDir !== undefined) {
            if (
              claimed.receipt.status === "present" &&
              isDeepStrictEqual(claimed.receipt.marker, receipt.marker)
            ) {
              await safeUnlink(claimed.path);
            } else {
              await restoreClaimedLegacyFinalizeReceipt(path, claimed);
            }
            await rmdir(claimed.claimDir).catch(() => undefined);
          }
        } else {
          await safeUnlink(path);
        }
      }
    } else {
      if (receipt.status === "invalid") await safeUnlink(path);
      handled = {
        status: "marker-invalid",
        errorMessage: receipt.errorMessage,
      };
    }
    if (
      handled.status !== "no-marker" &&
      (outcome.status !== "applied-swapped" ||
        handled.status === "applied-swapped")
    ) {
      outcome = handled;
    }
    if (claimDir !== undefined && receipt.status !== "unreadable") {
      await rmdir(claimDir).catch(() => undefined);
    }
  }
  return outcome;
}

// Keep failures published at or after this operation began, including a
// different helper's later failure. Claim the shared legacy filename before
// removing it so a concurrent publication cannot be mistaken for this copy.
export async function discardSupersededFinalizeStartFailures(
  environment: Environment,
  startBeganAt: number,
): Promise<void> {
  const legacyPath = cliPostFinalizeMarkerPath(environment);
  for (const entry of await readFinalizeReceipts(environment, "inspect")) {
    if (!isOlderStartFailure(entry.receipt, startBeganAt)) continue;
    if (
      entry.path === legacyPath &&
      entry.receipt.status === "present" &&
      entry.receipt.marker.status === "swapped"
    ) {
      const pending = (await readCliManifest(environment))?.pendingUpgrade;
      if (pending !== null && pending !== undefined) continue;
    }
    const claimed =
      entry.path === legacyPath
        ? await readClaimedLegacyFinalizeReceipt(legacyPath)
        : entry;
    if (
      entry.path === legacyPath &&
      claimed.receipt.status === "present" &&
      claimed.receipt.marker.status === "swapped" &&
      !isDeepStrictEqual(claimed.receipt, entry.receipt)
    ) {
      await restoreClaimedLegacyFinalizeReceipt(legacyPath, claimed);
      continue;
    }
    const { receipt, path, claimDir } = claimed;
    if (
      !isOlderStartFailure(receipt, startBeganAt) ||
      receipt.status !== "present"
    )
      continue;
    if (receipt.marker.status === "swapped") {
      // A healthy host resolves the start failure, but the receipt may be
      // the only evidence available to repair a failed manifest commit.
      const marker = { ...receipt.marker, serviceStartError: null };
      await publishFinalizeReceipt(path, marker, true).catch(() => undefined);
      continue;
    }
    await safeUnlink(path);
    if (claimDir !== undefined) await rmdir(claimDir).catch(() => undefined);
  }
}

function isOlderStartFailure(
  receipt: PostFinalizeMarkerRead,
  startBeganAt: number,
): boolean {
  return (
    receipt.status === "present" &&
    receipt.marker.serviceStartError !== null &&
    receiptTime(receipt) < startBeganAt
  );
}

async function reconcileFinalizeReceipt(
  environment: Environment,
  parsed: PostFinalizeMarker,
): Promise<ReconcileOutcome> {
  if (parsed.status === "start-only" || parsed.status === "swap-unknown") {
    return { status: "no-marker" };
  }
  const manifest = await readCliManifest(environment);
  if (manifest === null || manifest.pendingUpgrade === null) {
    // The helper completed but the manifest no longer references a
    // pending upgrade - either another finalize path beat us to it or
    // the manifest was rewritten.
    if (parsed.status === "swapped") {
      // No manifest change to make, but report success so callers can
      // log the outcome.
      return {
        status: "applied-swapped",
        previousVersion: manifest?.version ?? "",
        version: manifest?.version ?? "",
        serviceStartError: parsed.serviceStartError ?? null,
      };
    }
    return parsed.status === "swap-failed"
      ? {
          status: "applied-swap-failed",
          errorMessage: parsed.errorMessage ?? "swap failed (no error message)",
          serviceStartError: parsed.serviceStartError ?? null,
        }
      : { status: "applied-parent-still-alive" };
  }
  const pending = manifest.pendingUpgrade;

  // CORRELATE BEFORE ACTING - this path MUTATES, so getting it wrong is worse
  // here than in doctor's read.
  //
  // A marker names the two paths it operated on and no version, so it is only
  // evidence about the upgrade it was actually written for. Nothing guarantees
  // it was consumed: a helper that swapped 1.5.0 can leave its marker behind,
  // and a later `cli upgrade` then records `pendingUpgrade` 1.6.0 alongside
  // it. The `swapped` branch below would promote 1.6.0 to installed and clear
  // the pending record on the strength of the 1.5.0 marker - stamping the
  // manifest with a version whose staged binary was never swapped onto the
  // live path. The CLI would report itself as 1.6.0 while running 1.5.0
  // bytes, with nothing left on disk to detect it from.
  //
  // Doctor now refuses the same stale marker when reporting (doctor/engine.ts)
  // and routes the user to `traycer host restart` - i.e. straight into this
  // function - so leaving the correlation out on this side would have made the
  // diagnostic a delivery mechanism for the corruption.
  //
  // `stagedBinaryPath` discriminates because `cli upgrade` stamps the target
  // version into the staged filename (`traycer-<version>-<platform>`). A
  // mismatched marker is DISCARDED rather than applied: it describes a
  // completed operation nobody is waiting on, and leaving it would re-pose the
  // same question to every future caller.
  // BOTH paths are compared, not just the staged one. The staged filename
  // carries the version, which defeats the stale-version case - but not the
  // re-anchor one: `cli re-anchor` can repoint `manifest.binaryPath` at a
  // different filename without deleting this marker, and if a SAME-version
  // upgrade then becomes pending, the deterministic staged filename matches
  // the stale marker while its `livePath` still names the old binary.
  // Accepting it there would promote a version whose bytes never reached the
  // re-anchored destination. The marker only describes this operation if it
  // agrees about where the bytes came FROM and where they went TO.
  //
  // Identity is decided by the shared `markerDescribesUpgrade` predicate above
  // rather than inline, so this path and doctor's read path cannot drift - a
  // divergence that already happened once in this PR's history and produced
  // doctor announcing an upgrade as applied while this function correctly
  // discarded the same marker as stale.
  if (
    !markerDescribesUpgrade(parsed, {
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: manifest.binaryPath,
      stagedAt: pending.stagedAt,
    })
  ) {
    return {
      status: "stale-marker-discarded",
      markerStagedBinaryPath: parsed.stagedBinaryPath,
      pendingStagedBinaryPath: pending.stagedBinaryPath,
      markerLivePath: parsed.livePath,
      manifestBinaryPath: manifest.binaryPath,
      markerAttemptedAt: parsed.attemptedAt,
      pendingStagedAt: pending.stagedAt,
    };
  }

  if (parsed.status === "swapped") {
    // A correlated marker proves the swap ran. The live path can have
    // changed since then, so decline a contradictory version declaration.
    const installedVersion =
      process.platform === "win32"
        ? await readAuthenticatedWindowsCliVersion(manifest.binaryPath)
        : await readCliBinaryVersion(manifest.binaryPath);
    if (installedVersion !== null && installedVersion !== pending.version) {
      return {
        status: "marker-invalid",
        errorMessage:
          "The installed CLI does not declare the version recorded for the completed swap.",
      };
    }
    const previousVersion = manifest.version;
    await clearPendingUpgrade(environment, {
      version: pending.version,
      binaryPath: manifest.binaryPath,
      installedAt: new Date().toISOString(),
    });
    return {
      status: "applied-swapped",
      previousVersion,
      version: pending.version,
      serviceStartError: parsed.serviceStartError ?? null,
    };
  }
  if (parsed.status === "swap-failed") {
    // Leave pendingUpgrade in place and report both parts of the attempt.
    return {
      status: "applied-swap-failed",
      errorMessage: parsed.errorMessage ?? "swap failed (no error message)",
      serviceStartError: parsed.serviceStartError ?? null,
    };
  }
  // parent-still-alive - helper gave up waiting. Manifest unchanged.
  return { status: "applied-parent-still-alive" };
}

async function safeUnlink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // best-effort; absent file is fine
  }
}
