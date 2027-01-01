import { use, useCallback, useLayoutEffect, useRef, useState } from "react";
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

/**
 * What a press can be made in that the person can close: a dialog over the task,
 * or the open list in a message box. The press goes with it.
 */
export interface AttachedCommentCover {
  /** Read at the press ({@link useShownSignal}). */
  readonly shown: () => AbortSignal;
  /** Gets it out of the artifact's way, then calls `next`. */
  readonly close: (next: () => void) => void;
}

/** The open task an attached comment's artifact is in. */
export interface AttachedCommentTask {
  readonly epicId: string;
  /** What the press is made in, the innermost first. */
  readonly covers: ReadonlyArray<AttachedCommentCover>;
}

/**
 * Reads the signal of what a dialog or list shows now. It aborts as that starts
 * to close, which is `null`, and as it shows something else.
 */
export function useShownSignal(shown: unknown): () => AbortSignal {
  const current = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    if (shown === null) return;
    const ends = new AbortController();
    current.current = ends.signal;
    return () => ends.abort();
  }, [shown]);
  return useCallback(() => current.current ?? AbortSignal.abort(), []);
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
  { epicId, covers }: AttachedCommentTask,
): { readonly open: () => void; readonly isWaiting: boolean } {
  const { annotationId, source } = record;
  const mobileTarget = use(MobileTileOpenTargetContext);
  const [isWaiting, setIsWaiting] = useState(false);
  const waitingFor = useRef<AbortSignal | null>(null);
  const open = (): void => {
    const within = covers.map(({ shown, close }) => ({
      signal: shown(),
      close,
    }));
    if (within.some(({ signal }) => signal.aborted)) return;
    const show = (found: TaskArtifactAnswer): void => {
      if (found.kind !== "live") {
        toast.error(found.notice);
        return;
      }
      const openIt = (): void =>
        openAttachedComment(
          { epicId, mobileTarget, ...found },
          {
            boardPath: source.boardPath,
            element: withElementTid(record).elements.at(0) ?? null,
            servedSha256: attachedCommentRevision(annotationId),
          },
        );
      // Each closes before the one under it, and the artifact opens last.
      within.reduceRight<() => void>(
        (next, { signal, close }) =>
          () => {
            if (!signal.aborted) close(next);
          },
        openIt,
      )();
    };
    const { artifactId } = source;
    const session = getEpicSessionController().readArtifactIndexSession(epicId);
    const viewTabId = useEpicCanvasStore.getState().resolveTabIdForEpic(epicId);
    if (session === null || viewTabId === null) {
      show(wholeListTaskArtifact(epicId, artifactId));
      return;
    }
    const { signal, finish } = startAttachedCommentLookUp(
      { epicId, viewTabId, artifactId, annotationId },
      within.map((cover) => cover.signal),
    );
    waitingFor.current = signal;
    const showWait = window.setTimeout(
      () => setIsWaiting(true),
      SHOW_WAIT_AFTER_MS,
    );
    void askForTaskArtifact(session, epicId, artifactId, signal).then(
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
