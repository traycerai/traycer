import { useCallback } from "react";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import {
  openArtifactComments,
  openCommentThread,
} from "@/lib/comments/open-comment-thread";
import { useUsesModalTaskPanel } from "@/stores/tabs/tab-split-mode";

export interface ActivateCommentThreadTarget {
  readonly epicId: string;
  /** The artifact the anchor lives in - the scope threads are keyed by. */
  readonly artifactId: string;
  /** The epic view tab whose comments surface should come forward. */
  readonly viewTabId: string;
  readonly artifactType?: CommentArtifactKind;
}

/**
 * "Bring this thread forward": select it, ping its anchor in the document, and
 * put the comments surface on screen.
 *
 * Which surface that is depends on the viewport, because the two mount the
 * comments panel in different places. A desktop viewport has the left sidebar
 * beside the canvas, so selecting the panel and expanding the sidebar is enough.
 * A narrow viewport has no sidebar mounted at all - the panel lives in the
 * task drawer's Comments tab - so that has to be opened too; selecting the
 * panel alone would write a selection nothing on screen reads, and the tap
 * would look like it did nothing. Both select through the same left-panel
 * store the drawer reads its tab from, so there is one selection either way.
 */
export function useActivateCommentThread(
  target: ActivateCommentThreadTarget,
): (threadId: string) => void {
  const { epicId, artifactId, viewTabId, artifactType } = target;
  const usesModal = useUsesModalTaskPanel(viewTabId);
  return useCallback(
    (threadId: string) =>
      openCommentThread(
        { epicId, artifactId, viewTabId, usesModal },
        artifactType,
        threadId,
      ),
    [epicId, artifactId, viewTabId, usesModal, artifactType],
  );
}

/** Reveal the shared comments sidebar without changing document interaction mode. */
export function useOpenArtifactComments(
  target: ActivateCommentThreadTarget,
): () => void {
  const { epicId, artifactId, viewTabId } = target;
  const usesModal = useUsesModalTaskPanel(viewTabId);
  return useCallback(
    () => openArtifactComments({ epicId, artifactId, viewTabId, usesModal }),
    [epicId, artifactId, viewTabId, usesModal],
  );
}
