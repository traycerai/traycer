import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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
import { engineBlocker } from "../../data-migration/engine/engine-types";
import { recordMoveReason } from "../../data-migration/engine/move-reason";
import {
  asWindowsHostStopWorker,
  windowsHostStopHandoffMode,
  windowsHostStopInputRequired,
} from "../../host/windows-host-stop-handoff";
import { createCliLogger } from "../../logger";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
  toCliError,
} from "../../runner/errors";
import {
  windowsCliEntryImage,
  windowsCliEntryImageMatches,
} from "../../store/windows-cli-entry-image";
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
  hostHandoffFailureSchema,
  windowsHandoffErrorOutcome,
  type HostHandoffFailure,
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
  windowsFailureClass,
  windowsHandoffTaskFinished,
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
const TASK_STATE_POLL_MS = 1_000;
const POLL_MS = 100;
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

export async function readWindowsHostHandoffFailure(): Promise<HostHandoffFailure | null> {
  if (process.platform !== "win32") return null;
  try {
    const record = hostHandoffFailureSchema.safeParse(
      JSON.parse(await readFile(lastFailurePath(homedir()), "utf8")),
    );
    return record.success ? record.data : null;
  } catch {
    return null;
  }
}

export async function refuseWindowsMaintenanceInJob(): Promise<void> {
  if (process.platform !== "win32") return;
  const label = serviceLabelFor(config.environment);
  const host = await windowsHostStopTarget(label, process.pid, runCommand);
  if (host === null || !host.slotObserved || host.ancestry === "direct") return;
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
  requireFinished: boolean,
): Promise<boolean> {
  const ownership = windowsTaskRelocationDeps().ownership;
  let finishedXml: string | null = null;
  if (requireFinished) {
    const preflight = await gateWindowsTaskVerb(target, "delete", ownership);
    if (preflight.kind === "not-owned") throw preflight.error;
    if (preflight.task.kind === "caller") {
      finishedXml = preflight.task.xml;
      if (
        !(await windowsHandoffTaskFinished(
          target.handoffId,
          finishedXml,
          runCommand,
          false,
        ))
      )
        return false;
    }
  }
  const gate = await gateWindowsTaskVerb(target, "delete", ownership);
  if (gate.kind === "not-owned") throw gate.error;
  if (gate.task.kind === "caller") {
    if (requireFinished && gate.task.xml !== finishedXml) return false;
    await gate.exec(runCommand, TASK_OPTIONS);
  }
  await rm(launcher, { force: true });
  return true;
}

async function sweepAbandonedHandoffs(
  profile: string,
  label: ServiceLabel,
): Promise<void> {
  const dir = dataBootstrapDir(profile);
  const prefix = handoffFilePrefix(label);
  const cutoff = Date.now() - ABANDONED_HANDOFF_AGE_MS;
  const ids = new Set<string>();
  for (const name of await readdir(dir)) {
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
      if (!ages.some((age) => age > 0) || ages.some((age) => age >= cutoff))
        continue;
      if (
        await removeTask(
          handoffTarget(id, paths.launcher),
          paths.launcher,
          true,
        )
      )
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
  finished: () => Promise<boolean>,
): Promise<WindowsHandoffOutcome> {
  let nextTaskRead = performance.now() + TASK_STATE_POLL_MS;
  for (;;) {
    const raw = await readFile(path, "utf8").catch(() => null);
    if (raw !== null) {
      const { exitCode, error, data, text } = handoffOutcomeReceiptSchema.parse(
        JSON.parse(raw),
      );
      await rm(path, { force: true }).catch(() => undefined);
      return { exitCode, error, data, text };
    }
    const readTask = performance.now() >= nextTaskRead;
    if (readTask) nextTaskRead = performance.now() + TASK_STATE_POLL_MS;
    if (!(await pendingExists(claimed)) || (readTask && (await finished()))) {
      const result = await readFile(path, "utf8").catch(() => null);
      if (result === null)
        throw refusal("Check Traycer's status before trying again.");
      continue;
    }
    await sleep(POLL_MS);
  }
}

export async function handoffWindowsHostStop(
  request: WindowsHandoffRequest,
  requiresInput: () => Promise<boolean>,
): Promise<WindowsHostStopHandoff | null> {
  if (process.platform !== "win32") return null;
  const label = serviceLabelFor(config.environment);
  const host = await windowsHostStopTarget(label, process.pid, runCommand);
  if (host === null || !host.slotObserved) return null;
  const caller =
    host.ancestry === "direct" || host.ancestry === "indirect"
      ? null
      : await probeWindowsJobProcess(runCommand, process.pid).catch(() => null);
  const mode = await windowsHostStopHandoffMode(
    process.platform,
    () => Promise.resolve(host.ancestry),
    async () =>
      caller?.inJob === true && (await windowsJobRefusesBreakaway(runCommand)),
  );
  if (mode === null) return null;
  if (await requiresInput()) throw windowsHostStopInputRequired();
  const callerStartIdentity =
    host.callerStartIdentity ?? caller?.startIdentity ?? null;
  if (callerStartIdentity === null)
    throw refusal(
      "Windows could not identify this command. Run the command again.",
    );
  const profile = homedir();
  if (!confirmedWindowsServiceHome())
    throw refusal(
      "Traycer's host service runs under a different user profile.",
    );
  const dataRoot = resolveDataRoot(profile, "win32").root;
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
  const secured = await ensurePrivateBootstrapDir({
    bootstrapDir: dataBootstrapDir(profile),
    platform: "win32",
    commands: createWindowsDataRootCommands(runWindowsPowerShell),
  });
  if (!secured.ok)
    throw refusal(
      "Windows could not secure this command. Run the command again.",
    );
  await sweepAbandonedHandoffs(profile, label).catch(() => undefined);

  let published = false;
  let claimed = false;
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
        dataRoot,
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
          await windowsHandoffTaskFinished(id, registeredXml, runCommand, true)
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
      if (!claimed)
        await removeTask(target, paths.launcher, false).catch(() => undefined);
    }
  }
  if (!claimed) {
    const reason = await readFile(paths.refused, "utf8").catch(() => null);
    await rm(paths.refused, { force: true }).catch(() => undefined);
    throw refusal(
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
                ? Promise.resolve(false)
                : windowsHandoffTaskFinished(id, xml, runCommand, false),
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
    const ancestry = await proveWindowsHandoffWorkerAncestry(
      label,
      process.pid,
      runCommand,
    );
    if (ancestry === null)
      throw new WindowsWorkerProofRefusal(
        "Traycer could not confirm the hidden worker runs outside this terminal. Nothing was changed.",
      );
    workerAncestry = ancestry;
    assertWorkerHome(record.profile, record.dataRoot, record.slot);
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
  let outcome: WindowsHandoffOutcome;
  // Thrown before the command's own body ran. A move's body is its engine run;
  // a host command's starts only once `withRunner` takes it.
  let startFailure: string | null = null;
  let moveRunning = false;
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
    outcome = await asWindowsHostStopWorker(record.mode, () =>
      execute(record.request),
    );
  } catch (error) {
    outcome = windowsHandoffErrorOutcome(toCliError(error));
    if (!moveRunning)
      startFailure =
        error instanceof WindowsWorkerProofRefusal || error instanceof CliError
          ? error.message
          : "Traycer could not confirm the command finished.";
  }
  try {
    const worker = { workerAncestry, workerInJob };
    if (record.mode === "wait")
      await writeFileAtomic(
        paths.outcome,
        JSON.stringify({ ...outcome, ...worker }),
      );
    else
      await writeFileAtomic(paths.outcome, JSON.stringify(worker)).catch(
        () => undefined,
      );
    // Any handed-off command that finishes clears the line. A move's failure
    // goes where its hand-off line sent the person, `traycer data status`:
    // the engine records its own, the worker one thrown before the move ran.
    // A host command's returned failure is written only when its result has
    // no other home (an update's is its attempt); one thrown before its body
    // ran is written for every host command, since nothing else records it.
    const last = lastFailurePath(profile);
    if (outcome.exitCode === 0) {
      await rm(last, { force: true });
    } else if (record.request.kind === "move") {
      if (startFailure !== null)
        await recordMoveReason(
          dataBootstrapDir(profile),
          record.request.id,
          engineBlocker(
            "move-handoff-refused",
            record.request.id,
            startFailure,
          ),
        );
    } else if (
      startFailure !== null ||
      record.request.command !== "host update"
    ) {
      await writeFileAtomic(
        last,
        JSON.stringify({
          command: record.request.command,
          message:
            startFailure ??
            outcome.error?.message ??
            outcome.text.at(-1) ??
            "Traycer could not confirm the command finished.",
        }),
      );
    }
  } finally {
    await removeTask(
      handoffTarget(id, paths.launcher),
      paths.launcher,
      false,
    ).catch(() => undefined);
    await rm(paths.claimed, { force: true }).catch(() => undefined);
  }
  return outcome.exitCode;
}

function assertWorkerHome(
  profile: string,
  root: string,
  slot: string | null,
): void {
  const home = homedir();
  if (!samePath(home, profile) || !confirmedWindowsServiceHome())
    throw new WindowsWorkerProofRefusal(
      "Windows started the command under a different user profile. Nothing was changed.",
    );
  if (serviceLabelFor(config.environment).devSlot !== slot)
    throw new WindowsWorkerProofRefusal(
      "Traycer could not confirm which host the command should use. Nothing was changed.",
    );
  assertWorkerDataRoot(home, root);
}

function assertWorkerDataRoot(home: string, root: string): void {
  if (!samePath(resolveDataRoot(home, "win32").root, root))
    throw new WindowsWorkerProofRefusal(
      "Traycer's data folder changed. Run the command again.",
    );
}
