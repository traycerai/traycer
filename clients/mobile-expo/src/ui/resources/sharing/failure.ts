import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  HOST_UNKNOWN_OUTCOME_NOTICE,
  hostWriteFailureOutcome,
} from "@/lib/host/host-write-outcome";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  epicShareRefusalFromErrorCode,
  type EpicShareRefusal,
  type EpicSharePromotionPendingReason,
} from "@traycer/protocol/host/epic/share-refusal";
import { TASK_MOVING_CODE } from "@traycer/protocol/host/epic/task-move-cloud";
import type { AccessMethod } from "./access";

const OFFLINE =
  "Couldn't reach the cloud to finish copying this task. Check your connection and invite again.";
const pending: Record<EpicSharePromotionPendingReason, string> = {
  "recent-attempt":
    "This task is still being copied to the cloud. Nothing is lost — try inviting again in a moment.",
  busy: "This task is busy right now, so it hasn't finished reaching the cloud. Let the current work settle, then invite again.",
  offline: OFFLINE,
  unverified: OFFLINE,
  failed:
    "This task couldn't be copied to the cloud, so there's nothing for a collaborator to open yet. Retrying won't help on its own — reopen the task, or contact support if it persists.",
};

function refusalText(refusal: EpicShareRefusal): string {
  switch (refusal.kind) {
    case "needs-cloud-sync":
      return "This task isn't synced to the cloud yet, so it can't be shared. The task keeps working locally either way.";
    case "not-owned":
      return "This task was created on this computer by a different account, so it can't be shared from yours. Sign in with the account that created it.";
    case "promotion-pending":
      return pending[refusal.reason];
    case "refused":
      return "Couldn't share this task right now.";
  }
}

const LAST_OWNER = /(cannot|can't) revoke the (last|only) owner/i;

export interface WriteFailure {
  /** No answer came back, so the change may have been made. */
  readonly unknown: boolean;
  readonly message: string;
}

/** What a failed change to who has access says, in the reference's words. */
export function writeFailure(
  error: unknown,
  method: AccessMethod | "epic.setChatSharingDefault",
  hostId: string,
  fallback: string,
): WriteFailure {
  const failure = toHostRpcError(error, method);
  if (hostWriteFailureOutcome(failure, hostId) === "unknown")
    return { unknown: true, message: HOST_UNKNOWN_OUTCOME_NOTICE };
  const refusal = epicShareRefusalFromErrorCode(failure.code);
  return {
    unknown: false,
    message:
      refusal !== null
        ? refusalText(refusal)
        : failure.code === TASK_MOVING_CODE
          ? "This task is moving. You can change it again when the move is done."
          : failure.code === "TASK_UPDATING"
            ? TASK_UPDATING_MESSAGE
            : LAST_OWNER.test(failure.message)
              ? "Can't revoke the only Owner. Transfer ownership first."
              : failure.code === "E_HOST_UNSUPPORTED"
                ? "This needs a newer Traycer host. Update the host to continue."
                : failure.code === "FORBIDDEN"
                  ? "You don't have permission to do that."
                  : fallback,
  };
}
