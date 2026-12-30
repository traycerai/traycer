import type { ReactNode, Ref } from "react";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import { TextSegment } from "@/components/chat/segments/text-segment";
import {
  COURIER_DOTS_INSET,
  COURIER_PERSON_BUBBLE_WIDTH,
  COURIER_PERSON_FILL,
  CourierBotBubble,
} from "@/components/courier/courier-cards";
import { cn } from "@/lib/utils";

/** The message a thread starts from, as a bubble whose text can be quoted. */
export function CourierThreadStartMessage(props: {
  readonly ref: Ref<HTMLElement> | null;
  readonly message: ThreadStartMessage;
  readonly className: string;
}): ReactNode {
  const { ref, message, className } = props;
  return (
    <section
      ref={ref}
      aria-label="Message this thread starts from"
      className={cn(
        "flex flex-col",
        // In line with the person's own messages in the thread below it.
        message.from === "person" && COURIER_DOTS_INSET,
        className,
      )}
    >
      {message.from === "bot" ? (
        <CourierBotBubble
          ref={null}
          focusable={false}
          pointerBubbles
          fills={false}
        >
          <TextSegment
            findUnitId={null}
            markdown={message.text}
            isStreaming={false}
            nextStepActions={null}
          />
        </CourierBotBubble>
      ) : (
        <div
          data-quotable="true"
          className={cn(
            "w-fit self-end rounded-4xl px-4 py-3 text-ui leading-normal whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
            COURIER_PERSON_BUBBLE_WIDTH,
            COURIER_PERSON_FILL,
          )}
        >
          {message.text}
        </div>
      )}
    </section>
  );
}
