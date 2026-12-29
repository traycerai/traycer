import { useMemo, useRef, type ReactNode } from "react";
import { QuoteArea } from "@/components/chat/quote/quote-area";
import {
  QuoteSinkContext,
  type QuoteSink,
} from "@/components/chat/quote/quote-sink-context";
import { clearBrowserSelection } from "@/components/chat/quote/quote-snapshot-into-draft";
import type { QuoteTextSnapshot } from "@/components/chat/quote/append-quote-to-draft";
import { CourierThreadStartMessage } from "@/components/courier/courier-thread-start-message";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";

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
      if (!onQuote(snapshot)) return false;
      clearBrowserSelection();
      return true;
    },
    [onQuote],
  );
  return (
    <>
      <CourierThreadStartMessage
        ref={regionRef}
        message={message}
        className="min-h-0 flex-1 overflow-y-auto"
      />
      <QuoteSinkContext value={() => ({ label: null, place: sink })}>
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
