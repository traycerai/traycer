import type { ReplicaResetCause } from "@traycer-clients/shared/replica-runtime/replica";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * When a task that is on screen stays there while it loads again.
 *
 * Every ending is in this file: {@link mayStillSeeTask} for what the task
 * says, {@link causeKeepsTask} for why it loads again. A sign-out, another
 * account and another host end the session itself, and with it everything this
 * reads.
 */

type TaskAccess = Pick<
  OpenEpicState,
  "accessLost" | "epicDeleted" | "permissionRole" | "confirmedPermissionRole"
>;

function mayStillSeeTask(access: TaskAccess): boolean {
  return (
    !access.accessLost &&
    access.epicDeleted === null &&
    actingPermissionRole(access) !== null
  );
}

/**
 * Only a reload that leaves the open documents in place keeps the task on
 * screen. The others replace them, so an editor left there would go on writing
 * into a document that is no longer read. That holds also for the ones that
 * keep the text typed before and send it again.
 */
function causeKeepsTask(cause: ReplicaResetCause): boolean {
  if (cause.origin === "client") return false;
  switch (cause.reason) {
    case "authority-epoch-changed":
    case "resume-too-old":
      return true;
    case "host-repointed":
    case "security-epoch-changed":
    case "migration-completed":
    case "manifest-changed":
      return false;
  }
}

/** Whether a reload starting now for `cause` keeps the shown records. */
export function reloadKeepsTask(
  cause: ReplicaResetCause,
  shown: Pick<OpenEpicState, "snapshotLoaded" | "reloading">,
  access: TaskAccess,
): boolean {
  return (
    (shown.snapshotLoaded || shown.reloading) &&
    causeKeepsTask(cause) &&
    mayStillSeeTask(access)
  );
}

/**
 * Whether the task's content belongs on screen: its records are current, or
 * they are the last ones known and it is loading again. Not while its computer
 * has taken back what it showed of the task ahead of its answer. For what is
 * drawn only. A check that needs current records reads `snapshotLoaded`.
 */
export function showsTask(
  state: Pick<OpenEpicState, "snapshotLoaded" | "reloading"> &
    TaskAccess &
    TakenBack,
): boolean {
  if (isTakenBack(state)) return false;
  return state.snapshotLoaded || (state.reloading && mayStillSeeTask(state));
}

type TakenBack = Pick<
  OpenEpicState,
  "aheadTakenBack" | "chatRecordListAuthoritative" | "chatRecordListFailed"
>;

/** The task's list, or its failure, is an answer about the task itself. */
function isTakenBack(state: TakenBack): boolean {
  return (
    state.aheadTakenBack &&
    !state.chatRecordListAuthoritative &&
    !state.chatRecordListFailed
  );
}
