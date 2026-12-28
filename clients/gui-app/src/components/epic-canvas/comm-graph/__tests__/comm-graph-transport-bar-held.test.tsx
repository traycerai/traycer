/** The transport bar over a part of a task's messages. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  numberedMessage,
  numberedMessages,
} from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import { CommGraphTransportBar } from "@/components/epic-canvas/comm-graph/comm-graph-transport-bar";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-bar-held";

function at(id: number) {
  return commGraphCursorForEvent(numberedMessage(id));
}

function asked() {
  return readCommGraphTimelineEpicState(EPIC).cursor;
}

function ask(id: number): void {
  act(() => {
    useCommGraphTimelineStore.getState().setCursor(EPIC, at(id));
  });
}

function mountBar(held: CommGraphHeldFeed) {
  const view = render(<CommGraphTransportBar epicId={EPIC} held={held} />);
  return {
    show: (next: CommGraphHeldFeed) =>
      view.rerender(<CommGraphTransportBar epicId={EPIC} held={next} />),
  };
}

const track = () => screen.getByTestId("comm-graph-transport-track");
const playhead = () => screen.getByTestId("comm-graph-transport-playhead");
const marker = (id: number) =>
  screen.getByTestId(`comm-graph-transport-marker-host-a:${String(id)}`);
const markerIds = () =>
  screen
    .getAllByTestId(/^comm-graph-transport-marker-host-a:/u)
    .map((tick) => tick.dataset.testid);
const testIdsOf = (from: number, to: number) =>
  numberedMessages(from, to).map(
    ({ id }) => `comm-graph-transport-marker-host-a:${String(id)}`,
  );
const earlier = () =>
  screen.queryByRole("button", { name: "Earlier messages" });
const later = () => screen.queryByRole("button", { name: "Later messages" });
const shownTime = () =>
  screen.queryByTestId("comm-graph-transport-cursor-time");

function clock(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(timestamp);
}

beforeEach(() => {
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

describe("a drag on the transport bar", () => {
  /**
   * jsdom lays nothing out: a track that gives up 10px of the bar to each letter
   * of the live button's longest label.
   */
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 510 - 10 * longestLiveLabel(), 24),
    );
  });

  function longestLiveLabel(): number {
    const texts = document.createTreeWalker(
      screen.getByTestId("comm-graph-transport-follow-live"),
      NodeFilter.SHOW_TEXT,
    );
    let longest = 0;
    while (texts.nextNode() !== null) {
      longest = Math.max(longest, texts.currentNode.textContent?.length ?? 0);
    }
    return longest;
  }

  /** Just past tick `index` of ten, on the 400px the track has once detached. */
  const pastTick = (index: number) => (index / 9) * 400 + 1;

  it("seeks to the last held message at the right edge while the whole feed catches up", () => {
    mountBar(
      heldFeedOf({
        events: numberedMessages(1, 10),
        wholeSnapshot: { isComplete: false, isWhole: false },
      }),
    );
    ask(5);

    fireEvent.pointerDown(track(), { pointerId: 1, clientX: pastTick(9) });

    expect(asked()).toEqual(at(10));
  });

  it("keeps the marks and places it began on while pages come and go", () => {
    const bar = mountBar(
      heldFeedOf({
        events: numberedMessages(11, 20),
        older: "more",
        newer: "more",
      }),
    );
    // Pressed while live, near the right edge, where a narrower track would put
    // another message under the same pointer.
    fireEvent.pointerDown(track(), { pointerId: 1, clientX: pastTick(7) });
    expect(asked()).toEqual(at(18));
    fireEvent.pointerMove(track(), { pointerId: 1, clientX: pastTick(7) });
    expect(asked()).toEqual(at(18));

    // An older page lands and the newest one goes.
    bar.show(heldFeedOf({ events: numberedMessages(1, 15), newer: "more" }));

    expect(markerIds()).toEqual(testIdsOf(11, 20));
    fireEvent.pointerMove(track(), { pointerId: 1, clientX: pastTick(3) });
    expect(asked()).toEqual(at(14));

    fireEvent.pointerUp(track(), { pointerId: 1 });

    expect(markerIds()).toEqual(testIdsOf(1, 15));
    expect(earlier()).toBeNull();
  });
});

describe("the ends of the held messages", () => {
  it.each([
    { older: "end" as const, newer: "end" as const },
    { older: "more" as const, newer: "end" as const },
    { older: "end" as const, newer: "more" as const },
  ])(
    "are marked only where more exist: older $older, newer $newer",
    ({ older, newer }) => {
      mountBar(heldFeedOf({ events: numberedMessages(1, 3), older, newer }));

      expect(earlier() !== null).toBe(older === "more");
      expect(later() !== null).toBe(newer === "more");
    },
  );

  const middle = heldFeedOf({
    events: numberedMessages(4, 6),
    older: "more",
    newer: "more",
  });

  it.each([
    { name: "Earlier messages", key: "Home", to: COMM_GRAPH_FIRST_POSITION },
    { name: "Later messages", key: "End", to: null },
  ])("go on by the $name mark and by $key", ({ name, key, to }) => {
    mountBar(middle);
    ask(5);
    fireEvent.click(screen.getByRole("button", { name }));
    expect(asked()).toEqual(to);

    ask(5);
    fireEvent.keyDown(track(), { key });
    expect(asked()).toEqual(to);
  });

  it("say nothing of an empty log while nothing has been read", () => {
    mountBar(heldFeedOf({ state: "loading", older: "more", newer: "more" }));

    expect(screen.queryByTestId("comm-graph-transport-empty")).toBeNull();
    expect(earlier()).toBeNull();
    expect(later()).toBeNull();
  });

  it("call a log empty only once the feed was opened", () => {
    // Both ends read as reached before the feed was opened.
    const bar = mountBar(heldFeedOf({ state: "loading", opened: false }));
    const label = () => screen.queryByText("No events yet");
    expect(label()).toBeNull();

    bar.show(heldFeedOf({ state: "unavailable", opened: false }));
    expect(label()).toBeNull();

    bar.show(heldFeedOf({}));
    expect(label()).not.toBeNull();
  });
});

describe("the live button", () => {
  it("goes live and back by two presses of Enter, keeping the focus", async () => {
    const user = userEvent.setup();
    mountBar(heldFeedOf({ events: numberedMessages(1, 8) }));
    ask(5);
    const button = screen.getByTestId("comm-graph-transport-follow-live");
    button.focus();

    await user.keyboard("{Enter}");
    expect(asked()).toBeNull();
    await user.keyboard("{Enter}");

    expect(asked()).toEqual(at(5));
    expect(document.activeElement).toBe(button);
  });
});

describe("an end mark that goes", () => {
  const BOTH_ENDS = heldFeedOf({
    events: numberedMessages(4, 6),
    older: "more",
    newer: "more",
  });

  it.each([
    { name: "Earlier messages", landed: { older: "end" as const } },
    { name: "Later messages", landed: { newer: "end" as const } },
  ])("hands the focus on $name to the slider", ({ name, landed }) => {
    const bar = mountBar(BOTH_ENDS);
    screen.getByRole("button", { name }).focus();

    bar.show({ ...BOTH_ENDS, ...landed });

    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.activeElement).toBe(track());
  });

  it("takes no focus where it had none", () => {
    const bar = mountBar(BOTH_ENDS);

    bar.show({ ...BOTH_ENDS, older: "end", newer: "end" });

    expect(document.activeElement).toBe(document.body);
  });
});

describe("the playhead and time while messages load", () => {
  it("follow the asked position, not the shown one", () => {
    mountBar(
      heldFeedOf({
        events: numberedMessages(1, 5),
        position: at(2),
        state: "loading",
      }),
    );

    ask(4);

    expect(playhead().style.left).toBe(marker(4).style.left);
    expect(shownTime()?.textContent).toBe(clock(4_000));
  });

  it("show no time for the first message until it is held", () => {
    const bar = mountBar(
      heldFeedOf({ events: numberedMessages(10, 12), older: "more" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Earlier messages" }));
    bar.show(
      heldFeedOf({
        events: numberedMessages(10, 12),
        older: "more",
        position: null,
        state: "loading",
      }),
    );
    expect(shownTime()).toBeNull();

    bar.show(heldFeedOf({ events: numberedMessages(1, 3), position: at(1) }));

    expect(shownTime()?.textContent).toBe(clock(1_000));
  });
});
