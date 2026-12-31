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
  useAnchoredDraftStore.getState().setDraft(epicId, {
    ...draft,
    tileId: owner.tileId,
    commentCardId: owner.commentCardId,
    draftId: crypto.randomUUID(),
    elementLost:
      status.state === "failed" &&
      (status.reason === "E_COMMENT_BOARD_STALE" ||
        status.reason === "page-changed")
        ? "save"
        : undefined,
  });
  usePendingCommentStore.getState().remove(epicId, threadId);
}
