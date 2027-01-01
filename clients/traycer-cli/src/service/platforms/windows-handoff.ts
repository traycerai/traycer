import type { WindowsAncestryRefusal } from "../windows-handoff-tags";
import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { clientProcessIncarnationProbe } from "@traycer-clients/shared/host-lock/data-migration-admission";
import { windowsRenameRetryDelayMs } from "@traycer/protocol/config/credentials-fs";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import {
  dataBootstrapDir,
  resolveDataRoot,
} from "@traycer/protocol/config/data-root";
import {
  createWindowsDataRootCommands,
  ensurePrivateBootstrapDir,
  runWindowsPowerShell,
} from "@traycer/protocol/config/data-root-target";
import { config } from "../../config";
import { recordHandedOffMoveRefusal } from "../../data-migration/engine/move-reason";
import {
  labelHostHomeUnder,
  migrationServiceLabels,
} from "../../data-migration/engine/service-participants";
import {
  asWindowsHostStopWorker,
  windowsHostStopInputRequired,
} from "../../host/windows-host-stop-handoff";
import { createCliLogger } from "../../logger";
import {
  CLI_ERROR_CODES,
  CliError,
  PROCESS_FATAL_MESSAGE,
  cliError,
  isErrnoException,
  toCliError,
} from "../../runner/errors";
import { isProcessFatal } from "../../runner/exit";
import {
  windowsCliEntryImage,
  windowsCliEntryImageMatches,
} from "../../store/windows-cli-entry-image";
import { hostHomeDir } from "../../store/paths";
import { OS_HOME_PROBE, serviceManagerRunsThisHome } from "../home-binding";
import { serviceLabelFor, windowsTaskName, type ServiceLabel } from "../label";
import { ProcessTimeoutError, runCommand } from "../process-runner";
import { WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS } from "../spawn-edge-bounds";
import {
  handoffIdSchema,
  handoffRecordSchema,
  hostHandoffFailureReceiptSchema,
  windowsHandoffErrorOutcome,
  type HostHandoffFailure,
  type HostHandoffStatus,
  type WindowsHandoffOutcome,
  type WindowsHandoffRecord,
  type WindowsHandoffRequest,
} from "../windows-handoff-record";
import {
  probeWindowsJobProcess,
  waitForWindowsCallerExit,
} from "../windows-job-process";
import {
  buildWindowsHandoffLauncherBytes,
  buildWindowsHandoffTaskXml,
  buildWindowsTaskActionForLauncher,
  parseWindowsTaskExecAction,
  proveWindowsHandoffWorkerAncestry,
  windowsDataMoveStopTarget,
  windowsFailureClass,
  windowsHandoffTaskInactive,
  windowsHostStopTarget,
  windowsTaskRelocationDeps,
} from "./windows";
import {
  gateWindowsTaskRun,
  gateWindowsTaskVerb,
  isServiceTaskNotOwnedError,
  readWindowsTaskOwnership,
  serviceTaskNotOwnedReasonOf,
  type WindowsHandoffTaskTarget,
} from "./windows-task-gate";

const CLAIM_WAIT_MS = 30_000;
const ABANDONED_HANDOFF_AGE_MS = 60 * 60 * 1_000;
const POLL_MS = 100;
const UNFINISHED_COMMAND = "Traycer could not confirm the command finished.";
const TASK_OPTIONS = {
  env: undefined,
  cwd: undefined,
  timeoutMs: WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS,
  tolerateNonZeroExit: false,
};

function lastFailurePath(profile: string): string {
  const label = serviceLabelFor(config.environment);
  return join(dataBootstrapDir(profile), `handoff-failure-${label.id}.json`);
}

export async function clearWindowsHostHandoffFailure(): Promise<void> {
  if (process.platform !== "win32") return;
  await unlink(lastFailurePath(homedir()));
}

export async function readWindowsHostHandoffFailure(): Promise<HostHandoffStatus | null> {
  if (process.platform !== "win32") return null;
  try {
    const raw = await readFile(lastFailurePath(homedir()), "utf8");
    const parsed = hostHandoffFailureReceiptSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    return {
      kind: "incomplete",
      message: "Traycer could not read the last hand-off result.",
    };
  }
}

function secureWindowsHandoffBootstrap(profile: string) {
  return ensurePrivateBootstrapDir({
    bootstrapDir: dataBootstrapDir(profile),
    platform: "win32",
    commands: createWindowsDataRootCommands(runWindowsPowerShell),
  });
}

export async function refuseWindowsMaintenanceInJob(): Promise<void> {
  if (process.platform !== "win32") return;
  const label = serviceLabelFor(config.environment);
  const host = await windowsHostStopTarget(
    label,
    process.pid,
    runCommand,
    createCliLogger(config.environment),
  );
  if (
    host === null ||
    !host.slotObserved ||
    host.ancestry === "direct" ||
    host.ancestry === "none"
  )
    return;
  if (host.ancestry === "indirect")
    throw refusal("Run maintenance from a terminal outside Traycer.");
  const self = await probeWindowsJobProcess(runCommand, process.pid).catch(
    () => null,
  );
  if (self === null || self.inJob)
    throw refusal("Run maintenance from a terminal outside Traycer.");
}

export type WindowsHostStopHandoff = true;

function handoffFilePrefix(label: ServiceLabel): string {
  return `handoff-${label.id}-`;
}

function handoffPaths(profile: string, label: ServiceLabel, id: string) {
  const prefix = join(
    dataBootstrapDir(profile),
    `${handoffFilePrefix(label)}${id}`,
  );
  return {
    pending: `${prefix}.json`,
    claimed: `${prefix}.claimed.json`,
    refused: `${prefix}.refused`,
    outcome: `${prefix}.result.json`,
    launcher: `${prefix}.vbs`,
    xml: `${prefix}.xml`,
  };
}

function handoffTarget(id: string, launcher: string): WindowsHandoffTaskTarget {
  const expected = buildWindowsTaskActionForLauncher(launcher);
  return {
    handoffId: id,
    recognizesAction: (xml) => {
      const action = parseWindowsTaskExecAction(xml);
      return Promise.resolve(
        action !== null &&
          samePath(action.command, expected.command) &&
          action.argumentsLine === expected.argumentsLine,
      );
    },
  };
}

function samePath(a: string, b: string): boolean {
  return win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
}

function confirmedWindowsServiceHome(): boolean {
  try {
    const accountHome = OS_HOME_PROBE.accountHome();
    if (accountHome.length === 0) return false;
    return serviceManagerRunsThisHome({
      ...OS_HOME_PROBE,
      accountHome: () => accountHome,
    });
  } catch {
    return false;
  }
}

function refusal(reason: string | WindowsAncestryRefusal) {
  const message =
    typeof reason === "string"
      ? reason
      : "Run the command from a terminal outside Traycer.";
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `Traycer could not continue this command outside the terminal. ${message}`,
    details: typeof reason === "string" ? null : reason,
    exitCode: 1,
  });
}

type HandoffTaskAction = "create" | "check" | "start";

function handoffTaskFailureReason(
  action: HandoffTaskAction,
  error: unknown,
): string {
  const failure = windowsFailureClass(error);
  let reason: string;
  if (isServiceTaskNotOwnedError(error)) {
    reason =
      serviceTaskNotOwnedReasonOf(error) === "other-owner"
        ? "The task belongs to another Windows account."
        : "Windows could not confirm that this account owns the task.";
  } else if (error instanceof ProcessTimeoutError || failure === "timed-out") {
    reason = "Windows timed out.";
  } else if (failure === "access-denied") {
    reason = "Windows denied access.";
  } else {
    return `Windows could not ${action} the task for this command.`;
  }
  return `Windows could not ${action} the task for this command. ${reason}`;
}

async function removeTask(
  target: WindowsHandoffTaskTarget,
  launcher: string,
  finished: { readonly claimed: string } | null,
): Promise<boolean> {
  const ownership = windowsTaskRelocationDeps().ownership;
  let finishedXml: string | null = null;
  if (finished !== null) {
    const preflight = await gateWindowsTaskVerb(target, "delete", ownership);
    if (preflight.kind === "not-owned") throw preflight.error;
    if (
      preflight.task.kind === "absent" &&
      (await pendingExists(finished.claimed))
    )
      return false;
    if (preflight.task.kind === "caller") {
      finishedXml = preflight.task.xml;
      if (
        !(await windowsHandoffTaskInactive(
          target.handoffId,
          finishedXml,
          runCommand,
        ))
      )
        return false;
    }
  }
  const gate = await gateWindowsTaskVerb(target, "delete", ownership);
  if (gate.kind === "not-owned") throw gate.error;
  if (
    finished !== null &&
    gate.task.kind === "absent" &&
    (await pendingExists(finished.claimed))
  )
    return false;
  if (gate.task.kind === "caller") {
    if (finished !== null && gate.task.xml !== finishedXml) return false;
    await gate.exec(runCommand, TASK_OPTIONS);
  }
  await rm(launcher, { force: true });
  return true;
}

async function handoffFilesAreOld(
  files: readonly string[],
  cutoff: number,
): Promise<boolean> {
  const ages = await Promise.all(
    files.map(async (path) => {
      try {
        return (await lstat(path)).mtimeMs;
      } catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT") return 0;
        throw error;
      }
    }),
  );
  return ages.some((age) => age > 0) && ages.every((age) => age < cutoff);
}

async function sweepWindowsHandoffs(
  profile: string,
  label: ServiceLabel,
  names: readonly string[],
): Promise<void> {
  const prefix = handoffFilePrefix(label);
  const cutoff = Date.now() - ABANDONED_HANDOFF_AGE_MS;
  const ids = new Set<string>();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const suffix =
      /^(.*?)\.(?:json|claimed\.json|refused|result\.json|vbs|xml)$/u.exec(
        name.slice(prefix.length),
      );
    const id = handoffIdSchema.safeParse(suffix?.[1]);
    if (id.success) ids.add(id.data);
  }
  for (const id of ids) {
    try {
      const paths = handoffPaths(profile, label, id);
      const files = Object.values(paths);
      if (!(await handoffFilesAreOld(files, cutoff))) continue;
      if (await pendingExists(paths.pending)) {
        const target = handoffTarget(id, paths.launcher);
        const gate = await gateWindowsTaskVerb(
          target,
          "delete",
          windowsTaskRelocationDeps().ownership,
        );
        if (gate.kind !== "permitted") continue;
        if (
          gate.task.kind === "caller" &&
          !(await windowsHandoffTaskInactive(id, gate.task.xml, runCommand))
        )
          continue;
        try {
          await unlink(paths.pending);
        } catch {
          // A worker may have claimed it while the expiry was being checked.
          continue;
        }
      }
      if (
        !(await removeTask(
          handoffTarget(id, paths.launcher),
          paths.launcher,
          paths,
        ))
      )
        continue;
      // A worker can publish its result and finish during the Scheduler reads.
      if (await handoffFilesAreOld(files, cutoff))
        await Promise.allSettled(
          files.map((path) => rm(path, { force: true })),
        );
    } catch {
      // A later hand-off can retry a file still in use or a task we cannot verify.
    }
  }
}

async function pendingExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

/** Unlink succeeding is the only authority to report a refusal after launch. */
async function withdrawWindowsHandoff(
  path: string,
  kind: WindowsHandoffRequest["kind"],
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await unlink(path);
      return true;
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return false;
      const delay = windowsRenameRetryDelayMs(error, attempt);
      if (delay === null) {
        const status =
          kind === "move" ? "traycer data status" : "traycer host status";
        throw cliError({
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message: `Traycer could not confirm whether this command will continue. Check \`${status}\` before running it again.`,
          details: null,
          exitCode: 1,
        });
      }
      await sleep(delay);
    }
  }
}

async function claimWindowsHandoff(
  pending: string,
  claimed: string,
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(pending, claimed);
      return true;
    } catch (error) {
      if (
        attempt >= 4 ||
        !isErrnoException(error) ||
        (error.code !== "EBUSY" &&
          error.code !== "EPERM" &&
          error.code !== "EACCES")
      )
        return false;
      await sleep(POLL_MS);
    }
  }
}

async function moveHostHomes(sourceRoot: string): Promise<readonly string[]> {
  const hostRoot = join(sourceRoot, "host");
  return (await migrationServiceLabels(sourceRoot)).map((label) =>
    labelHostHomeUnder(hostRoot, label),
  );
}

export function handoffWindowsHostStop(
  request: Extract<WindowsHandoffRequest, { kind: "host" }>,
  requiresInput: () => Promise<boolean>,
): Promise<WindowsHostStopHandoff | null> {
  return handoffWindowsCommand({ request, requiresInput });
}

export function handoffWindowsDataMove(
  request: Extract<WindowsHandoffRequest, { kind: "move" }>,
  sourceRoot: string,
): Promise<WindowsHostStopHandoff | null> {
  return handoffWindowsCommand({ request, sourceRoot });
}

type WindowsHandoffInvocation =
  | {
      readonly request: Extract<WindowsHandoffRequest, { kind: "host" }>;
      readonly requiresInput: () => Promise<boolean>;
    }
  | {
      readonly request: Extract<WindowsHandoffRequest, { kind: "move" }>;
      readonly sourceRoot: string;
    };

async function handoffWindowsCommand(
  invocation: WindowsHandoffInvocation,
): Promise<WindowsHostStopHandoff | null> {
  if (process.platform !== "win32") return null;
  const { request } = invocation;
  const label = serviceLabelFor(config.environment);
  // The data coordinator cannot write a CLI log in the folder it is moving.
  const diagnostics =
    request.kind === "host" ? createCliLogger(config.environment) : null;
  const dataRoot = "sourceRoot" in invocation ? invocation.sourceRoot : null;
  if (
    dataRoot !== null &&
    !samePath(dataRoot, resolveDataRoot(homedir(), "win32").root)
  )
    throw refusal("Traycer's data folder changed. Run the command again.");
  const host =
    dataRoot === null
      ? await windowsHostStopTarget(label, process.pid, runCommand, diagnostics)
      : await windowsDataMoveStopTarget(
          await moveHostHomes(dataRoot),
          process.pid,
          runCommand,
        );
  if (request.kind === "move" && host?.ancestry === "unknown")
    throw refusal("Run the move from a terminal outside Traycer.");
  if (
    host === null ||
    !host.slotObserved ||
    host.ancestry === "direct" ||
    host.ancestry === "none"
  )
    return null;
  if (host.ancestry !== "indirect") {
    const caller = await probeWindowsJobProcess(runCommand, process.pid).catch(
      () => null,
    );
    if (caller !== null && !caller.inJob) return null;
    throw refusal(
      request.kind === "move" || host.ancestryCause === undefined
        ? "Run the move from a terminal outside Traycer."
        : {
            reason: "windows-host-ancestry",
            command: request.command,
            ancestryCause: host.ancestryCause,
            job: caller === null ? "probe-failed" : "in-job",
          },
    );
  }
  if ("requiresInput" in invocation && (await invocation.requiresInput()))
    throw windowsHostStopInputRequired();
  const identifiedCaller =
    host.callerStartIdentity === null
      ? await probeWindowsJobProcess(runCommand, process.pid).catch(() => null)
      : null;
  const callerStartIdentity =
    host.callerStartIdentity ?? identifiedCaller?.startIdentity ?? null;
  if (callerStartIdentity === null)
    throw refusal(
      "Windows could not identify this command. Run the command again.",
    );
  const profile = homedir();
  if (!confirmedWindowsServiceHome())
    throw refusal(
      "Traycer's host service runs under a different user profile.",
    );
  const id = randomUUID();
  const paths = handoffPaths(profile, label, id);
  const target = handoffTarget(id, paths.launcher);
  const ownership = windowsTaskRelocationDeps().ownership;
  const image = windowsCliEntryImage();
  if (
    image === null ||
    image.sha256 === null ||
    !(await windowsCliEntryImageMatches(image.path))
  )
    throw refusal("Run the command again using the installed Traycer CLI.");
  if (image.path.includes("%") || paths.launcher.includes("%"))
    throw refusal(
      "Traycer's path contains %. Run the command from a terminal outside Traycer.",
    );

  const registered = await readWindowsTaskOwnership(
    windowsTaskName(label),
    ownership,
  );
  if (registered.kind !== "caller")
    throw refusal(
      "Windows could not confirm how Traycer starts on this computer.",
    );
  const secured = await secureWindowsHandoffBootstrap(profile);
  if (secured?.ok !== true)
    throw refusal(
      "Windows could not secure this command. Run the command again.",
    );
  const names = await readdir(dataBootstrapDir(profile)).catch(() => []);
  await sweepWindowsHandoffs(profile, label, names).catch(() => undefined);

  let published = false;
  let claimed = false;
  let launcherWritten = false;
  let startFailure: string | null = null;
  let taskAction: HandoffTaskAction = "check";
  try {
    const create = await gateWindowsTaskVerb(target, "create", ownership);
    if (create.kind !== "permitted") throw create.error;
    if (create.task.kind !== "absent")
      throw new Error("The Windows task for this command already exists.");
    taskAction = "create";
    await writeFileAtomic(
      paths.launcher,
      buildWindowsHandoffLauncherBytes(image.path, profile, label.devSlot, id),
    );
    launcherWritten = true;
    const xml = buildWindowsHandoffTaskXml(paths.launcher, registered.xml);
    await create.exec(
      runCommand,
      async (task) => {
        if (task.kind !== "absent")
          throw new Error("The hand-off task already exists");
        await writeFileAtomic(
          paths.xml,
          Buffer.from(`\uFEFF${xml}`, "utf16le"),
        );
        return paths.xml;
      },
      TASK_OPTIONS,
    );
    await writeFileAtomic(
      paths.pending,
      JSON.stringify({
        request,
        profile,
        dataRoot: dataRoot ?? resolveDataRoot(profile, "win32").root,
        slot: label.devSlot,
        imageSha256: image.sha256,
        callerPid: process.pid,
        callerStartIdentity,
      }),
    );
    published = true;
    taskAction = "check";
    const run = await gateWindowsTaskRun(target, ownership);
    if (run.kind !== "permitted") throw run.error;
    if (run.task.kind !== "caller")
      throw new Error("Windows could not confirm the task for this command.");
    taskAction = "start";
    await run.exec(runCommand, TASK_OPTIONS);
    taskAction = "check";
    const deadline = performance.now() + CLAIM_WAIT_MS;
    while (
      (await pendingExists(paths.pending)) &&
      !(await pendingExists(paths.refused))
    ) {
      if (performance.now() >= deadline) break;
      await sleep(POLL_MS);
    }
  } catch (error) {
    // Even a failed start reply can mean the scheduler launched the worker.
    startFailure = handoffTaskFailureReason(taskAction, error);
    // The data coordinator cannot write a CLI log in the folder it is moving.
    if (request.kind === "host")
      createCliLogger(config.environment).debug(
        "Windows hand-off task failed",
        {
          action: taskAction,
          error: error instanceof Error ? error.message : String(error),
        },
      );
  } finally {
    try {
      if (published)
        claimed = !(await withdrawWindowsHandoff(paths.pending, request.kind));
    } finally {
      await rm(paths.xml, { force: true }).catch(() => undefined);
      if (!claimed && launcherWritten) {
        await removeTask(target, paths.launcher, null).catch(() => undefined);
        if (!published)
          await rm(paths.launcher, { force: true }).catch(() => undefined);
      }
    }
  }
  if (!claimed) {
    const reason = await readFile(paths.refused, "utf8").catch(() => null);
    await rm(paths.refused, { force: true }).catch(() => undefined);
    throw refusal(
      reason ?? startFailure ?? "Nothing was stopped. Run the command again.",
    );
  }
  return true;
}

export function selectWindowsHostStopWorker(
  argv: readonly string[],
): string | null {
  if (
    process.platform !== "win32" ||
    argv.length !== 4 ||
    argv[2] !== "--windows-host-stop-worker"
  )
    return null;
  const id = handoffIdSchema.safeParse(argv[3]);
  return id.success ? id.data : null;
}

class WindowsWorkerProofRefusal extends Error {}

export async function runWindowsHostStopWorker(
  id: string,
  execute: (request: WindowsHandoffRequest) => Promise<WindowsHandoffOutcome>,
): Promise<number> {
  const profile = homedir();
  const label = serviceLabelFor(config.environment);
  const paths = handoffPaths(profile, label, id);
  const raw = await readFile(paths.pending, "utf8").catch(() => null);
  if (raw === null) return 1;
  let record: WindowsHandoffRecord;
  let requestKind: WindowsHandoffRequest["kind"] | null = null;
  try {
    record = handoffRecordSchema.parse(JSON.parse(raw));
    requestKind = record.request.kind;
    let independent: boolean;
    if (record.request.kind === "move") {
      assertWorkerHome(record.profile, record.slot);
      assertWorkerDataRoot(profile, record.dataRoot);
      const move = await windowsDataMoveStopTarget(
        await moveHostHomes(record.dataRoot),
        process.pid,
        runCommand,
      );
      independent = move.ancestry === "none";
    } else {
      independent = await proveWindowsHandoffWorkerAncestry(
        hostHomeDir(label.environment),
        process.pid,
        runCommand,
      );
    }
    if (!independent)
      throw new WindowsWorkerProofRefusal(
        "Traycer could not confirm the hidden worker runs outside this terminal. Nothing was changed.",
      );
    if (record.request.kind === "host")
      assertWorkerHome(record.profile, record.slot);
    assertWorkerDataRoot(profile, record.dataRoot);
    if (windowsCliEntryImage()?.sha256 !== record.imageSha256)
      throw new WindowsWorkerProofRefusal(
        "Traycer changed while the command was starting. Nothing was changed.",
      );
  } catch (error) {
    if (requestKind === "host")
      createCliLogger(config.environment).debug(
        "Windows hand-off verification failed",
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
    const message =
      error instanceof WindowsWorkerProofRefusal
        ? error.message
        : "Traycer could not verify the command before starting it. Nothing was changed.";
    await writeFileAtomic(paths.refused, message).catch(() => undefined);
    return 1;
  }
  if (!(await claimWindowsHandoff(paths.pending, paths.claimed))) return 1;
  if (record.request.kind === "host")
    await writeFileAtomic(
      lastFailurePath(profile),
      JSON.stringify({
        command: record.request.command,
        kind: "accepted",
        message: UNFINISHED_COMMAND,
      }),
    ).catch(() => undefined);

  let commandOutcome: WindowsHandoffOutcome;
  let startFailure: string | null = null;
  try {
    if ((await readFile(paths.claimed, "utf8")) !== raw)
      throw new Error(
        "Traycer's hand-off record changed before the command could start.",
      );
    await waitForWindowsCallerExit(
      runCommand,
      record.callerPid,
      record.callerStartIdentity,
    );
    assertWorkerDataRoot(profile, record.dataRoot);
    commandOutcome = await asWindowsHostStopWorker(() =>
      execute(record.request),
    );
  } catch (error) {
    const failure = toCliError(error);
    commandOutcome =
      record.request.kind === "move"
        ? { exitCode: failure.exitCode }
        : windowsHandoffErrorOutcome(failure);
    startFailure =
      error instanceof WindowsWorkerProofRefusal || error instanceof CliError
        ? error.message
        : "Traycer could not start the command. Run it again.";
  }
  const fatal = isProcessFatal();
  const exitCode = fatal ? 1 : commandOutcome.exitCode;
  try {
    if (record.request.kind === "move") {
      if (startFailure !== null)
        await recordHandedOffMoveRefusal(
          dataBootstrapDir(profile),
          clientProcessIncarnationProbe,
          record.request,
          startFailure,
        );
    } else if ("errorMessage" in commandOutcome) {
      const noRelaunch = exitCode === 0 && commandOutcome.noRelaunch;
      let defaultMessage = UNFINISHED_COMMAND;
      if (exitCode === 0) defaultMessage = "Traycer completed the command.";
      if (noRelaunch) defaultMessage = "Traycer did not restart.";
      const receipt: HostHandoffFailure = {
        command: record.request.command,
        ...(exitCode === 0
          ? { kind: noRelaunch ? "no-relaunch" : "finished" }
          : {}),
        message:
          startFailure ??
          (fatal
            ? PROCESS_FATAL_MESSAGE
            : (commandOutcome.errorMessage ??
              commandOutcome.text ??
              defaultMessage)),
      };
      await writeFileAtomic(lastFailurePath(profile), JSON.stringify(receipt));
    }
  } catch {
    // An unwritable status leaves completion unconfirmed.
  } finally {
    await removeTask(
      handoffTarget(id, paths.launcher),
      paths.launcher,
      null,
    ).catch(() => undefined);
    await rm(paths.claimed, { force: true }).catch(() => undefined);
  }
  return exitCode;
}

function assertWorkerHome(profile: string, slot: string | null): void {
  const home = homedir();
  if (!samePath(home, profile) || !confirmedWindowsServiceHome())
    throw new WindowsWorkerProofRefusal(
      "Windows started the command under a different user profile. Nothing was changed.",
    );
  if (serviceLabelFor(config.environment).devSlot !== slot)
    throw new WindowsWorkerProofRefusal(
      "Traycer could not confirm which host the command should use. Nothing was changed.",
    );
}

function assertWorkerDataRoot(home: string, root: string): void {
  if (!samePath(resolveDataRoot(home, "win32").root, root))
    throw new WindowsWorkerProofRefusal(
      "Traycer's data folder changed. Run the command again.",
    );
}
