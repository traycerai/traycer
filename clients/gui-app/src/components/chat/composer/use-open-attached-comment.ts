import { use } from "react";
import { toast } from "sonner";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { useTaskArtifactLookup } from "@/components/chat/use-task-artifact-lookup";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { openAttachedComment } from "@/lib/comments/open-attached-comment";
import {
  attachedCommentRevision,
  withElementTid,
} from "@/stores/comments/attached-comment-revision-store";

/** The open task an attached comment's artifact is in. */
export interface AttachedCommentTask {
  readonly epicId: string;
  /**
   * Closes what covers the artifact, then calls `open`; `null` where nothing
   * covers it.
   */
  readonly uncover: ((open: () => void) => void) | null;
}

/**
 * Opens the artifact of an attached comment at what the comment is on, or says
 * why it can't.
 */
export function useOpenAttachedComment(
  record: CanvasAnnotationRecord,
  { epicId, uncover }: AttachedCommentTask,
): () => void {
  const { annotationId, source } = record;
  const lookUp = useTaskArtifactLookup(epicId, source.artifactId);
  const mobileTarget = use(MobileTileOpenTargetContext);
  return () => {
    const found = lookUp();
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
}

/** What a button that opens it is called; `shown` is what the comment says. */
export function openAttachedCommentLabel(
  { source }: CanvasAnnotationRecord,
  shown: string,
): string {
  return `Open in ${source.artifactTitle || "the artifact"}: ${shown}`;
}
