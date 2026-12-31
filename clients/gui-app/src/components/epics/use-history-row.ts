import {
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import { DELETE_IN_FLIGHT_TOOLTIP } from "@/components/epics/history-row-deleting-indicator";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import {
  historyPinControlLabel,
  historyPinUnavailableReason,
  historyPinUnavailableTooltip,
} from "@/components/epics/history-pin-availability";
import { useHistoryRowLocalHomePinSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_DELETE_PERMISSION_TOOLTIP =
  "You don't have permission to delete this task.";
const PRESERVED_ORPHAN_DELETE_TOOLTIP =
  "This task was already deleted. Only its unsynced edits remain, so there is nothing left to delete.";
// States the CONDITION rather than predicting a reconnect, for the same reason
// the pin tooltip does: the session may be unverified because authn refused the
// credential, which no amount of waiting fixes - only signing in again does.
// "Once it is" covers both the transient recovery and the re-sign-in without
// promising either.
const UNVERIFIED_SESSION_DELETE_TOOLTIP =
  "Your sign-in couldn't be confirmed. Deleting this task will work again once it is.";

export interface HistoryRowRights {
  readonly canEditTitle: boolean;
  readonly isDeleteInFlight: boolean;
  readonly canDeleteItem: boolean;
  /** Why the task cannot be deleted; read only while `canDeleteItem` is false. */
  readonly deleteDisabledTooltip: string;
}

/**
 * What the person may do to a row's task. The in-flight arm sits ahead of the
 * static verdict: deletion runs in the background and the dialog closes at
 * kickoff, so this row is back on screen before the host has answered, and a
 * second `epic.batchDelete` for the same id is not deduplicated anywhere on
 * the wire.
 */
export function useHistoryRowRights(item: HistoryItem): HistoryRowRights {
  // The same verdict the panel gates selection on, read here too rather than
  // threaded down as a prop: a control that admits on a rule its own panel
  // does not is how the class reopens at a second surface.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // A moving task's title and labels wait for the move to end.
  const moving = useTaskMoveFreeze(item.epicId) !== null;
  const isDeleteInFlight = useIsEpicDeleteInFlight(item.epicId);
  const canEditTitle =
    canEditHistoryItemTitle(item, cloudAuthorized) && !moving;
  if (isDeleteInFlight || moving) {
    return {
      canEditTitle,
      isDeleteInFlight,
      canDeleteItem: false,
      deleteDisabledTooltip: isDeleteInFlight
        ? DELETE_IN_FLIGHT_TOOLTIP
        : TASK_MOVING_REASON,
    };
  }
  return {
    canEditTitle,
    isDeleteInFlight,
    canDeleteItem: canDeleteHistoryItem(item, cloudAuthorized),
    deleteDisabledTooltip: historyDeleteDisabledTooltip(item, cloudAuthorized),
  };
}

function historyDeleteDisabledTooltip(
  item: HistoryItem,
  cloudAuthorized: boolean,
): string {
  // Ahead of the role arms: a preserved orphan can carry an `owner` role and
  // still be undeletable, so a role-derived reason would read as a permissions
  // problem the user could fix by asking someone.
  if (item.isPreservedOrphan === true) return PRESERVED_ORPHAN_DELETE_TOOLTIP;
  // Also ahead of them, and for the sharper version of that reason: an
  // unverified session leaves every role on screen exactly as it was, so a
  // withdrawn verdict reported as "you don't have permission" sends the user to
  // ask a collaborator for access they already hold. Behind the orphan arm
  // though - that row could never be deleted, verdict or not, and naming the
  // recoverable condition for it would be the same misdirection in reverse.
  if (!cloudAuthorized && item.isLocalHome !== true) {
    return UNVERIFIED_SESSION_DELETE_TOOLTIP;
  }
  return NO_DELETE_PERMISSION_TOOLTIP;
}

export interface HistoryRowPin {
  /** The control's name: what a press does, or that it cannot. */
  readonly label: string;
  /** Why the task cannot be pinned, or null when it can. */
  readonly unavailable: string | null;
}

export function useHistoryRowPin(item: HistoryItem): HistoryRowPin {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const localHomePinSupported = useHistoryRowLocalHomePinSupported(item);
  const unavailableReason = historyPinUnavailableReason(
    item,
    cloudAuthorized,
    localHomePinSupported,
  );
  return {
    label: historyPinControlLabel({
      displayTitle: historyItemDisplayTitle(item),
      unavailableReason,
      isPinned: item.isPinned,
    }),
    unavailable:
      unavailableReason === null
        ? null
        : historyPinUnavailableTooltip(unavailableReason),
  };
}
