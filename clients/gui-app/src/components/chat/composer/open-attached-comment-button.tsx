import type { ReactNode } from "react";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  openAttachedCommentLabel,
  useOpenAttachedComment,
  type AttachedCommentTask,
} from "@/components/chat/composer/use-open-attached-comment";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { cn } from "@/lib/utils";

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
  const press = useClickNotDrag(
    useOpenAttachedComment(props.record, props.task),
  );
  return (
    <button
      type="button"
      aria-label={openAttachedCommentLabel(props.record, props.name)}
      // A sent comment's words belong to its message.
      data-find-include="true"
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
