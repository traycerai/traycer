import { commentDraftOwner } from "@/lib/comments/comment-editor-registry";
import {
  useAnchoredDraftStore,
  yieldOpenDraft,
} from "@/stores/comments/anchored-draft-store";
import {
  isPendingCommentEditable,
  readPendingComment,
  usePendingCommentStore,
} from "@/stores/comments/pending-comment-store";

/**
 * Reopens a comment that is not saved in its box, with its text. The box
 * belongs to a surface showing the artifact now; while there is none, or the
 * task's open draft is kept, the comment stays as it is.
 *
 * It runs in one step from the check to the removal, which ends the comment's
 * sending, so no send can leave with the old ids in between.
 */
export function editPendingComment(
  epicId: string,
  threadId: string,
  scope: "origin" | "any",
): void {
  const entry = readPendingComment(epicId, threadId);
  if (entry === null || !isPendingCommentEditable(entry.status)) return;
  const { draft, status } = entry;
  const owner = commentDraftOwner(epicId, draft.artifactId, draft, scope);
  if (owner === null || !yieldOpenDraft(epicId, false)) return;
  // The page may have moved since the press; the pin has moved with it.
  const pin = document
    .querySelector(
      `[data-tile-instance-id="${owner.tileId}"] [data-comment-pin="${threadId}"]`,
    )
    ?.getBoundingClientRect();
  useAnchoredDraftStore.getState().setDraft(epicId, {
    ...draft,
    tileId: owner.tileId,
    commentCardId: owner.commentCardId,
    draftId: crypto.randomUUID(),
    selectAgain:
      status.state === "failed" &&
      (status.reason === "E_COMMENT_BOARD_STALE" ||
        status.reason === "page-changed"),
    rect:
      pin === undefined
        ? draft.rect
        : { x: pin.x, y: pin.y, width: pin.width, height: pin.height },
  });
  usePendingCommentStore.getState().remove(epicId, threadId);
}
