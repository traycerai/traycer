import type { ReactNode } from "react";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  openAttachedCommentLabel,
  useOpenAttachedComment,
  type AttachedCommentTask,
} from "@/components/chat/composer/use-open-attached-comment";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { useTextButton } from "@/components/chat/use-text-button";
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
  /** Whether what it shows is part of a sent message's text. */
  readonly inText: boolean;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const { open, isWaiting } = useOpenAttachedComment(props.record, props.task);
  const press = useClickNotDrag(open);
  const textPress = useTextButton(open);
  const shared = {
    "aria-label": openAttachedCommentLabel(props.record, props.name),
    "aria-busy": isWaiting || undefined,
    className: cn(
      props.className,
      "relative cursor-pointer rounded-md pe-1 hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      isWaiting && "cursor-progress [&>:not(:last-child)]:opacity-50",
    ),
  };
  const contents = (
    <>
      {props.children}
      {isWaiting ? (
        // Over the words, so that the message keeps its size.
        <AgentSpinningDots
          className="absolute end-1.5 top-1/2 -translate-y-1/2 select-none"
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </>
  );
  return props.inText ? (
    <span
      {...shared}
      {...textPress}
      role="button"
      tabIndex={0}
      className={cn(
        shared.className,
        "select-text [-webkit-touch-callout:default]",
      )}
    >
      {contents}
    </span>
  ) : (
    <button type="button" {...shared} {...press}>
      {contents}
    </button>
  );
}
