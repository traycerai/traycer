import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommGraphNotice } from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-notice";

/** The notice's line while `asked` is where the person wants to be. */
function noticeFor(
  held: CommGraphHeldFeed,
  asked: CommGraphTimeCursor | null,
): string {
  useCommGraphTimelineStore.getState().setCursor(EPIC, asked);
  render(<CommGraphNotice epicId={EPIC} held={held} />);
  return screen.getByRole("status").textContent;
}

afterEach(() => {
  cleanup();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

describe("CommGraphNotice", () => {
  it.each([
    {
      what: "a time",
      asked: {
        timestamp: new Date(2024, 0, 1, 14, 32, 45).getTime(),
        hostId: "host-a",
        id: 1,
      },
      text: "Loading messages around 14:32",
    },
    {
      what: "the first message",
      asked: COMM_GRAPH_FIRST_POSITION,
      text: "Loading the first messages",
    },
    { what: "live", asked: null, text: "Loading messages" },
  ])("says it is loading $what", ({ asked, text }) => {
    expect(noticeFor(heldFeedOf({ state: "loading" }), asked)).toBe(text);
  });

  it.each([
    {
      state: "unavailable" as const,
      text: "Messages can't be loaded right now.",
    },
    {
      state: "unsupported" as const,
      text: "This computer needs an update to show the messages.",
    },
    { state: "ready" as const, text: "" },
  ])("says why while $state", ({ state, text }) => {
    expect(noticeFor(heldFeedOf({ state }), null)).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says it is loading a place a ready feed has yet to draw", () => {
    const drawn = {
      timestamp: new Date(2024, 0, 1, 9, 5).getTime(),
      hostId: "host-a",
      id: 1,
    };
    const next = {
      timestamp: new Date(2024, 0, 1, 14, 32).getTime(),
      hostId: "host-a",
      id: 2,
    };
    const held = heldFeedOf({ position: drawn });
    expect(noticeFor(held, next)).toBe("Loading messages around 14:32");

    cleanup();
    expect(noticeFor({ ...held, position: next }, next)).toBe("");
  });

  it("offers to try again after a failure", () => {
    const retry = vi.fn();
    noticeFor(heldFeedOf({ state: "failed", retry }), null);
    expect(screen.getByText("Messages couldn't be loaded.")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(retry).toHaveBeenCalledOnce();
  });
});
