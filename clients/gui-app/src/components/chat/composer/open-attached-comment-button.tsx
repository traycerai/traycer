import { use, type ReactNode } from "react";
import { toast } from "sonner";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { useTaskArtifactLookup } from "@/components/chat/use-task-artifact-lookup";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { openAttachedComment } from "@/lib/comments/open-attached-comment";
import { cn } from "@/lib/utils";
import {
  attachedCommentRevision,
  withElementTid,
} from "@/stores/comments/attached-comment-revision-store";

/** The open task an attached comment's artifact is in. */
export interface AttachedCommentTask {
  readonly epicId: string;
  /** Called before the artifact opens; `null` where nothing covers it. */
  readonly onOpen: (() => void) | null;
}

/**
 * What an attached comment shows, as the button that opens the artifact at what
 * the comment is on. The press takes no focus, so the person can type on.
 */
export function OpenAttachedCommentButton(props: {
  readonly record: CanvasAnnotationRecord;
  readonly task: AttachedCommentTask;
  /** What the button shows, for a person who cannot see it. */
  readonly name: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const { epicId, onOpen } = props.task;
  const { annotationId, source } = props.record;
  const lookUp = useTaskArtifactLookup(epicId, source.artifactId);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const press = useClickNotDrag(() => {
    const found = lookUp();
    if (found.kind !== "live") {
      toast.error(found.notice);
      return;
    }
    onOpen?.();
    openAttachedComment(
      { epicId, mobileTarget, ...found },
      {
        boardPath: source.boardPath,
        element: withElementTid(props.record).elements.at(0) ?? null,
        servedSha256: attachedCommentRevision(annotationId),
      },
    );
  });
  return (
    <button
      type="button"
      aria-label={`Open in ${source.artifactTitle || "the artifact"}: ${props.name}`}
      className={cn(
        props.className,
        "cursor-pointer rounded-md pe-1 hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      )}
      {...press}
    >
      {props.children}
    </button>
  );
}
