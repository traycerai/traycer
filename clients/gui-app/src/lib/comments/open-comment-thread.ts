import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import {
  requestCommentThreadAnchorReveal,
  revealCommentThreadAnchor,
} from "@/lib/comments/comment-editor-registry";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";

export interface CommentsTarget {
  readonly epicId: string;
  /** The artifact the anchor lives in - the scope threads are keyed by. */
  readonly artifactId: string;
  /** The epic view tab whose comments surface should come forward. */
  readonly viewTabId: string;
  /** Whether that tab's task panel is a drawer in front of the task. */
  readonly usesModal: boolean;
}

/** Puts the comments surface on screen, whatever mode the document is in. */
export function openArtifactComments(target: CommentsTarget): void {
  const { epicId, artifactId, viewTabId } = target;
  useCommentThreadsStore.getState().setCurrentArtifact(epicId, artifactId);
  const panels = useLeftPanelStore.getState();
  panels.revealCommentsPanel(viewTabId);
  // The drawer layers over everything the tile shows, a fullscreen board
  // included - the sidebar panel alone is not mounted on a narrow viewport
  // or in side-by-side view, so selecting it without opening the drawer
  // would look like nothing happened.
  if (!target.usesModal) {
    panels.setActivePanelIdAndExpand(viewTabId, "comments");
    return;
  }
  panels.setActivePanelId(viewTabId, "comments");
  useMobileTaskPanelStore.getState().setOpen(viewTabId, true);
}

/**
 * Selects a thread, pings its anchor in the document and puts the comments
 * surface on screen: not every thread has a place in the document, and a pin
 * there shows a number, not the comment.
 */
export function openCommentThread(
  target: CommentsTarget,
  artifactType: EpicNodeKind | undefined,
  threadId: string,
): void {
  const { epicId, artifactId } = target;
  const threads = useCommentThreadsStore.getState();
  threads.setActiveThread(epicId, threadId);
  threads.setFlashThread(epicId, threadId);
  openArtifactComments(target);
  if (
    artifactType === "html" ||
    artifactType === "canvas" ||
    artifactType === "file"
  ) {
    requestCommentThreadAnchorReveal(epicId, artifactId, threadId);
    return;
  }
  revealCommentThreadAnchor(epicId, artifactId, threadId);
}
