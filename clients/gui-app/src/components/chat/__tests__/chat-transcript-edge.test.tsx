import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatTranscriptEdge,
  type ChatTranscriptEdges,
  type ChatTranscriptEdgeState,
} from "@/components/chat/chat-transcript-edge";

interface SideCase {
  readonly edge: "above" | "below";
  readonly loadingLabel: string;
  readonly moreLabel: string;
  readonly failedText: string;
}

const SIDES: ReadonlyArray<SideCase> = [
  {
    edge: "above",
    loadingLabel: "Loading earlier messages",
    moreLabel: "Show earlier",
    failedText: "Couldn't load earlier messages",
  },
  {
    edge: "below",
    loadingLabel: "Loading newer messages",
    moreLabel: "Show newer",
    failedText: "Couldn't load newer messages",
  },
];

function makeEdges(
  edge: "above" | "below",
  state: ChatTranscriptEdgeState,
  onRetry: () => void,
  onShowMore: (side: "above" | "below") => void,
): ChatTranscriptEdges {
  return {
    above: edge === "above" ? state : "none",
    below: edge === "below" ? state : "none",
    onRetry,
    onShowMore,
  };
}

function describedText(element: HTMLElement): string | null {
  const id = element.getAttribute("aria-describedby");
  if (id === null) return null;
  return document.getElementById(id)?.textContent ?? null;
}

afterEach(() => {
  cleanup();
});

describe("ChatTranscriptEdge", () => {
  it.each(SIDES)("renders nothing when the $edge edge is none", ({ edge }) => {
    const { container } = render(
      <ChatTranscriptEdge
        edges={makeEdges(edge, "none", vi.fn(), vi.fn())}
        edge={edge}
      />,
    );

    expect(container.firstChild).toBeNull();
  });

  it.each(SIDES)(
    "renders a loading status for the $edge edge",
    ({ edge, loadingLabel }) => {
      render(
        <ChatTranscriptEdge
          edges={makeEdges(edge, "loading", vi.fn(), vi.fn())}
          edge={edge}
        />,
      );

      const container = screen.getByTestId(`chat-transcript-edge-${edge}`);
      expect(container.getAttribute("data-state")).toBe("loading");
      expect(screen.getByRole("status", { name: loadingLabel })).not.toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it.each(SIDES)(
    "renders a show-more button for the $edge paused edge and calls onShowMore",
    ({ edge, moreLabel }) => {
      const onRetry = vi.fn();
      const onShowMore = vi.fn();
      render(
        <ChatTranscriptEdge
          edges={makeEdges(edge, "paused", onRetry, onShowMore)}
          edge={edge}
        />,
      );

      const container = screen.getByTestId(`chat-transcript-edge-${edge}`);
      expect(container.getAttribute("data-state")).toBe("paused");
      const showMoreButton = screen.getByRole("button", { name: moreLabel });
      expect(showMoreButton.className).toContain("pointer-coarse:min-h-[44px]");
      fireEvent.click(showMoreButton);
      expect(onShowMore).toHaveBeenCalledTimes(1);
      expect(onShowMore).toHaveBeenCalledWith(edge);
      expect(onRetry).not.toHaveBeenCalled();
    },
  );

  it.each(SIDES)(
    "renders the error message and retry button for the $edge failed edge",
    ({ edge, failedText }) => {
      const onRetry = vi.fn();
      const onShowMore = vi.fn();
      render(
        <ChatTranscriptEdge
          edges={makeEdges(edge, "failed", onRetry, onShowMore)}
          edge={edge}
        />,
      );

      const container = screen.getByTestId(`chat-transcript-edge-${edge}`);
      expect(container.getAttribute("data-state")).toBe("failed");
      expect(screen.getByText(failedText)).not.toBeNull();
      const retryButton = screen.getByRole("button", { name: "Retry" });
      expect(retryButton.className).toContain("pointer-coarse:min-h-[44px]");
      expect(describedText(retryButton)).toBe(failedText);
      fireEvent.click(retryButton);
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(onShowMore).not.toHaveBeenCalled();
    },
  );

  it("gives each Retry button a distinct description when both edges fail", () => {
    const edges: ChatTranscriptEdges = {
      above: "failed",
      below: "failed",
      onRetry: vi.fn(),
      onShowMore: vi.fn(),
    };
    render(
      <>
        <ChatTranscriptEdge edges={edges} edge="above" />
        <ChatTranscriptEdge edges={edges} edge="below" />
      </>,
    );

    const buttons = screen.getAllByRole("button", { name: "Retry" });
    expect(buttons).toHaveLength(2);
    const [aboveRetry, belowRetry] = buttons;
    expect(aboveRetry.getAttribute("aria-describedby")).not.toBe(
      belowRetry.getAttribute("aria-describedby"),
    );
    expect(describedText(aboveRetry)).toBe("Couldn't load earlier messages");
    expect(describedText(belowRetry)).toBe("Couldn't load newer messages");
  });
});
