import { useMemo, useRef, type ReactNode } from "react";
import { QuoteArea } from "@/components/chat/quote/quote-area";
import {
  QuoteSinkContext,
  type QuoteSink,
} from "@/components/chat/quote/quote-sink-context";
import { clearBrowserSelection } from "@/components/chat/quote/quote-snapshot-into-draft";
import type { QuoteTextSnapshot } from "@/components/chat/quote/append-quote-to-draft";
import { TextSegment } from "@/components/chat/segments/text-segment";
import {
  COURIER_PERSON_BUBBLE_WIDTH,
  COURIER_PERSON_FILL,
  CourierBotBubble,
} from "@/components/courier/courier-cards";
import type { ThreadStartMessage } from "@/lib/bots-in-tasks/start-thread";
import { cn } from "@/lib/utils";

/**
 * The message a new thread starts from, over the draft's box and scrolling on
 * its own when it is long. Selecting any of it offers to quote it, as in the
 * conversation it is from.
 */
export function CourierThreadDraftMessage(props: {
  readonly epicId: string;
  readonly draftId: string;
  readonly message: ThreadStartMessage;
  /** Whether a quote can be put in the box now. */
  readonly active: boolean;
  /** Puts a quote in the box; `false` when the box cannot take it yet. */
  readonly onQuote: (quote: QuoteTextSnapshot) => boolean;
}): ReactNode {
  const { epicId, draftId, message, active, onQuote } = props;
  const regionRef = useRef<HTMLElement | null>(null);
  const sink = useMemo<QuoteSink>(
    () => (_chat, snapshot) => {
      if (onQuote(snapshot)) clearBrowserSelection();
    },
    [onQuote],
  );
  return (
    <>
      <section
        ref={regionRef}
        aria-label="Message this thread starts from"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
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
      <QuoteSinkContext value={sink}>
        <QuoteArea
          epicId={epicId}
          chatId={draftId}
          containerRef={regionRef}
          active={active}
          bottomOverlayInsetPx={0}
          onQuoted={NOOP}
        />
      </QuoteSinkContext>
    </>
  );
}

const NOOP = (): void => undefined;
