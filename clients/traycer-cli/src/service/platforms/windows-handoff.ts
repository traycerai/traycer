import { randomUUID } from "node:crypto";
import { renameSync, type BigIntStats } from "node:fs";
import {
  lstat,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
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
import { WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS } from "@traycer/protocol/host/lifecycle-constants";
import { config } from "../../config";
import { recordHandedOffMoveRefusal } from "../../data-migration/engine/move-reason";
import {
  labelHostHomeUnder,
  migrationServiceLabels,
} from "../../data-migration/engine/service-participants";
import {
  asWindowsHostStopWorker,
  updateFailureNeedsHandoffStatus,
  windowsHostStopHandoffMode,
  windowsHostStopInputRequired,
  withWindowsWaitingCaller,
  type WindowsHandoffMode,
} from "../../host/windows-host-stop-handoff";
import { createCliLogger } from "../../logger";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
  processFatalCommandError,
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
import {
  ProcessRunError,
  ProcessSpawnError,
  ProcessTimeoutError,
  runCommand,
} from "../process-runner";
import { WINDOWS_SCHTASKS_CREATE_TIMEOUT_MS } from "../spawn-edge-bounds";
import {
  handoffIdSchema,
  handoffOutcomeReceiptSchema,
  handoffRecordSchema,
  hostHandoffFailureReceiptSchema,
  windowsHandoffErrorOutcome,
  type HostHandoffFailure,
  type HostHandoffReceipt,
  type HostHandoffStatus,
  type WindowsHandoffOutcome,
  type WindowsHandoffRecord,
  type WindowsHandoffRequest,
} from "../windows-handoff-record";
import {
  probeWindowsJobProcess,
  waitForWindowsCallerExit,
  windowsJobRefusesBreakaway,
} from "../windows-job-process";
import {
  buildWindowsHandoffLauncherBytes,
  buildWindowsHandoffTaskXml,
  buildWindowsTaskActionForLauncher,
  parseWindowsTaskExecAction,
  proveWindowsHandoffWorkerAncestry,
  windowsDataMoveStopTarget,
  windowsFailureClass,
  windowsHandoffTaskObservation,
  windowsHandoffTaskState,
  windowsHostStopTarget,
  windowsTaskRelocationDeps,
  type WindowsHandoffTaskState,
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
// How long a waiting caller goes without Task Scheduler confirming the worker.
const UNCONFIRMED_WORKER_WAIT_MS = 30_000;
const ABANDONED_HANDOFF_AGE_MS = 60 * 60 * 1_000;
const TASK_STATE_POLL_MS = 1_000;
const POLL_MS = 100;
const STATUS_HANDOFF_PROBE_LIMIT = 4;
const UNFINISHED_COMMAND = "Traycer could not confirm the command finished.";
const INCOMPLETE_HANDOFF_SCAN = "Traycer could not check all recent hand-offs.";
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

export async function readWindowsHostHandoffFailure(): Promise<HostHandoffStatus | null> {
  if (process.platform !== "win32") return null;
  const profile = homedir();
  const label = serviceLabelFor(config.environment);
  const receipt = await readHandoffStatusReceipt(
    lastFailurePath(profile),
  ).catch(() => undefined);
  if (receipt === undefined)
    return {
      kind: "incomplete",
      message: "Traycer could not read the last hand-off result.",
    };
  const superseded = new Set(receipt?.supersededDeadWorkerIds);
  const names = await readdir(dataBootstrapDir(profile)).catch(
    (error: unknown) =>
      isErrnoException(error) && error.code === "ENOENT" ? [] : null,
  );
  const ids = claimedHandoffIds(label, names ?? []).filter(
    (id) => !superseded.has(id),
  );
  let interrupted: HostHandoffFailure | null = null;
  const deadline = performance.now() + WINDOWS_SCHTASKS_QUERY_TIMEOUT_MS;
  let probes = 0;
  let scanStoppedEarly = false;
  const orderUnconfirmed: HostHandoffStatus = {
    kind: "interrupted-order-unknown",
    message: "Traycer could not determine which command was interrupted last.",
  };
  for await (const { request } of deadHandoffs(profile, label, ids, "host", {
    deadline,
    allowProbe: () => {
      scanStoppedEarly =
        probes >= STATUS_HANDOFF_PROBE_LIMIT || performance.now() >= deadline;
      probes += 1;
      return !scanStoppedEarly;
    },
  })) {
    if (request.kind !== "host") continue;
    // Scheduler confirms the exact task ran and is now idle. Its last-run
    // time records the start, so it cannot order overlapping interruptions.
    if (interrupted !== null) return orderUnconfirmed;
    interrupted = { command: request.command, message: UNFINISHED_COMMAND };
  }
  const incomplete =
    names === null || scanStoppedEarly || performance.now() >= deadline;
  if (interrupted !== null) return incomplete ? orderUnconfirmed : interrupted;
  if (receipt === null || receipt.kind === "cleared")
    return incomplete
      ? { kind: "incomplete", message: INCOMPLETE_HANDOFF_SCAN }
      : null;
  const { command, kind, message } = receipt;
  return {
    command,
    message,
    ...(kind === undefined ? {} : { kind }),
    ...(incomplete ? { incompleteReason: INCOMPLETE_HANDOFF_SCAN } : {}),
  };
}

async function readHandoffStatusReceipt(
  path: string,
): Promise<HostHandoffReceipt | null> {
  for (let retry = 0; ; retry += 1) {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return null;
      // A sharing violation can keep the prior receipt briefly unreadable.
      // Preserve its supersession evidence if the bounded retry cannot read it.
      const delay = windowsRenameRetryDelayMs(error, retry);
      if (delay === null) throw error;
      await sleep(delay);
      continue;
    }
    try {
      const parsed = hostHandoffFailureReceiptSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}

export async function clearWindowsHostHandoffFailure(): Promise<void> {
  if (process.platform !== "win32") return;
  await finishSuccessfulHandoff(
    homedir(),
    serviceLabelFor(config.environment),
    null,
    null,
  );
}

async function finishSuccessfulHandoff(
  profile: string,
  label: ServiceLabel,
  currentId: string | null,
  receipt: HostHandoffFailure | null,
): Promise<void> {
  const last = lastFailurePath(profile);
  const previous = await handoffReceiptIdentity(last);
  const predecessors = await collectDeadPredecessors(
    profile,
    label,
    currentId,
    null,
  );
  const superseded = await supersededDeadWorkers(
    profile,
    label,
    last,
    predecessors,
  ).catch(() => null);
  // Keep a different receipt published while discovery was reading Scheduler.
  // Retirement below only touches the captured workers and their sidecars.
  const current = await handoffReceiptIdentity(last);
  if (
    superseded !== null &&
    previous !== undefined &&
    current !== undefined &&
    previous?.dev === current?.dev &&
    previous?.ino === current?.ino
  ) {
    if (receipt !== null || superseded.length > 0)
      await writeHandoffStatus(last, receipt, superseded).catch(
        () => undefined,
      );
    else if (previous !== null)
      await rm(last, { force: true }).catch(() => undefined);
  }
  for (const dead of predecessors)
    await retireDeadHandoff(profile, label, dead);
}

async function handoffReceiptIdentity(
  path: string,
): Promise<Pick<BigIntStats, "dev" | "ino"> | null | undefined> {
  try {
    const stats = await lstat(path, { bigint: true });
    return stats.ino === 0n ? undefined : stats;
  } catch (error) {
    return isErrnoException(error) && error.code === "ENOENT"
      ? null
      : undefined;
  }
}

export async function sweepWindowsHandoffsAfterRecovery(
  profile: string,
): Promise<void> {
  if (process.platform !== "win32") return;
  try {
    const secured = await secureWindowsHandoffBootstrap(profile);
    if (secured.ok) {
      const names = await readdir(dataBootstrapDir(profile));
      await sweepWindowsHandoffs(
        profile,
        serviceLabelFor(config.environment),
        names,
      );
    }
  } catch {
    // Recovery's result is independent of retiring old hand-off files.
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
  const self = await probeWindowsJobProcess(runCommand, process.pid).catch(
    () => null,
  );
  if (
    self?.inJob === true &&
    (await windowsJobRefusesBreakaway(runCommand).catch(() => false))
  )
    throw refusal("Run maintenance from a terminal outside Traycer.");
}

export type WindowsHostStopHandoff = {
  readonly wait: (() => Promise<WindowsHandoffOutcome>) | null;
};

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

function refusal(reason: string) {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `Traycer could not continue this command outside the terminal. ${reason}`,
    details: null,
    exitCode: 1,
  });
}

type HandoffTaskAction = "create" | "check" | "start";

function handoffTaskFailureReason(
  action: HandoffTaskAction,
  error: unknown,
): string {
  const failure = windowsFailureClass(error);
  const output =
    error instanceof ProcessRunError ? `${error.stderr}\n${error.stdout}` : "";
  let reason: string;
  if (isServiceTaskNotOwnedError(error)) {
    reason =
      serviceTaskNotOwnedReasonOf(error) === "other-owner"
        ? "The task belongs to another Windows account."
        : "Windows could not confirm that this account owns the task.";
  } else if (
    error instanceof ProcessTimeoutError ||
    failure === "timed-out" ||
    (error instanceof CliError && error.details?.reason === "budget")
  ) {
    reason = "Windows timed out.";
  } else if (
    failure === "access-denied" ||
    /access (?:is )?denied\b/iu.test(output) ||
    (error instanceof ProcessSpawnError &&
      /could not be spawned \((?:EACCES|EPERM)\)/u.test(error.message))
  ) {
    reason = "Windows denied access.";
  } else if (
    error instanceof ProcessSpawnError ||
    /0x(?:80041315|800706ba|80070422)\b|task scheduler[^\r\n]*\b(?:not running|unavailable)\b|rpc server is unavailable\b/iu.test(
      output,
    )
  ) {
    reason = "Task Scheduler was unavailable.";
  } else {
    return `Windows could not ${action} the task for this command.`;
  }
  return `Windows could not ${action} the task for this command. ${reason}`;
}

async function removeTask(
  target: WindowsHandoffTaskTarget,
  launcher: string,
  finished:
    | { readonly expectedXml: string }
    | { readonly claimed: string; readonly outcome: string }
    | null,
): Promise<boolean> {
  const ownership = windowsTaskRelocationDeps().ownership;
  let finishedXml: string | null = null;
  if (finished !== null) {
    const preflight = await gateWindowsTaskVerb(target, "delete", ownership);
    if (preflight.kind === "not-owned") throw preflight.error;
    if (preflight.task.kind === "caller") {
      finishedXml = preflight.task.xml;
      if ("expectedXml" in finished && finishedXml !== finished.expectedXml)
        return false;
      // An old orphan can still be removed when its task is absent.
      if (
        "claimed" in finished &&
        (await pendingExists(finished.claimed)) &&
        !(await pendingExists(finished.outcome))
      )
        return false;
      if (
        (await windowsHandoffTaskState(
          target.handoffId,
          finishedXml,
          runCommand,
          "expectedXml" in finished,
        )) !== "finished"
      )
        return false;
    }
  }
  const gate = await gateWindowsTaskVerb(target, "delete", ownership);
  if (gate.kind === "not-owned") throw gate.error;
  if (gate.task.kind === "caller") {
    if (finished !== null && gate.task.xml !== finishedXml) return false;
    // Only the dead-worker sweep can retire a registered, resultless claim.
    if (
      finished !== null &&
      "claimed" in finished &&
      (await pendingExists(finished.claimed)) &&
      !(await pendingExists(finished.outcome))
    )
      return false;
    await gate.exec(runCommand, TASK_OPTIONS);
  }
  await rm(launcher, { force: true });
  return true;
}

function claimedHandoffIds(
  label: ServiceLabel,
  names: readonly string[],
): string[] {
  const prefix = handoffFilePrefix(label);
  const suffix = ".claimed.json";
  const ids: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue;
    const id = handoffIdSchema.safeParse(
      name.slice(prefix.length, -suffix.length),
    );
    if (id.success) ids.push(id.data);
  }
  return ids;
}

async function sameResultlessClaim(
  paths: { readonly outcome: string; readonly claimed: string },
  raw: string,
): Promise<boolean> {
  // A waiter may remove its result once the worker has removed the claim.
  return (
    !(await pendingExists(paths.outcome)) &&
    (await readFile(paths.claimed, "utf8")) === raw
  );
}

type DeadHandoff = {
  readonly id: string;
  readonly request: WindowsHandoffRequest;
  readonly xml: string;
  readonly raw: string;
};

async function* deadHandoffs(
  profile: string,
  label: ServiceLabel,
  ids: readonly string[],
  kind: WindowsHandoffRequest["kind"] | null,
  observation: {
    readonly deadline: number;
    readonly allowProbe: () => boolean;
  } | null,
): AsyncGenerator<DeadHandoff> {
  const observed =
    observation === null
      ? null
      : windowsHandoffTaskObservation(observation.deadline);
  const ownership =
    observed?.ownership ?? windowsTaskRelocationDeps().ownership;
  for (const id of ids) {
    const paths = handoffPaths(profile, label, id);
    try {
      if (
        (await pendingExists(paths.pending)) ||
        (await pendingExists(paths.outcome))
      )
        continue;
      const raw = await readFile(paths.claimed, "utf8");
      const parsed = handoffRecordSchema.safeParse(JSON.parse(raw));
      if (
        !parsed.success ||
        (kind !== null && parsed.data.request.kind !== kind)
      )
        continue;
      if (observation !== null && !observation.allowProbe()) return;
      const target = handoffTarget(id, paths.launcher);
      const gate = await gateWindowsTaskVerb(target, "delete", ownership);
      if (gate.kind !== "permitted" || gate.task.kind !== "caller") continue;
      const state =
        observed === null
          ? await windowsHandoffTaskState(id, gate.task.xml, runCommand, true)
          : await observed.state(id, gate.task.xml);
      if (observation !== null && performance.now() >= observation.deadline)
        return;
      if (state === "finished" && (await sameResultlessClaim(paths, raw)))
        yield { id, request: parsed.data.request, xml: gate.task.xml, raw };
    } catch {
      // An unreadable record or task cannot prove a worker ended.
    }
  }
}

async function collectDeadPredecessors(
  profile: string,
  label: ServiceLabel,
  currentId: string | null,
  kind: WindowsHandoffRequest["kind"] | null,
): Promise<DeadHandoff[]> {
  const names = await readdir(dataBootstrapDir(profile)).catch(() => []);
  const ids = claimedHandoffIds(label, names).filter((id) => id !== currentId);
  if (ids.length === 0) return [];
  const secured = await secureWindowsHandoffBootstrap(profile).catch(
    () => null,
  );
  if (secured?.ok !== true) return [];
  const predecessors: DeadHandoff[] = [];
  for await (const dead of deadHandoffs(profile, label, ids, kind, null))
    predecessors.push(dead);
  return predecessors;
}

async function supersededDeadWorkers(
  profile: string,
  label: ServiceLabel,
  path: string,
  predecessors: readonly DeadHandoff[],
): Promise<string[]> {
  const prior = await readHandoffStatusReceipt(path);
  const known = new Set(
    predecessors
      .filter(({ request }) => request.kind === "host")
      .map(({ id }) => id),
  );
  for (const id of prior?.supersededDeadWorkerIds ?? []) {
    if (known.has(id)) continue;
    // A read failure does not establish that the previously superseded claim
    // disappeared. Its task need not be verifiable again to carry it forward.
    if (
      await pendingExists(handoffPaths(profile, label, id).claimed).catch(
        () => true,
      )
    )
      known.add(id);
  }
  return [...known];
}

function writeHandoffStatus(
  path: string,
  receipt: HostHandoffFailure | null,
  supersededDeadWorkerIds: readonly string[],
): Promise<void> {
  return writeFileAtomic(
    path,
    JSON.stringify({
      ...(receipt ?? { kind: "cleared" }),
      ...(supersededDeadWorkerIds.length === 0
        ? {}
        : { supersededDeadWorkerIds }),
    }),
  );
}

async function retireDeadHandoff(
  profile: string,
  label: ServiceLabel,
  dead: DeadHandoff,
): Promise<void> {
  const paths = handoffPaths(profile, label, dead.id);
  try {
    if (
      (await sameResultlessClaim(paths, dead.raw)) &&
      (await removeTask(
        handoffTarget(dead.id, paths.launcher),
        paths.launcher,
        {
          expectedXml: dead.xml,
        },
      ))
    )
      await Promise.allSettled(
        Object.values(paths).map((path) => rm(path, { force: true })),
      );
  } catch {
    // A later sweep can retry task and file cleanup.
  }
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
  const dead = new Set<string>();
  for await (const handoff of deadHandoffs(
    profile,
    label,
    claimedHandoffIds(label, names),
    "move",
    null,
  )) {
    dead.add(handoff.id);
    // Host claims stay available for status until a definitive command.
    await retireDeadHandoff(profile, label, handoff);
  }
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
    if (id.success && !dead.has(id.data)) ids.add(id.data);
  }
  for (const id of ids) {
    try {
      const paths = handoffPaths(profile, label, id);
      const files = Object.values(paths);
      if (!(await handoffFilesAreOld(files, cutoff))) continue;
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
export async function withdrawWindowsHandoff(
  path: string,
  kind: WindowsHandoffRequest["kind"],
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await unlink(path);
      return true;
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return false;
      if (attempt >= 4 || !isTransientSharingError(error)) {
        const status =
          kind === "move" ? "traycer data status" : "traycer host status";
        throw cliError({
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message: `Traycer could not confirm whether this command will continue. Check \`${status}\` before running it again.`,
          details: null,
          exitCode: 1,
        });
      }
      await sleep(POLL_MS);
    }
  }
}

function isTransientSharingError(error: unknown): boolean {
  return (
    isErrnoException(error) &&
    (error.code === "EBUSY" ||
      error.code === "EPERM" ||
      error.code === "EACCES")
  );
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
      if (attempt >= 4 || !isTransientSharingError(error)) return false;
      await sleep(POLL_MS);
    }
  }
}

async function waitForOutcome(
  path: string,
  claimed: string,
  taskState: () => Promise<WindowsHandoffTaskState>,
): Promise<WindowsHandoffOutcome> {
  let nextTaskRead = performance.now() + TASK_STATE_POLL_MS;
  // Only a read showing the worker's task queued or running extends the wait.
  let confirmedAt = performance.now();
  for (;;) {
    const raw = await readFile(path, "utf8").catch(() => null);
    if (raw !== null) {
      const { exitCode, error, data, text } = handoffOutcomeReceiptSchema.parse(
        JSON.parse(raw),
      );
      // A claim left behind by interrupted cleanup still needs this result.
      if (!(await pendingExists(claimed).catch(() => true)))
        await rm(path, { force: true }).catch(() => undefined);
      return { exitCode, error, data, text };
    }
    let ended = !(await pendingExists(claimed));
    if (!ended && performance.now() >= nextTaskRead) {
      const state = await taskState();
      nextTaskRead = performance.now() + TASK_STATE_POLL_MS;
      if (state === "active") confirmedAt = performance.now();
      ended =
        state === "finished" ||
        performance.now() - confirmedAt >= UNCONFIRMED_WORKER_WAIT_MS;
    }
    if (ended) {
      const result = await readFile(path, "utf8").catch(() => null);
      if (result === null)
        throw refusal("Check Traycer's status before trying again.");
      continue;
    }
    await sleep(POLL_MS);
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
  // null: the job was not asked about; "probe-failed": asked, no answer.
  let inRestrictedJob: boolean | "probe-failed" | null = null;
  const decided = (mode: WindowsHandoffMode | null): void => {
    diagnostics?.debug("Windows hand-off decision", {
      ancestry: host?.ancestry ?? null,
      slotObserved: host?.slotObserved ?? false,
      inRestrictedJob,
      mode,
    });
  };
  if (host === null || !host.slotObserved) {
    decided(null);
    return null;
  }
  const caller =
    host.ancestry === "direct" || host.ancestry === "indirect"
      ? null
      : await probeWindowsJobProcess(runCommand, process.pid).catch(() => null);
  const mode = await windowsHostStopHandoffMode(
    process.platform,
    () => Promise.resolve(host.ancestry),
    async () => {
      inRestrictedJob = "probe-failed";
      if (caller === null) return false;
      const restricted =
        caller.inJob && (await windowsJobRefusesBreakaway(runCommand));
      inRestrictedJob = restricted;
      return restricted;
    },
  );
  decided(mode);
  if (mode === null) return null;
  const decline = (reason: string): null => {
    if (mode === "wait") return null;
    throw refusal(reason);
  };
  if ("requiresInput" in invocation && (await invocation.requiresInput())) {
    if (mode === "wait") return null;
    throw windowsHostStopInputRequired();
  }
  const identifiedCaller =
    host.ancestry === "indirect" && host.callerStartIdentity === null
      ? await probeWindowsJobProcess(runCommand, process.pid).catch(() => null)
      : caller;
  const callerStartIdentity =
    host.callerStartIdentity ?? identifiedCaller?.startIdentity ?? null;
  if (callerStartIdentity === null)
    return decline(
      "Windows could not identify this command. Run the command again.",
    );
  const profile = homedir();
  if (!confirmedWindowsServiceHome())
    return decline(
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
    return decline("Run the command again using the installed Traycer CLI.");
  if (image.path.includes("%") || paths.launcher.includes("%"))
    return decline(
      "Traycer's path contains %. Run the command from a terminal outside Traycer.",
    );

  const registered = await readWindowsTaskOwnership(
    windowsTaskName(label),
    ownership,
  );
  if (registered.kind !== "caller")
    return decline(
      "Windows could not confirm how Traycer starts on this computer.",
    );
  const secured = await secureWindowsHandoffBootstrap(profile).catch(
    (error: unknown) => {
      if (mode !== "wait") throw error;
      return null;
    },
  );
  if (secured?.ok !== true)
    return decline(
      "Windows could not secure this command. Run the command again.",
    );
  const names = await readdir(dataBootstrapDir(profile)).catch(() => []);
  await sweepWindowsHandoffs(profile, label, names).catch(() => undefined);

  let published = false;
  let claimed = false;
  let launcherWritten = false;
  let registeredXml: string | null = null;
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
        mode,
      }),
    );
    published = true;
    taskAction = "check";
    const run = await gateWindowsTaskRun(target, ownership);
    if (run.kind !== "permitted") throw run.error;
    if (run.task.kind !== "caller")
      throw new Error("Windows could not confirm the task for this command.");
    registeredXml = run.task.xml;
    taskAction = "start";
    await run.exec(runCommand, TASK_OPTIONS);
    taskAction = "check";
    const deadline = performance.now() + CLAIM_WAIT_MS;
    let nextTaskRead = performance.now() + TASK_STATE_POLL_MS;
    while (
      (await pendingExists(paths.pending)) &&
      !(await pendingExists(paths.refused))
    ) {
      const now = performance.now();
      if (now >= deadline) break;
      if (now >= nextTaskRead) {
        if (
          (await windowsHandoffTaskState(
            id,
            registeredXml,
            runCommand,
            true,
          )) === "finished"
        )
          break;
        nextTaskRead = performance.now() + TASK_STATE_POLL_MS;
      }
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
    return decline(
      reason ?? startFailure ?? "Nothing was stopped. Run the command again.",
    );
  }
  const xml = registeredXml;
  return {
    wait:
      mode === "wait"
        ? () =>
            waitForOutcome(paths.outcome, paths.claimed, () =>
              xml === null
                ? Promise.resolve("unknown")
                : windowsHandoffTaskState(id, xml, runCommand, false),
            )
        : null,
  };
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

async function publishWaitResultBeforeFatal(
  path: string,
  bytes: string,
): Promise<boolean> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  let published = false;
  try {
    await writeFile(tmp, bytes, { flag: "wx", mode: 0o600, flush: true });
    // Keep the fatal check and the rename in the same JS turn, including on
    // retry. The waiter can consume the result as soon as the rename succeeds.
    for (let retry = 0; !isProcessFatal(); retry++) {
      try {
        renameSync(tmp, path);
        published = true;
        return true;
      } catch (error) {
        const delay = windowsRenameRetryDelayMs(error, retry);
        if (delay === null) throw error;
        await sleep(delay);
      }
    }
    return false;
  } finally {
    if (!published) await rm(tmp, { force: true }).catch(() => undefined);
  }
}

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
  let workerAncestry: "outside-slot" | "no-live-slot";
  let requestKind: WindowsHandoffRequest["kind"] | null = null;
  try {
    record = handoffRecordSchema.parse(JSON.parse(raw));
    requestKind = record.request.kind;
    let ancestry: typeof workerAncestry | null;
    if (record.request.kind === "move") {
      assertWorkerHome(record.profile, record.slot);
      assertWorkerDataRoot(profile, record.dataRoot);
      const move = await windowsDataMoveStopTarget(
        await moveHostHomes(record.dataRoot),
        process.pid,
        runCommand,
      );
      ancestry =
        move.ancestry !== "none"
          ? null
          : move.slotObserved
            ? "outside-slot"
            : "no-live-slot";
    } else {
      ancestry = await proveWindowsHandoffWorkerAncestry(
        hostHomeDir(label.environment),
        process.pid,
        runCommand,
      );
    }
    if (ancestry === null)
      throw new WindowsWorkerProofRefusal(
        "Traycer could not confirm the hidden worker runs outside this terminal. Nothing was changed.",
      );
    workerAncestry = ancestry;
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

  const workerInJob = await probeWindowsJobProcess(
    runCommand,
    process.pid,
  ).then(
    (self) => self.inJob,
    () => null,
  );
  let commandOutcome: WindowsHandoffOutcome;
  // Thrown before the command's own body ran. A move's body is its engine run;
  // a host command's starts only once `withRunner` takes it.
  let startFailure: string | null = null;
  let moveRunning = false;
  let updateNeedsHandoffStatus = false;
  try {
    if ((await readFile(paths.claimed, "utf8")) !== raw)
      throw new Error(
        "Traycer's hand-off record changed before the command could start.",
      );
    if (record.mode === "exit")
      await waitForWindowsCallerExit(
        runCommand,
        record.callerPid,
        record.callerStartIdentity,
      );
    assertWorkerDataRoot(profile, record.dataRoot);
    moveRunning = record.request.kind === "move";
    commandOutcome = await asWindowsHostStopWorker(record.mode, async () => {
      if (record.mode === "wait")
        return withWindowsWaitingCaller(
          {
            pid: record.callerPid,
            startIdentity: record.callerStartIdentity,
          },
          () => execute(record.request),
        );
      const result = await execute(record.request);
      updateNeedsHandoffStatus = updateFailureNeedsHandoffStatus();
      return result;
    });
  } catch (error) {
    commandOutcome = windowsHandoffErrorOutcome(toCliError(error));
    if (!moveRunning)
      startFailure =
        error instanceof WindowsWorkerProofRefusal || error instanceof CliError
          ? error.message
          : "Traycer could not start the command. Run it again.";
  }
  const fatalOutcome = (error: CliError): WindowsHandoffOutcome => ({
    ...windowsHandoffErrorOutcome(error),
    text: commandOutcome.text,
  });
  const fatalAtStatus = isProcessFatal();
  let outcome = fatalAtStatus
    ? fatalOutcome(processFatalCommandError(commandOutcome))
    : commandOutcome;
  try {
    // A move's failure goes where its hand-off line sent the person, `traycer data status`:
    // the engine records its own, the worker one thrown before the move ran.
    // Detached updates that deliberately leave another attempt's status
    // alone still need this receipt. Other updates publish their own result.
    // Before the result, so a caller handed its result reads a status that
    // already agrees with it; neither write's failure skips the other.
    const last = lastFailurePath(profile);
    const publishHostFailure = async (failure: HostHandoffFailure) => {
      // Retire only workers proved dead before this failure was published.
      const predecessors = await collectDeadPredecessors(
        profile,
        label,
        id,
        "host",
      );
      const superseded = await supersededDeadWorkers(
        profile,
        label,
        last,
        predecessors,
      ).catch((error: unknown) => {
        createCliLogger(label.environment).warn(
          "Could not publish host hand-off status because the previous receipt could not be read",
          {},
        );
        throw error;
      });
      await writeHandoffStatus(last, failure, superseded);
      for (const dead of predecessors)
        await retireDeadHandoff(profile, label, dead);
    };
    try {
      if (outcome.exitCode === 0) {
        let receipt: HostHandoffFailure | null = null;
        if (
          record.request.kind === "host" &&
          typeof outcome.data === "object" &&
          outcome.data !== null &&
          ((record.request.command === "host restart" &&
            "restarted" in outcome.data &&
            outcome.data.restarted === false) ||
            (record.request.command === "host free-port-and-restart" &&
              "restartedLabel" in outcome.data &&
              outcome.data.restartedLabel === null))
        ) {
          receipt = {
            command: record.request.command,
            kind: "no-relaunch",
            message: outcome.text.at(-1) ?? "Traycer did not restart.",
          };
        }
        await finishSuccessfulHandoff(profile, label, id, receipt);
      } else if (record.request.kind === "move") {
        if (startFailure !== null)
          await recordHandedOffMoveRefusal(
            dataBootstrapDir(profile),
            clientProcessIncarnationProbe,
            record.request,
            startFailure,
          );
      } else if (
        startFailure !== null ||
        record.request.command !== "host update" ||
        updateNeedsHandoffStatus ||
        fatalAtStatus
      ) {
        await publishHostFailure({
          command: record.request.command,
          message:
            startFailure ??
            outcome.error?.message ??
            outcome.text.at(-1) ??
            UNFINISHED_COMMAND,
        });
      }
    } catch {
      // A status that cannot be written must not keep the result from the caller.
    }
    const worker = { workerAncestry, workerInJob };
    if (
      record.mode === "wait" &&
      !isProcessFatal() &&
      (await publishWaitResultBeforeFatal(
        paths.outcome,
        JSON.stringify({ ...outcome, ...worker }),
      ))
    )
      return outcome.exitCode;
    if (!fatalAtStatus && isProcessFatal()) {
      const error = processFatalCommandError(commandOutcome);
      outcome = fatalOutcome(error);
      if (record.request.kind === "host")
        await publishHostFailure({
          command: record.request.command,
          message: error.message,
        }).catch(() => undefined);
    }
    if (record.mode === "wait")
      await writeFileAtomic(
        paths.outcome,
        JSON.stringify({ ...outcome, ...worker }),
      );
    else
      await writeFileAtomic(paths.outcome, JSON.stringify(worker)).catch(
        () => undefined,
      );
  } finally {
    await removeTask(
      handoffTarget(id, paths.launcher),
      paths.launcher,
      null,
    ).catch(() => undefined);
    await rm(paths.claimed, { force: true }).catch(() => undefined);
  }
  return outcome.exitCode;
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
