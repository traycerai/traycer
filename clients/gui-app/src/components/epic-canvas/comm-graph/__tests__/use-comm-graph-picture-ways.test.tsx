/**
 * The picture at a position is the same however the position was reached,
 * through `useCommGraphTimelineProjection` over a long log of two computers.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  useCommGraphTimelineProjection,
  type CommGraphTimelineProjection,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphCursorForEvent,
  commGraphEventKey,
} from "@/lib/comm-graph/comm-graph-timeline";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-picture-ways";
const ROWS = 6_000;
/** Each worker talks for this many rows, one after the other. */
const TURN = 500;

function agent(id: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name: id,
    hostId: "host-a",
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

const WORKERS = [
  ...Array.from({ length: ROWS / TURN }, (_unused, turn) => `w${turn}`),
  "soon",
];
const AGENTS = {
  nodes: ["bot", ...WORKERS].map(agent),
  workerIds: new Set(WORKERS),
};

/** Ids whose random part is scattered, and lowest at row 1440. */
function randomPart(index: number): string {
  if (index === 1_440) return "000000000000";
  return (((index + 1) * 2_654_435_761) % 4_294_967_291)
    .toString(16)
    .padStart(12, "0");
}

/**
 * Two computers' rows. Every hundredth pair carries swapped times, row 3,000 is
 * a late upload, and row 1,300 names a worker ahead of its turn.
 */
function timeOf(index: number): number {
  if (index === 3_000) return 10_000;
  if (index % 100 === 50) return (index + 1) * 1_000;
  if (index % 100 === 51) return (index - 1) * 1_000;
  return index * 1_000;
}

const EVENTS: ReadonlyArray<CommGraphEvent> = Array.from(
  { length: ROWS },
  (_unused, index) => ({
    eventId: `row-${index}-${randomPart(index)}`,
    hostId: index % 2 === 0 ? "host-a" : "host-b",
    id: index,
    ingestVersion: index + 1,
    timestamp: timeOf(index),
    kind: "a2a_message",
    senderAgentId: index === 1_300 ? "soon" : `w${Math.floor(index / TURN)}`,
    receiverAgentId: "bot",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  }),
);

function projection() {
  return renderHook(() =>
    useCommGraphTimelineProjection(EPIC, EVENTS, AGENTS, null),
  );
}

function moveTo(index: number): void {
  act(() => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, commGraphCursorForEvent(EVENTS[index]));
  });
}

interface Picture {
  readonly drawn: ReadonlyArray<string>;
  readonly placed: ReadonlyArray<string>;
  readonly placedAgents: ReadonlyArray<string>;
  readonly shown: ReadonlyArray<string>;
  readonly asOfMs: number | null;
}

function pictureOf(at: CommGraphTimelineProjection): Picture {
  return {
    drawn: at.drawnEvents.map(commGraphEventKey),
    placed: at.placedEvents.map(commGraphEventKey),
    placedAgents: at.placedAgents.map((placed) => placed.id),
    shown: [...at.visibleAgentIds],
    asOfMs: at.asOfMs,
  };
}

function turns(from: number, to: number): string[] {
  return Array.from(
    { length: to - from + 1 },
    (_unused, at) => `w${from + at}`,
  );
}

const POSITIONS = [
  {
    index: 1_200,
    shown: ["bot", ...turns(0, 2)],
    placedOnly: ["soon"],
    asOfMs: 1_200_000,
  },
  {
    index: 2_600,
    shown: ["bot", ...turns(1, 5), "soon"],
    placedOnly: [],
    asOfMs: 2_600_000,
  },
  {
    // The late upload: the picture stays at the time of the rows before it.
    index: 3_000,
    shown: ["bot", ...turns(2, 6), "soon"],
    placedOnly: [],
    asOfMs: 2_999_000,
  },
  {
    index: 5_700,
    shown: ["bot", ...turns(7, 11)],
    placedOnly: [],
    asOfMs: 5_700_000,
  },
];

afterEach(() => {
  cleanup();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

describe("the picture at a position", () => {
  it.each(POSITIONS)(
    "shows the workers talking around row $index, opened there",
    ({ index, shown, placedOnly, asOfMs }) => {
      moveTo(index);
      const view = projection();

      const at = pictureOf(view.result.current);
      expect(at.shown).toEqual(shown);
      expect(at.placedAgents.filter((id) => !at.shown.includes(id))).toEqual(
        placedOnly,
      );
      expect(at.asOfMs).toBe(asOfMs);
    },
  );

  it("is drawn from at most 2,000 rows, with those ahead placed", () => {
    moveTo(5_700);
    const view = projection();

    const { drawnEvents, placedEvents, asOfEvents, cursorIndex } =
      view.result.current;
    expect(asOfEvents).toHaveLength(5_701);
    expect(drawnEvents).toHaveLength(1_898);
    expect(placedEvents).toHaveLength(1_975);
    expect(cursorIndex).toBe(5_700);
  });

  it("keeps the placed agents as they are while the same ones have a place", () => {
    moveTo(5_150);
    const view = projection();
    const placed = view.result.current.placedAgents;
    const rows = view.result.current.placedEvents;

    moveTo(5_250);

    expect(view.result.current.placedEvents).not.toEqual(rows);
    expect(view.result.current.placedAgents).toBe(placed);
  });

  it("pulses the cursor's row while playing", () => {
    moveTo(1_200);
    const view = projection();
    act(() => useCommGraphTimelineStore.getState().setPlaying(EPIC, true));
    expect(view.result.current.pulseEventKey).toBe(
      commGraphEventKey(EVENTS[1_200]),
    );

    moveTo(1_201);

    expect(view.result.current.pulseEventKey).toBe(
      commGraphEventKey(EVENTS[1_201]),
    );
  });

  it("reads as live while the cursor's row is not there", () => {
    const view = projection();
    const live = pictureOf(view.result.current);
    const absent = { ...EVENTS[10], eventId: "not-held" };

    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, commGraphCursorForEvent(absent));
      useCommGraphTimelineStore.getState().setPlaying(EPIC, true);
    });

    expect(pictureOf(view.result.current)).toEqual(live);
    expect(live.asOfMs).toBeNull();
    expect(view.result.current.cursorIndex).toBeNull();
    expect(view.result.current.pulse).toBeNull();
  });

  it("is the same played to, jumped to from live, opened and stepped back to", () => {
    const expected = POSITIONS.map(({ index }) => {
      moveTo(index);
      const opened = projection();
      const at = pictureOf(opened.result.current);
      opened.unmount();
      return at;
    });

    act(() => useCommGraphTimelineStore.getState().setCursor(EPIC, null));
    const live = projection();
    const jumped = POSITIONS.map(({ index }) => {
      moveTo(index);
      const at = pictureOf(live.result.current);
      act(() => useCommGraphTimelineStore.getState().setCursor(EPIC, null));
      return at;
    });
    live.unmount();

    moveTo(0);
    const playing = projection();
    const played: Picture[] = [];
    let next = 0;
    for (const { index } of POSITIONS) {
      while (next < index) {
        next += 1;
        moveTo(next);
      }
      played.push(pictureOf(playing.result.current));
    }

    const stepped = [...POSITIONS].reverse().map(({ index }) => {
      moveTo(index + 3);
      moveTo(index + 2);
      moveTo(index + 1);
      moveTo(index);
      return pictureOf(playing.result.current);
    });

    expect(jumped).toEqual(expected);
    expect(played).toEqual(expected);
    expect(stepped.reverse()).toEqual(expected);
  }, 120_000);
});
