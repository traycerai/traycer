import type { ReactNode } from "react";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  openAttachedCommentLabel,
  useOpenAttachedComment,
  type AttachedCommentTask,
} from "@/components/chat/composer/use-open-attached-comment";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
  const { open, isWaiting } = useOpenAttachedComment(props.record, props.task);
  const press = useClickNotDrag(open);
  return (
    <button
      type="button"
      aria-label={openAttachedCommentLabel(props.record, props.name)}
      aria-busy={isWaiting || undefined}
      // A sent comment's words belong to its message.
      data-find-include="true"
      className={cn(
        props.className,
        "relative cursor-pointer rounded-md pe-1 hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        isWaiting && "cursor-progress [&>:not(:last-child)]:opacity-50",
      )}
      {...press}
    >
      {props.children}
      {isWaiting ? (
        // Over the words, so that the message keeps its size.
        <AgentSpinningDots
          className="absolute end-1.5 top-1/2 -translate-y-1/2"
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </button>
  );
}
