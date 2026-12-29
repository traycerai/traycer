import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef } from "react";

import { TooltipProvider } from "@/components/ui/tooltip";

import { QuoteArea } from "../quote-area";
import { chatQuoteDestination, QuoteSinkContext } from "../quote-sink-context";
import { NATIVE_QUOTE_REQUEST_EVENT } from "../use-native-quote-request";
import { selectForQuote, selectToQuote } from "./quote-gesture";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A real `QuoteArea` over a transcript; `place` stands in for the chat's own
 *  destination when a case needs to decide the placement. */
function QuoteHarness(props: {
  readonly enabled: boolean;
  readonly place: (() => boolean) | null;
  readonly onQuoted: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { place } = props;
  return (
    <TooltipProvider>
      <QuoteSinkContext
        value={
          place === null ? chatQuoteDestination : () => ({ label: null, place })
        }
      >
        <div ref={containerRef} data-testid="transcript">
          <div data-quotable="true">
            <p>Quotable assistant text.</p>
          </div>
        </div>
        <QuoteArea
          epicId="epic-1"
          chatId="task-1"
          containerRef={containerRef}
          active={props.enabled}
          bottomOverlayInsetPx={0}
          onQuoted={props.onQuoted}
        />
      </QuoteSinkContext>
    </TooltipProvider>
  );
}

function toggleHarness(enabled: boolean) {
  return (
    <QuoteHarness enabled={enabled} place={null} onQuoted={() => undefined} />
  );
}

function quoteButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Quote" });
}

function paragraph(): HTMLElement {
  return screen.getByText("Quotable assistant text.");
}

function dragSelectParagraph(): void {
  selectToQuote(paragraph(), screen.getByTestId("transcript"));
}

describe("quote selection - stale snapshot across the setting toggle", () => {
  it("off -> collapse selection -> on does not resurface the popover", () => {
    const { rerender } = render(toggleHarness(true));
    dragSelectParagraph();
    expect(quoteButton()).not.toBeNull();

    // Toggle OFF: the affordance disappears immediately.
    rerender(toggleHarness(false));
    expect(quoteButton()).toBeNull();

    // Mutate the selection while disabled (no selectionchange listener runs).
    window.getSelection()?.removeAllRanges();

    // Toggle back ON: the snapshot is stale, so the popover must NOT reappear.
    // rerender flushes the popover's layout-effect reposition, whose liveness
    // guard dismisses synchronously before paint.
    rerender(toggleHarness(true));
    expect(quoteButton()).toBeNull();
  });

  it("off -> keep the selection -> on still shows the popover", () => {
    const { rerender } = render(toggleHarness(true));
    dragSelectParagraph();
    expect(quoteButton()).not.toBeNull();

    rerender(toggleHarness(false));
    expect(quoteButton()).toBeNull();

    // Selection is left intact this time.
    rerender(toggleHarness(true));
    expect(quoteButton()).not.toBeNull();
  });
});

describe("quote selection - refused placement", () => {
  it("keeps the Quote button and reports nothing quoted when the button's placement is refused", () => {
    const place = vi.fn(() => false);
    const onQuoted = vi.fn();
    render(<QuoteHarness enabled place={place} onQuoted={onQuoted} />);
    dragSelectParagraph();

    fireEvent.click(screen.getByRole("button", { name: "Quote" }));

    expect(place).toHaveBeenCalledTimes(1);
    expect(onQuoted).not.toHaveBeenCalled();
    expect(quoteButton()).not.toBeNull();
  });

  it("reports nothing quoted when the native menu's placement is refused", () => {
    const place = vi.fn(() => false);
    const onQuoted = vi.fn();
    render(<QuoteHarness enabled place={place} onQuoted={onQuoted} />);
    selectForQuote(paragraph(), screen.getByTestId("transcript"));

    act(() => {
      window.dispatchEvent(new Event(NATIVE_QUOTE_REQUEST_EVENT));
    });

    expect(place).toHaveBeenCalledTimes(1);
    expect(onQuoted).not.toHaveBeenCalled();
  });
});
