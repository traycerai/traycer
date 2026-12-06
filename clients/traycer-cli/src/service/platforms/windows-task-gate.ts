import type { MigrationId } from "@traycer/protocol/config/data-migration-contracts";
import {
  SERVICE_TASK_OWNER_UNCONFIRMED_LEFT_IN_PLACE_MESSAGE,
  SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE,
  type ServiceTaskNotOwnedReason,
} from "@traycer-clients/shared/platform/host-service-notices";
import { createCliLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError, cliError } from "../../runner/errors";
import { isServiceMutationAuthorityError } from "../mutation-authority";
import { unescapeXml } from "../escape-xml";
import { windowsTaskName, type ServiceLabel } from "../label";
import { taskDefinitionWithoutComments } from "./windows-task-definition";
import type {
  EndedStdinRunOptions,
  RunOptions,
  RunResult,
} from "../process-runner";
import {
  WINDOWS_TASK_CREATE_BUDGET_MS,
  WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS,
} from "../spawn-edge-bounds";

// THE OWNERSHIP GATE for the host's Scheduled Task.
//
// The task name (`windowsTaskName`) is machine-global: every Windows account
// that runs Traycer names the same `\Traycer\Host`, but the task belongs to
// the account whose principal it carries. Task Scheduler's default DACL lets
// Administrators read, redefine and delete another account's task, so a full-
// token admin's CLI could `/Create /F` a second user's task under its own SID
// (taking over their autostart) or delete it, and nothing compared the task's
// principal with the caller.
//
// Every verb that touches the task - `/Create`, `/Run`, `/End`, `/Delete`, and
// the Schedule.Service folder delete - is spelled in this module
// and nowhere else in the CLI (a source gate test pins that), and each one is
// reached only through a gate here, which asks the one function that decides
// ownership (`readWindowsTaskOwnership`) immediately before the verb.
// A `/Create`, whose caller stages a definition between that read and the
// verb, reads again once the staging is done and writes only on what that
// confirm-read found; on an absent task it creates only if the task is still
// absent (see `createGatedTask`). The task's principal is never cached: it is
// read again for every verb. What
// a caller does with a task that is not its own is the call site's policy:
// `/End` is skipped (the caller's own slot sweep still runs), every write is
// refused with `E_SERVICE_TASK_NOT_OWNED`, and an uninstall leaves the task in
// place while it finishes the caller's own teardown.
//
// Fail closed: a task whose principal cannot be read, parsed or resolved, or a
// caller whose own SID cannot be read, is NOT the caller's. It is refused like
// another account's task, under the same code, but it is not SAID to be
// another account's: nothing confirmed that. Its refusal and log lines say the
// owner could not be confirmed (`reason: "unconfirmed"`), and only a principal
// resolved to another SID, or a task hidden from the caller, is "owned by
// another user" (`other-owner`).
//
// THE INVARIANT, and the one exception to fail closed: no verb that changes a
// task's DEFINITION or its EXISTENCE ever runs on a task this account's
// ownership was not proven for. `/Create`, `/Delete` and the folder delete go
// through `gateWindowsTaskVerb`, which refuses on BOTH not-owned reasons, and
// `/End` is skipped there just as it always was. `/Run` has its own door,
// `gateWindowsTaskRun`: it changes no definition and can neither take a task
// over nor destroy one - it starts whatever is registered - so on a task whose
// owner could not be CONFIRMED it is issued, and Task Scheduler's own
// permissions on the task decide it. That is the threat model above, read
// exactly: the takeover this module exists to stop is `/Create /F` and
// `/Delete`, for which the OS is no barrier at all, and for `/Run` it already
// is one. A `/Run` on a task resolved to ANOTHER account is still refused:
// starting someone else's host under their account is not this account's to
// ask for, confirmed or not.
//
// No account identifier leaves this module above DEBUG, and none at all is
// logged: not the task's principal, not the caller's SID, not a user name. The
// read branch a verdict came from travels at INFO as `probe`, one of a fixed
// set of words (`WindowsTaskOwnershipProbe`), so a field report can be
// classified from `cli.log`; the free-text detail stays at DEBUG.

/** What `schtasks /Query /TN <task> /XML` answered. */
export type ScheduledTaskXmlQuery =
  | { readonly kind: "absent" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "xml"; readonly xml: string };

/**
 * Why a task is not treated as the caller's: its principal names another
 * account (`other-owner`), or nothing here could confirm that it is the
 * caller's (`unconfirmed`, fail closed). Sent as `details.reason`.
 */
export type WindowsTaskNotOwnedReason = ServiceTaskNotOwnedReason;

/**
 * WHICH read branch produced a not-owned verdict, as one of a fixed set of
 * words. Logged at INFO beside `reason` - it carries no account identifier by
 * construction, unlike the free-text `detail` - so the next field report says
 * from `cli.log` alone whether the definition read failed, answered without a
 * principal, or resolved to someone else.
 */
export type WindowsTaskOwnershipProbe =
  /** The task is there and this account may not open its definition. */
  | "hidden-from-caller"
  /** The definition read did not answer: it failed, or timed out. */
  | "definition-read-failed"
  /** The definition has no principal account to compare. */
  | "no-principal"
  /** `whoami` gave this account no SID to compare the principal with. */
  | "caller-sid-unreadable"
  /** The principal is an account NAME the OS resolves to no SID. */
  | "principal-name-unresolved"
  /** The caller owns the task, but its action is unrelated to this host. */
  | "unrecognized-action"
  /** The principal is a SID, and it is another account's. */
  | "principal-other-sid"
  /** The principal is a NAME, and it resolves to another account. */
  | "principal-name-other-account";

/** The one ownership verdict, for the task as it is right now. */
export type WindowsTaskOwnership =
  | { readonly kind: "absent" }
  /** The caller's task, with the XML the verdict was read from. */
  | { readonly kind: "caller"; readonly xml: string }
  | {
      readonly kind: "not-owned";
      readonly reason: WindowsTaskNotOwnedReason;
      /** Which read branch decided it; INFO-safe (names no account). */
      readonly probe: WindowsTaskOwnershipProbe;
      /**
       * The definition this verdict was read FROM, when the read produced one.
       * Most not-owned verdicts have it: only a definition that could not be
       * read at all (`definition-read-failed`, `hidden-from-caller`) has no
       * XML, and every verdict decided from a principal was decided on XML
       * that was read successfully. `/Run` answers `<Enabled>` from it rather
       * than claiming a task it could not attribute is not disabled.
       */
      readonly xml: string | null;
      /** DEBUG only: why, in words that name no account. */
      readonly detail: string;
    };

export interface WindowsTaskOwnershipDeps {
  /** Read-only: the registered task's XML. */
  readonly queryTaskXml: (taskName: string) => Promise<ScheduledTaskXmlQuery>;
  /** The SID of the account this process runs as, or `null`. */
  readonly callerSid: () => string | null;
  /** The action must belong to the host as well as to the Windows account. */
  readonly recognizesAction: ((xml: string) => Promise<boolean>) | null;
  /**
   * Resolve an account NAME (`DOMAIN\name`, `.\name`, or a bare name) to its
   * SID through the OS, or `null` when it resolves to nothing.
   */
  readonly resolveAccountSid: (account: string) => Promise<string | null>;
  /**
   * Whether the task's definition file exists in Task Scheduler's store and
   * this account may not open it: the task is hidden from this account, so
   * the definition read answers "absent" or fails for a task that is there.
   * Asked only when that read found no XML; a local file open, no spawn.
   */
  readonly taskHiddenFromCaller: (taskName: string) => Promise<boolean>;
}

export interface WindowsMoveTaskTarget {
  readonly migrationId: MigrationId;
  readonly recognizesAction: NonNullable<
    WindowsTaskOwnershipDeps["recognizesAction"]
  >;
}

export interface WindowsHandoffTaskTarget {
  readonly handoffId: string;
  readonly recognizesAction: NonNullable<
    WindowsTaskOwnershipDeps["recognizesAction"]
  >;
}

type WindowsTaskTarget =
  | ServiceLabel
  | WindowsMoveTaskTarget
  | WindowsHandoffTaskTarget;

function taskNameOf(target: WindowsTaskTarget): string {
  if ("handoffId" in target) return windowsHandoffTaskName(target.handoffId);
  return "migrationId" in target
    ? `\\Traycer\\Move-${target.migrationId}`
    : windowsTaskName(target);
}

export function windowsHandoffTaskName(id: string): string {
  return `\\Traycer\\Handoff-${id}`;
}

function readTargetOwnership(
  target: WindowsTaskTarget,
  deps: WindowsTaskOwnershipDeps,
): Promise<WindowsTaskOwnership> {
  const name = taskNameOf(target);
  return "recognizesAction" in target
    ? readTaskOwnership(
        name,
        { ...deps, recognizesAction: target.recognizesAction },
        false,
      )
    : readWindowsTaskOwnership(name, deps);
}

/**
 * The refusal every write on another account's task throws. Written for the
 * person reading it: the desktop shows it verbatim, including a desktop too
 * old to know the code.
 */
export const SERVICE_TASK_NOT_OWNED_MESSAGE =
  "The Traycer Host task on this PC is owned by another Windows user, so Traycer left it alone and can't run a background host for you here. Connect to a remote host, or ask that user to remove Traycer from their account first.";

/**
 * The warning a command with its own work to do reports when it finished that
 * work and left another account's task in place (`host uninstall`).
 */
export const SERVICE_TASK_LEFT_IN_PLACE_MESSAGE =
  "The Traycer Host task on this PC is owned by another Windows user, so it was left in place; everything of yours was removed.";

/**
 * What a refused write says, by reason: a task whose owner could not be
 * confirmed never says another user owns it. Its sentence is the desktop's
 * own (shared), so a desktop that shows this text verbatim says the same.
 */
export function serviceTaskNotOwnedMessage(
  reason: WindowsTaskNotOwnedReason,
): string {
  return reason === "other-owner"
    ? SERVICE_TASK_NOT_OWNED_MESSAGE
    : SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE;
}

/** What a removal that left the task in place says, by reason. */
export function serviceTaskLeftInPlaceMessage(
  reason: WindowsTaskNotOwnedReason,
): string {
  return reason === "other-owner"
    ? SERVICE_TASK_LEFT_IN_PLACE_MESSAGE
    : SERVICE_TASK_OWNER_UNCONFIRMED_LEFT_IN_PLACE_MESSAGE;
}

/**
 * A `/Create` that failed closed because the task would not hold still long
 * enough to write it: it changed under every read, or its reads ran past the
 * create's budget. Names no account and no owner.
 */
export const SERVICE_REGISTRATION_KEPT_CHANGING_MESSAGE =
  "The service registration kept changing while it was being installed; try again.";

export function isServiceRegistrationKeptChangingError(
  error: unknown,
): boolean {
  return (
    error instanceof CliError &&
    error.code === CLI_ERROR_CODES.SERVICE_INSTALL_FAILED &&
    error.message === SERVICE_REGISTRATION_KEPT_CHANGING_MESSAGE
  );
}

export function serviceTaskNotOwnedError(
  label: WindowsTaskTarget,
  verb: WindowsTaskVerb,
  reason: WindowsTaskNotOwnedReason,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
    message: serviceTaskNotOwnedMessage(reason),
    details: { task: taskNameOf(label), verb, reason },
    exitCode: 1,
  });
}

export function isServiceTaskNotOwnedError(error: unknown): error is CliError {
  return (
    error instanceof CliError &&
    error.code === CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED
  );
}

/**
 * The reason a not-owned refusal carries. Only an explicit `other-owner` is
 * another user's; anything else - no details, or a reason this build does not
 * know - is `unconfirmed`, so no copy claims an owner nothing confirmed.
 */
export function serviceTaskNotOwnedReasonOf(
  error: CliError,
): WindowsTaskNotOwnedReason {
  return error.details?.reason === "other-owner"
    ? "other-owner"
    : "unconfirmed";
}

// `S-1-<revision>-<authority>-<sub>...`, the only SID string form. Anything
// else in `<UserId>` is an account name.
const SID_SHAPE = /^S-1-[0-9]+(?:-[0-9]+)+$/i;

export function isSidShaped(value: string): boolean {
  return SID_SHAPE.test(value);
}

/**
 * The `<UserId>` of the principal the task's actions run as, or `null` when the
 * task has no such principal (a group principal, none at all, or a context
 * that names no principal). The actions' `Context` selects the principal;
 * without one, a task with exactly one principal runs as it.
 */
export function parseTaskPrincipalUserId(xml: string): string | null {
  const principal = taskActionPrincipal(xml);
  if (principal === null) return null;
  const userId = /<UserId>([\s\S]*?)<\/UserId>/.exec(principal)?.[1];
  if (userId === undefined) return null;
  const value = unescapeXml(userId.trim());
  return value.length === 0 ? null : value;
}

function taskActionPrincipal(definition: string): string | null {
  const xml = taskDefinitionWithoutComments(definition);
  if (xml === null) return null;
  const principals = /<Principals>([\s\S]*?)<\/Principals>/.exec(xml)?.[1];
  if (principals === undefined) return null;
  const entries = [
    ...principals.matchAll(/<Principal\b([^>]*)>([\s\S]*?)<\/Principal>/g),
  ];
  const context = /<Actions\b[^>]*\bContext="([^"]*)"/.exec(xml)?.[1] ?? null;
  const chosen =
    context === null
      ? entries.length === 1
        ? entries[0]
        : undefined
      : entries.find(
          (entry) => /\bid="([^"]*)"/.exec(entry[1] ?? "")?.[1] === context,
        );
  return chosen?.[2] ?? null;
}

export function taskUsesUnattendedRegistration(definition: string): boolean {
  // An owner can edit either the trigger or the logon type in Task Scheduler.
  const xml = taskDefinitionWithoutComments(definition);
  return (
    xml !== null &&
    /<BootTrigger(?=[\s/>])|<LogonType>\s*S4U\s*<\/LogonType>/u.test(xml)
  );
}

export function taskUsesInteractiveLogon(xml: string): boolean {
  const principal = taskActionPrincipal(xml);
  return (
    principal !== null &&
    !taskUsesUnattendedRegistration(xml) &&
    /<LogonType>\s*InteractiveToken\s*<\/LogonType>/u.test(principal)
  );
}

export function windowsAuxiliaryTaskPrincipal(xml: string): {
  readonly userId: string;
  readonly startsAtBoot: boolean;
  readonly runLevel: "HighestAvailable" | "LeastPrivilege";
} | null {
  const definition = taskDefinitionWithoutComments(xml) ?? "";
  const userId = parseTaskPrincipalUserId(xml);
  const startsAtBoot =
    /<BootTrigger(?=[\s>])/u.test(definition) &&
    /<LogonType>\s*S4U\s*<\/LogonType>/u.test(definition);
  const startsAtLogon =
    /<LogonTrigger(?=[\s>])/u.test(definition) &&
    taskUsesInteractiveLogon(definition);
  if (userId === null || (!startsAtBoot && !startsAtLogon)) return null;
  return {
    userId,
    startsAtBoot,
    runLevel: /<RunLevel>\s*HighestAvailable\s*<\/RunLevel>/u.test(definition)
      ? "HighestAvailable"
      : "LeastPrivilege",
  };
}

/**
 * THE decision: is the task named `taskName` the caller's, right now? One
 * read-only definition read; an account-name principal (a task written from a
 * name rather than a SID) costs one OS name lookup. Never cached.
 */
export function readWindowsTaskOwnership(
  taskName: string,
  deps: WindowsTaskOwnershipDeps,
): Promise<WindowsTaskOwnership> {
  return readTaskOwnership(taskName, deps, true);
}

async function readTaskOwnership(
  taskName: string,
  deps: WindowsTaskOwnershipDeps,
  allowLegacyLogonAction: boolean,
): Promise<WindowsTaskOwnership> {
  const query = await deps.queryTaskXml(taskName);
  // Task Scheduler hides a task, and the folder it lives in, from an account
  // that may not read it: a non-admin's read of another account's task
  // answers that the task (or its path) does not exist, or that access is
  // denied. Task Scheduler lets a task's own principal read it, so a task
  // that is there and hidden from this account is another account's.
  if (query.kind !== "xml" && (await deps.taskHiddenFromCaller(taskName))) {
    return notOwned({
      reason: "other-owner",
      probe: "hidden-from-caller",
      xml: null,
      detail:
        "the task is hidden from this account: its stored definition exists and this account may not open it",
    });
  }
  if (query.kind === "absent") return { kind: "absent" };
  if (query.kind === "failed") {
    return notOwned({
      reason: "unconfirmed",
      probe: "definition-read-failed",
      xml: null,
      detail: `the task could not be read (${query.reason})`,
    });
  }
  const actionRefusal =
    deps.recognizesAction !== null && !(await deps.recognizesAction(query.xml))
      ? notOwned({
          reason: "unconfirmed",
          probe: "unrecognized-action",
          xml: query.xml,
          detail: "the task's action does not launch this Traycer host",
        })
      : null;
  const principal = parseTaskPrincipalUserId(query.xml);
  if (principal === null) {
    return (
      actionRefusal ??
      notOwned({
        reason: "unconfirmed",
        probe: "no-principal",
        xml: query.xml,
        detail: "the task names no principal account",
      })
    );
  }
  const caller = deps.callerSid();
  if (caller === null) {
    return (
      actionRefusal ??
      notOwned({
        reason: "unconfirmed",
        probe: "caller-sid-unreadable",
        xml: query.xml,
        detail: "this account's SID could not be read",
      })
    );
  }
  const principalSid = isSidShaped(principal)
    ? principal
    : await deps.resolveAccountSid(principal);
  if (principalSid === null) {
    return (
      actionRefusal ??
      notOwned({
        reason: "unconfirmed",
        probe: "principal-name-unresolved",
        xml: query.xml,
        detail: "the task's principal account name resolves to no SID",
      })
    );
  }
  if (principalSid.toUpperCase() === caller.toUpperCase()) {
    // Released CLIs attributed logon tasks by SID alone. Their direct
    // action can still refer to the CLI from before a re-anchor.
    return actionRefusal !== null &&
      !(allowLegacyLogonAction && taskUsesInteractiveLogon(query.xml))
      ? actionRefusal
      : { kind: "caller", xml: query.xml };
  }
  return isSidShaped(principal)
    ? notOwned({
        reason: "other-owner",
        probe: "principal-other-sid",
        xml: query.xml,
        detail: "the task's principal SID is another account's",
      })
    : notOwned({
        reason: "other-owner",
        probe: "principal-name-other-account",
        xml: query.xml,
        detail: "the task's principal account name resolves to another account",
      });
}

function notOwned(
  verdict: Omit<Extract<WindowsTaskOwnership, { kind: "not-owned" }>, "kind">,
): WindowsTaskOwnership {
  return { kind: "not-owned", ...verdict };
}

/** Every verb that touches the task (or the folder it lives in). */
export type WindowsTaskVerb =
  | "end"
  | "run"
  | "create"
  | "delete"
  | "delete-empty-folder";

/**
 * The verbs `gateWindowsTaskVerb` issues: every one that changes a task's
 * definition or its existence, plus `/End`. `run` is not among them - it has
 * its own door, `gateWindowsTaskRun`, because it is the one verb whose policy
 * on a task that could not be attributed differs (see THE INVARIANT above).
 */
export type GatedWindowsTaskVerb = Exclude<WindowsTaskVerb, "run">;

/** The runner a gated verb is issued through (the controller's own `run`). */
export type WindowsTaskVerbRunner = (
  command: string,
  args: readonly string[],
  options: RunOptions,
) => Promise<RunResult>;

/** The `/Run`, as the gate hands it back. Call it once, right away. */
export type WindowsTaskRunExecutor = (
  run: WindowsTaskVerbRunner,
  options: RunOptions,
) => Promise<RunResult>;

interface WindowsTaskVerbExecutors {
  readonly end: (
    run: WindowsTaskVerbRunner,
    options: RunOptions,
  ) => Promise<RunResult>;
  readonly create: (
    run: WindowsTaskVerbRunner,
    stage: WindowsTaskCreateStager,
    options: RunOptions,
  ) => Promise<PermittedWindowsTask>;
  readonly delete: (
    run: WindowsTaskVerbRunner,
    options: RunOptions,
  ) => Promise<RunResult>;
  readonly "delete-empty-folder": (
    run: WindowsTaskVerbRunner,
    options: RunOptions,
  ) => Promise<RunResult>;
}

/** The task a permitted verb acts on, as the gate's own read found it. */
export type PermittedWindowsTask =
  | { readonly kind: "absent" }
  | { readonly kind: "caller"; readonly xml: string };

/**
 * Stages the definition a `/Create` writes FOR `task`, as a read found it:
 * `absent` for a fresh registration, or the caller's own task, whose XML
 * carries the settings the write keeps (`<Enabled>` above all). Returns the
 * staged XML's path. Called again whenever the confirm-read finds the task
 * changed, so each call stages afresh.
 */
export type WindowsTaskCreateStager = (
  task: PermittedWindowsTask,
) => Promise<string>;

// How many times a `/Create` stages before it gives up on a task that changes
// under every read. Two covers the races the confirm-read exists for - one
// change, or a create-if-absent that lost to the caller's own concurrent
// create - and the third is headroom, not a retry policy.
const CREATE_STAGING_PASSES = 3;

export type WindowsTaskVerbGate<V extends GatedWindowsTaskVerb> =
  | {
      readonly kind: "permitted";
      readonly task: PermittedWindowsTask;
      /** Issues the verb. Call it once, right away. */
      readonly exec: WindowsTaskVerbExecutors[V];
    }
  | {
      readonly kind: "not-owned";
      readonly reason: WindowsTaskNotOwnedReason;
      readonly probe: WindowsTaskOwnershipProbe;
      /** The refusal, for a call site whose policy is to refuse. */
      readonly error: CliError;
    };

/**
 * The one door to a verb that changes the host's task: read ownership now,
 * then hand back the verb only when the task is absent or the caller's. A task
 * that is not the caller's - for EITHER reason - gets the typed refusal
 * instead, and the verb is never issued; the call site decides whether that
 * skips or throws.
 */
export async function gateWindowsTaskVerb<V extends GatedWindowsTaskVerb>(
  label: V extends "create" | "delete" ? WindowsTaskTarget : ServiceLabel,
  verb: V,
  deps: WindowsTaskOwnershipDeps,
): Promise<WindowsTaskVerbGate<V>> {
  const taskName = taskNameOf(label);
  const ownership = await readTargetOwnership(label, deps);
  if (ownership.kind === "not-owned") {
    return {
      kind: "not-owned",
      reason: ownership.reason,
      probe: ownership.probe,
      error: refuseNotOwned(label, verb, ownership),
    };
  }
  const executors: WindowsTaskVerbExecutors = {
    end: (run, options) => run("schtasks", ["/End", "/TN", taskName], options),
    create: (run, stage, options) =>
      createGatedTask(label, deps, ownership, run, stage, options),
    delete: (run, options) =>
      run("schtasks", ["/Delete", "/TN", taskName, "/F"], options),
    // `schtasks /Delete` removes only the task; the `\Traycer` FOLDER it was
    // auto-created in stays behind forever (probed live on Windows 11: the
    // empty folder remains visible in Task Scheduler Library - and folders
    // show even though the task itself was hidden). schtasks has no verb for
    // folders, so ask the Schedule.Service COM API - and ONLY when the folder
    // is genuinely empty: other environments' tasks (`Host-Dev`,
    // `Host-Staging`), and another user's, live in the same folder and must
    // survive this uninstall.
    "delete-empty-folder": (run, options) =>
      run(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$s=New-Object -ComObject Schedule.Service;$s.Connect();$f=$s.GetFolder('\\Traycer');if((@($f.GetTasks(1)).Count -eq 0) -and (@($f.GetFolders(0)).Count -eq 0)){$s.GetFolder('\\').DeleteFolder('Traycer',0)}",
        ],
        options,
      ),
  };
  const exec: WindowsTaskVerbExecutors[V] = executors[verb];
  return { kind: "permitted", task: ownership, exec };
}

/**
 * The task a permitted `/Run` acts on, as the gate's own read found it: the
 * two `PermittedWindowsTask` answers a write may act on, plus the one only
 * this write-free verb may - a task that is there and could not be attributed
 * to this account.
 */
export type StartedWindowsTask =
  | PermittedWindowsTask
  | {
      readonly kind: "unattributed";
      /**
       * The definition the verdict was read from, or `null` when the read
       * produced none. Ownership was not decided from it, but `<Enabled>` is
       * still whatever it says: only a definition that could not be read at
       * all leaves that question genuinely unanswered, and a caller must then
       * say so rather than claim the task is not disabled.
       */
      readonly xml: string | null;
    };

/**
 * What `gateWindowsTaskRun` decided about the one write-free verb: issue it on
 * the task its read found, or refuse. Two outcomes, not three - whether the
 * task was attributable is a fact about the TASK (`task.kind`), not about
 * whether this account may ask the scheduler to start it.
 */
export type WindowsTaskRunGate =
  | {
      readonly kind: "permitted";
      /** The task as the gate's read found it, for its `<Enabled>`. */
      readonly task: StartedWindowsTask;
      readonly exec: WindowsTaskRunExecutor;
    }
  | {
      readonly kind: "not-owned";
      /**
       * The gate either attributed the task to another account
       * (`other-owner`) or could not recognize its unattended action
       * (`unconfirmed`). Other unconfirmed ownership probes allow `/Run`.
       */
      readonly error: CliError;
    };

/**
 * Read ownership before `/Run`. Refuse another account's task or an
 * unrecognized unattended action. The Scheduler decides whether a task
 * with other unconfirmed ownership evidence can start.
 */
export async function gateWindowsTaskRun(
  label: WindowsTaskTarget,
  deps: WindowsTaskOwnershipDeps,
): Promise<WindowsTaskRunGate> {
  const taskName = taskNameOf(label);
  const ownership = await readTargetOwnership(label, deps);
  const exec: WindowsTaskRunExecutor = (run, options) =>
    run("schtasks", ["/Run", "/TN", taskName], options);
  if (ownership.kind !== "not-owned") {
    return { kind: "permitted", task: ownership, exec };
  }
  if (
    "recognizesAction" in label ||
    ownership.reason === "other-owner" ||
    ownership.probe === "unrecognized-action"
  ) {
    return {
      kind: "not-owned",
      error: refuseNotOwned(label, "run", ownership),
    };
  }
  logNotOwnedVerdict(
    label,
    "run",
    ownership,
    "The host's Scheduled Task's owner could not be confirmed as this account; starting it anyway, since a run changes no definition and the task's own permissions decide it",
  );
  return {
    kind: "permitted",
    task: { kind: "unattributed", xml: ownership.xml },
    exec,
  };
}

/**
 * The typed refusal for a task that is not the caller's, logged the one way
 * every verdict here is.
 */
export function refuseNotOwned(
  label: WindowsTaskTarget,
  verb: WindowsTaskVerb,
  ownership: Extract<WindowsTaskOwnership, { kind: "not-owned" }>,
): CliError {
  if (ownership.probe === "unrecognized-action") {
    logNotOwnedVerdict(
      label,
      verb,
      ownership,
      "The task at the host label does not launch this Traycer host",
    );
    return cliError({
      code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
      message:
        "The Windows task at the host label does not launch this Traycer host.",
      details: { reason: ownership.reason, task: taskNameOf(label), verb },
      exitCode: 1,
    });
  }
  logNotOwnedVerdict(
    label,
    verb,
    ownership,
    ownership.reason === "other-owner"
      ? "The host's Scheduled Task is owned by another user; not changing it"
      : "The host's Scheduled Task's owner could not be confirmed as this account; not changing it",
  );
  return serviceTaskNotOwnedError(label, verb, ownership.reason);
}

/**
 * The gate's own read outcome, logged the one way every not-owned verdict is:
 * INFO says what the gate decided, by reason, and WHICH read branch decided it
 * (`probe`), and names no account; the free-text detail, still naming none, is
 * DEBUG.
 */
function logNotOwnedVerdict(
  label: WindowsTaskTarget,
  verb: WindowsTaskVerb,
  ownership: Extract<WindowsTaskOwnership, { kind: "not-owned" }>,
  decision: string,
): void {
  // A move must not write a CLI log to the folder it is moving or keeping as a backup.
  if ("recognizesAction" in label) return;
  const taskName = taskNameOf(label);
  const logger = createCliLogger(label.environment);
  logger.info(decision, {
    task: taskName,
    verb,
    reason: ownership.reason,
    probe: ownership.probe,
  });
  logger.debug("Scheduled Task ownership was not confirmed as this account's", {
    task: taskName,
    verb,
    detail: ownership.detail,
  });
}

/**
 * The `/Create` behind the gate: read (the gate's), stage, CONFIRM-READ, verb.
 * Task Scheduler has no compare-and-set, so a write is decided by a read taken
 * as late as it can be - after the staging, immediately before the verb - and
 * never by the gate's earlier read alone, which only refuses before anything
 * is staged. The confirm-read decides:
 *
 * - another account's task, or one that cannot be read: the typed refusal,
 *   and nothing is written;
 * - a task other than the one the definition was staged from (registered,
 *   removed, or its XML - `<Enabled>` above all - edited in between): the
 *   definition is staged again from THAT read, which is confirmed in turn;
 * - the caller's own task, as staged: `/Create /F` redefines it;
 * - no task: `/Create` WITHOUT `/F`, which creates only while the task is
 *   still absent and refuses an existing one untouched (measured on Windows
 *   Server 2022 build 20348: exit 1, the existing definition unchanged, no
 *   prompt; stdin is ended at spawn so a build that did prompt reads EOF).
 *   Anything but a clean exit - a refusal, a timeout, a child that could not
 *   run - is decided by one more read, never by the command's output, which
 *   Windows localises: the caller's own task (its own concurrent create won)
 *   goes down the owned path, another account's is the refusal, one that
 *   cannot be read is refused too, and a task still absent means the create
 *   failed on its own account, which is rethrown as itself.
 *
 * What stays open is the owned `/Create /F`'s own start latency after its
 * confirm-read (one `schtasks` call, 40-64 ms on that measured host): a task
 * the caller owns that another party deletes, AND a second account registers
 * under the same name, inside that window is overwritten.
 *
 * All of it runs under a step budget, `WINDOWS_TASK_CREATE_BUDGET_MS` (B),
 * on a monotonic clock from entry. A read or a create starts only when it can
 * finish at its own ceiling inside B; one that cannot fails the create closed
 * before it writes. An install makes this create after publishing its grant,
 * and B is what that grant's bound counts for it
 * (`WINDOWS_INSTALL_SPAWN_EDGE_BOUND_MS`), however often the task changes.
 */
async function createGatedTask(
  label: WindowsTaskTarget,
  deps: WindowsTaskOwnershipDeps,
  first: PermittedWindowsTask,
  run: WindowsTaskVerbRunner,
  stage: WindowsTaskCreateStager,
  options: RunOptions,
): Promise<PermittedWindowsTask> {
  const taskName = taskNameOf(label);
  const deadlineMs = performance.now() + WINDOWS_TASK_CREATE_BUDGET_MS;
  let staged: PermittedWindowsTask = first;
  let stagings = 1;
  let xmlPath = await stage(staged);
  // `timeoutMs <= 0` arms no timeout (`process-runner.ts`), so it never fits.
  const createCeilingMs =
    options.timeoutMs > 0 ? options.timeoutMs : Number.POSITIVE_INFINITY;
  const requireBudget = (ceilingMs: number): void => {
    if (performance.now() + ceilingMs > deadlineMs) {
      throw registrationKeptChanging(label, "budget", stagings);
    }
  };
  const confirmRead = (): Promise<WindowsTaskOwnership> => {
    requireBudget(WINDOWS_TASK_OWNERSHIP_READ_BOUND_MS);
    return readTargetOwnership(label, deps);
  };
  const restage = async (task: PermittedWindowsTask): Promise<void> => {
    if (stagings >= CREATE_STAGING_PASSES) {
      throw registrationKeptChanging(label, "stagings", stagings);
    }
    stagings += 1;
    staged = task;
    xmlPath = await stage(task);
  };
  for (;;) {
    const confirmed = await confirmRead();
    if (confirmed.kind === "not-owned") {
      throw refuseNotOwned(label, "create", confirmed);
    }
    if (!samePermittedTask(staged, confirmed)) {
      await restage(confirmed);
      continue;
    }
    requireBudget(createCeilingMs);
    if (confirmed.kind === "caller") {
      await run(
        "schtasks",
        ["/Create", "/TN", taskName, "/XML", xmlPath, "/F"],
        options,
      );
      return confirmed;
    }
    const createOnlyIfAbsent: EndedStdinRunOptions = {
      ...options,
      endStdin: true,
    };
    try {
      await run(
        "schtasks",
        ["/Create", "/TN", taskName, "/XML", xmlPath],
        createOnlyIfAbsent,
      );
      return confirmed;
    } catch (cause) {
      if (isServiceMutationAuthorityError(cause)) throw cause;
      const reread = await confirmRead();
      if (reread.kind === "not-owned") {
        throw refuseNotOwned(label, "create", reread);
      }
      if (reread.kind === "absent") throw cause;
      await restage(reread);
    }
  }
}

function samePermittedTask(
  staged: PermittedWindowsTask,
  confirmed: PermittedWindowsTask,
): boolean {
  if (staged.kind === "absent") return confirmed.kind === "absent";
  return confirmed.kind === "caller" && confirmed.xml === staged.xml;
}

/**
 * The fail-closed end of a `/Create` that could not settle: `stagings`, the
 * task changed under every read it was staged from; `budget`, the next read
 * or the create could not finish inside B.
 */
function registrationKeptChanging(
  label: WindowsTaskTarget,
  reason: "stagings" | "budget",
  stagings: number,
): CliError {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    message: SERVICE_REGISTRATION_KEPT_CHANGING_MESSAGE,
    details: { task: taskNameOf(label), reason, stagings },
    exitCode: 1,
  });
}
