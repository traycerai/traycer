import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import type { ChatDockLineSection } from "@/components/chat/chat-dock-compact-context";
import {
  ChatDockLineSegment,
  ChatDockPhoneChip,
} from "@/components/chat/chat-dock-compact-strip";
import { TooltipProvider } from "@/components/ui/tooltip";

function makeSection(words: ReactNode): ChatDockLineSection {
  return {
    key: "requests",
    testId: "chat-dock-requests-chip",
    segmentId: null,
    icon: <span data-testid="requests-dot" aria-hidden />,
    name: "Needs you",
    text: "3",
    words,
    tone: "attention",
    working: false,
    lineDeltas: null,
    awake: false,
    label: "3 need you: 3 Questions",
    detail: "3 Questions",
    open: false,
    controls: null,
    pulseToken: null,
    toggle: () => undefined,
  };
}

function renderWithTooltip(node: ReactNode) {
  return render(<TooltipProvider>{node}</TooltipProvider>);
}

afterEach(cleanup);

describe("ChatDockLineSegment and ChatDockPhoneChip words", () => {
  it("prints section.words and no count when wordsShown is true and words are present", () => {
    renderWithTooltip(
      <ChatDockLineSegment
        section={makeSection(<span data-segment-words="">3 need you</span>)}
        wordsShown
      />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.getAttribute("aria-label")).toBe("3 need you: 3 Questions");
    expect(chip.querySelector("[data-segment-words]")?.textContent).toBe(
      "3 need you",
    );
    expect(chip.querySelector("[data-chip-count]")).toBeNull();
  });

  it("prints the count and no words when wordsShown is false", () => {
    renderWithTooltip(
      <ChatDockLineSegment
        section={makeSection(<span data-segment-words="">3 need you</span>)}
        wordsShown={false}
      />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.querySelector("[data-segment-words]")).toBeNull();
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("3");
  });

  it("prints the count when wordsShown is true but section.words is null", () => {
    renderWithTooltip(
      <ChatDockLineSegment section={makeSection(null)} wordsShown />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.querySelector("[data-segment-words]")).toBeNull();
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("3");
  });

  it("ChatDockPhoneChip ignores section.words and always prints the count", () => {
    renderWithTooltip(
      <ChatDockPhoneChip
        sections={[makeSection(<span data-segment-words="">3 need you</span>)]}
      />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.querySelector("[data-segment-words]")).toBeNull();
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("3");
  });
});
