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

const OTHER_SECTION: ChatDockLineSection = {
  key: "filesChanged",
  testId: "chat-dock-chip-filesChanged",
  segmentId: null,
  icon: <span aria-hidden />,
  name: "Files changed",
  text: "4",
  words: null,
  tone: "default",
  working: false,
  lineDeltas: null,
  awake: false,
  label: "4 changed files",
  detail: "4 files",
  open: false,
  controls: null,
  pulseToken: null,
  toggle: () => undefined,
};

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

  it("ChatDockPhoneChip prints top section words and +N with no count when wordsShown is true", () => {
    renderWithTooltip(
      <ChatDockPhoneChip
        sections={[
          makeSection(<span data-segment-words="">3 need you</span>),
          OTHER_SECTION,
        ]}
        wordsShown
      />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.getAttribute("aria-label")).toBe(
      "3 need you: 3 Questions; also Files changed",
    );
    expect(chip.querySelector("[data-segment-words]")?.textContent).toBe(
      "3 need you",
    );
    expect(chip.querySelector("[data-chip-more]")?.textContent).toBe("+1");
    expect(chip.querySelector("[data-chip-count]")).toBeNull();
  });

  it("ChatDockPhoneChip prints count and +N with unchanged aria-label when wordsShown is false", () => {
    renderWithTooltip(
      <ChatDockPhoneChip
        sections={[
          makeSection(<span data-segment-words="">3 need you</span>),
          OTHER_SECTION,
        ]}
        wordsShown={false}
      />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.getAttribute("aria-label")).toBe(
      "3 need you: 3 Questions; also Files changed",
    );
    expect(chip.querySelector("[data-segment-words]")).toBeNull();
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("3");
    expect(chip.querySelector("[data-chip-more]")?.textContent).toBe("+1");
  });

  it("ChatDockPhoneChip prints count when wordsShown is true but top section has no words", () => {
    renderWithTooltip(
      <ChatDockPhoneChip
        sections={[makeSection(null), OTHER_SECTION]}
        wordsShown
      />,
    );

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.querySelector("[data-segment-words]")).toBeNull();
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("3");
    expect(chip.querySelector("[data-chip-more]")?.textContent).toBe("+1");
  });
});
