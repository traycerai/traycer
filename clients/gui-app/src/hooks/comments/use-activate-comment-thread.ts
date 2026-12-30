import { useCallback } from "react";
import type { CommentThreadPlace } from "@/lib/comments/comment-editor-registry";
import {
  openArtifactComments,
  openCommentThread,
} from "@/lib/comments/open-comment-thread";
import { useUsesModalTaskPanel } from "@/stores/tabs/tab-split-mode";

/**
 * "Bring this thread forward", for a pin or a mark in the tile that `target`
 * names: select it, ping its anchor in the document, and put the comments
 * surface on screen.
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
  target: CommentThreadPlace,
): (threadId: string) => void {
  const { epicId, artifactId, viewTabId, tileInstanceId } = target;
  const usesModal = useUsesModalTaskPanel(viewTabId);
  return useCallback(
    (threadId: string) =>
      openCommentThread(
        { epicId, artifactId, viewTabId, tileInstanceId, usesModal },
        threadId,
      ),
    [epicId, artifactId, viewTabId, tileInstanceId, usesModal],
  );
}

/** Reveal the shared comments sidebar without changing document interaction mode. */
export function useOpenArtifactComments(
  target: CommentThreadPlace,
): () => void {
  const { epicId, artifactId, viewTabId, tileInstanceId } = target;
  const usesModal = useUsesModalTaskPanel(viewTabId);
  return useCallback(
    () =>
      openArtifactComments({
        epicId,
        artifactId,
        viewTabId,
        tileInstanceId,
        usesModal,
      }),
    [epicId, artifactId, viewTabId, tileInstanceId, usesModal],
  );
}
