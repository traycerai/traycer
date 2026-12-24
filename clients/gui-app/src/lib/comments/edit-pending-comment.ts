import { commentDraftOwner } from "@/lib/comments/comment-editor-registry";
import {
  useAnchoredDraftStore,
  yieldOpenDraft,
} from "@/stores/comments/anchored-draft-store";
import {
  usePendingCommentStore,
  type PendingComment,
} from "@/stores/comments/pending-comment-store";

/**
 * Reopens a refused comment in its box, with its text. The box belongs to a
 * surface showing the artifact now; while there is none, or the task's open
 * draft is kept, the refused comment stays as it is.
 */
export function editPendingComment({ request, draft }: PendingComment): void {
  const { epicId, artifactId, ids } = request;
  const owner = commentDraftOwner(epicId, artifactId, draft);
  if (owner === null || !yieldOpenDraft(epicId, false)) return;
  // The page may have moved since the press; the pin has moved with it.
  const pin = document
    .querySelector(`[data-comment-pin="${ids.threadId}"]`)
    ?.getBoundingClientRect();
  useAnchoredDraftStore.getState().setDraft(epicId, {
    ...draft,
    tileId: owner.tileId,
    commentCardId: owner.commentCardId,
    draftId: crypto.randomUUID(),
    rect:
      pin === undefined
        ? draft.rect
        : { x: pin.x, y: pin.y, width: pin.width, height: pin.height },
  });
  usePendingCommentStore.getState().remove(epicId, ids.threadId);
}
