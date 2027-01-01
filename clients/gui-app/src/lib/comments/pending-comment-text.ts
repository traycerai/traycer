import { relayBlockedNow } from "@/stores/host/relay-link";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  PENDING_COMMENT_REFUSALS,
  type PendingCommentFailure,
  type PendingCommentStatus,
} from "@/stores/comments/pending-comment-store";

export const SAVE_COMMENT_FAILED = "The comment could not be saved. Try again.";
const COMMENT_UNCONFIRMED = "This comment could not be confirmed.";
/** For a box, whose own button sends the comment again. */
export const CONFIRM_COMMENT_FAILED = `${COMMENT_UNCONFIRMED} Try again.`;
export const SELECT_AGAIN =
  "The page changed. Select the element again. Your text is kept.";
export const GO_BACK_TO_ELEMENT =
  "Go back to the element to send this. Your text is kept.";

function failureText(reason: PendingCommentFailure): string {
  switch (reason) {
    case "unconfirmed":
      return COMMENT_UNCONFIRMED;
    case "FORBIDDEN":
    case "E_EPIC_READ_ONLY":
      return "You can't comment on this task.";
    case "E_COMMENT_ARTIFACT_FULL":
      return "This artifact has no room for more comments.";
    case "E_COMMENT_QUOTE_TOO_LONG":
      return "The selected text is too long. Select less text.";
    case "E_COMMENT_BOARD_STALE":
    case "page-changed":
      return SELECT_AGAIN;
    case "E_COMMENT_BOARD_UNAVAILABLE":
      return relayBlockedNow()
        ? SAVE_COMMENT_FAILED
        : "Connect a computer to save this comment.";
    case "page-unreadable":
      return "The page could not be read. Try again.";
    case "unsent":
    case "not-insertable":
    case "E_INVALID_ARGUMENT":
    case "E_COMMENT_TID_COLLISION":
    case "E_COMMENT_THREAD_ID_TAKEN":
      return SAVE_COMMENT_FAILED;
  }
}

/**
 * What a comment's box says of an error its save ended with. An error's own
 * message can be the transport's, which tells a reader nothing.
 */
export function saveErrorText(error: unknown): string {
  const refusal =
    error instanceof HostRpcError
      ? PENDING_COMMENT_REFUSALS.find((code) => code === error.code)
      : undefined;
  return refusal === undefined ? SAVE_COMMENT_FAILED : failureText(refusal);
}

/** What a comment says about its save, or `null` when it is saved. */
export function pendingCommentText(
  status: PendingCommentStatus | undefined,
): string | null {
  switch (status?.state) {
    case "saving":
      return "Saving";
    case "checking":
      return "Still saving";
    case "saved":
    case undefined:
      return null;
    case "failed":
      return failureText(status.reason);
  }
}

/** What the pin of several comments on one element says of their saves. */
export function mostSeriousStatus(
  statuses: readonly (PendingCommentStatus | undefined)[],
): PendingCommentStatus | undefined {
  return (["failed", "checking", "saving"] as const)
    .map((state) => statuses.find((status) => status?.state === state))
    .find((status) => status !== undefined);
}

/** A pin's accessible name, ending in what a pending comment says. */
export function commentPinLabel(name: string, saveText: string | null): string {
  return saveText === null ? name : `${name}. ${saveText}`;
}

/** Labels and marks a pin drawn into a document's own markup and styles. */
export function markDocumentPin(
  pin: HTMLElement,
  name: string,
  saveText: string | null,
  failed: boolean,
): void {
  pin.setAttribute("aria-label", commentPinLabel(name, saveText));
  if (failed) pin.dataset.failed = "";
  else if (saveText !== null) pin.dataset.saving = saveText;
}
