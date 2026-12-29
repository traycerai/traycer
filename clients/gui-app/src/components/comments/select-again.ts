import { useEffect, useEffectEvent, useRef } from "react";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import type { CommentedSurface, CommentedWhere } from "./commented-surface";

/**
 * Whether the reader has the page of a comment's element in front of them, and
 * that page has told what became of it. Only then may the next element they
 * pick take the comment's words: from anywhere else, or in doubt, they go back
 * to it first, and a pick is asked about as any other.
 */
export function isAtElement(where: CommentedWhere): boolean {
  if (typeof where === "string")
    return where === "page-changed" || where === "not-found";
  return where.asPressed !== true;
}

/**
 * Asks for a new pick while the page in front has changed and cannot tell the
 * element from another, and no longer once the reader leaves it. A comment
 * being saved, or saved with its answer lost, must not be saved again on
 * another element.
 */
export function useSelectAgain(
  epicId: string,
  draft: AnchoredCommentDraft | null,
  surface: CommentedSurface,
): void {
  const draftId = draft?.draftId;
  const submitting = draft?.submitting;
  const submission = draft?.submission;
  const seen = useRef<{
    readonly draftId: string;
    readonly isChanged: boolean;
    readonly wasThere: boolean;
  } | null>(null);
  // Read from the store: the page can tell of itself between the press that
  // saves a comment and the render that tells of that.
  const follow = useEffectEvent((): void => {
    const { byEpicId, updateDraft } = useAnchoredDraftStore.getState();
    const current = byEpicId[epicId];
    if (current === undefined || current.draftId !== draftId) return;
    const where = surface.locate(current);
    const before = seen.current?.draftId === draftId ? seen.current : null;
    const isChanged = where === "page-changed";
    // One reopened from elsewhere, to be selected again, keeps asking until its
    // reader has been at the element. "not-shown" is no sign of having left: an
    // html page says so for a moment each time its view is renewed.
    const wasThere = before?.wasThere === true || isAtElement(where);
    seen.current = { draftId, isChanged, wasThere };
    const hasLeft = wasThere && where === "another-page";
    const asked = current.selectAgain === true;
    let asks = asked;
    if (isChanged)
      asks = current.submitting !== true && current.submission === undefined;
    else if (before?.isChanged === true || hasLeft) asks = false;
    if (asks !== asked) updateDraft(epicId, draftId, { selectAgain: asks });
  });
  useEffect(() => {
    follow();
    return surface.onMove(() => follow());
  }, [surface, draftId, submitting, submission]);
}
