import { use, useRef, useState } from "react";
import { toast } from "sonner";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  askForTaskArtifact,
  wholeListTaskArtifact,
  type TaskArtifactAnswer,
} from "@/components/chat/use-task-artifact-lookup";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { startAttachedCommentLookUp } from "@/lib/comments/comment-editor-registry";
import { openAttachedComment } from "@/lib/comments/open-attached-comment";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  attachedCommentRevision,
  withElementTid,
} from "@/stores/comments/attached-comment-revision-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/** The open task an attached comment's artifact is in. */
export interface AttachedCommentTask {
  readonly epicId: string;
  /**
   * Closes what covers the artifact, then calls `open`; `null` where nothing
   * covers it.
   */
  readonly uncover: ((open: () => void) => void) | null;
}

/** How long a press may wait before its button shows that it does. */
const SHOW_WAIT_AFTER_MS = 300;

/**
 * Opens the artifact of an attached comment at what the comment is on, or says
 * why it can't. Nothing is looked up before the press, which waits for its
 * answer where the task is read through the index lane.
 */
export function useOpenAttachedComment(
  record: CanvasAnnotationRecord,
  { epicId, uncover }: AttachedCommentTask,
): { readonly open: () => void; readonly isWaiting: boolean } {
  const { annotationId, source } = record;
  const mobileTarget = use(MobileTileOpenTargetContext);
  const [isWaiting, setIsWaiting] = useState(false);
  const waitingFor = useRef<AbortSignal | null>(null);
  const show = (found: TaskArtifactAnswer): void => {
    if (found.kind !== "live") {
      toast.error(found.notice);
      return;
    }
    const open = () =>
      openAttachedComment(
        { epicId, mobileTarget, ...found },
        {
          boardPath: source.boardPath,
          element: withElementTid(record).elements.at(0) ?? null,
          servedSha256: attachedCommentRevision(annotationId),
        },
      );
    if (uncover === null) open();
    else uncover(open);
  };
  const open = (): void => {
    const session = getEpicSessionController().readArtifactIndexSession(epicId);
    const viewTabId = useEpicCanvasStore.getState().resolveTabIdForEpic(epicId);
    if (session === null || viewTabId === null) {
      show(wholeListTaskArtifact(epicId, source.artifactId));
      return;
    }
    const { signal, finish } = startAttachedCommentLookUp(epicId, viewTabId);
    waitingFor.current = signal;
    const showWait = window.setTimeout(
      () => setIsWaiting(true),
      SHOW_WAIT_AFTER_MS,
    );
    void askForTaskArtifact(session, epicId, source.artifactId, signal).then(
      (found) => {
        window.clearTimeout(showWait);
        // A second press on this button waits on.
        if (waitingFor.current === signal) setIsWaiting(false);
        if (signal.aborted) return;
        finish();
        show(found);
      },
    );
  };
  return { open, isWaiting };
}

/** What a button that opens it is called; `shown` is what the comment says. */
export function openAttachedCommentLabel(
  { source }: CanvasAnnotationRecord,
  shown: string,
): string {
  return `Open in ${source.artifactTitle || "the artifact"}: ${shown}`;
}
