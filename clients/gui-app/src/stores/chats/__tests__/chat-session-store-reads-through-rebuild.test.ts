import { rememberDrawnScreen, screenFor } from "../drawn-screen";
import { transcriptListRows } from "../transcript-list-rows";
import { model, span, windowOf } from "./transcript-list-rows-fixtures";
import { describe, expect, it } from "vitest";
import type {
  ChatLoadRangeRequest,
  OpenChatRangeResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  isOrdinalSeated,
  provenRangePart,
  retireRows,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  HELD_LINE,
  OLD_TURN,
  OLD_TURN_ROWS,
  OVER_ONE_FRAME,
  SAVED_ROW,
  answerOldTurnAsks,
  createViewportHarnessOn,
  hostHeldAnswer,
  hostAnswer,
  hostSkeleton,
  hostSnapshot,
  hostTranscript,
  indexChanged,
  oldTurnOf,
  oldTurnRequests,
  openAtSavedRow,
  rebuildAt,
  reindexTo,
  seatedOldTurn,
  type HostTranscript,
  type ViewportHarness,
} from "./held-records-host-fixture";

function withHarness(
  line: number | null,
  run: (harness: ViewportHarness) => void,
): void {
  const harness = createViewportHarnessOn(line);
  try {
    run(harness);
  } finally {
    harness.handle.dispose();
  }
}

/** The rebuild's frames at epoch 2, in the order the host sends them. */
function rebuildFrames(
  harness: ViewportHarness,
  host: HostTranscript,
): readonly (() => void)[] {
  const split = OLD_TURN_ROWS.fromOrdinal + 2;
  return [
    () => reindexTo(harness, host, 2),
    () => harness.deliverSnapshot(hostSnapshot(host, 2)),
    () =>
      harness.deliverSkeleton(
        hostSkeleton(host, 2, { fromOrdinal: 0, toOrdinal: split }),
      ),
    () =>
      harness.deliverSkeleton(
        hostSkeleton(host, 2, {
          fromOrdinal: split,
          toOrdinal: host.rows.length,
        }),
      ),
  ];
}

/** A read of the old turn that declares it holds the turn's record. */
function declaringRead(
  harness: ViewportHarness,
  host: HostTranscript,
): ChatLoadRangeRequest {
  harness.deliverRange(hostHeldAnswer(host, openAtSavedRow(harness, host)));
  reindexTo(harness, host, 2);
  rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
  const request = oldTurnRequests(harness).at(-1);
  if (request?.held?.some(({ id }) => id === "old-turn") !== true)
    throw new Error("Expected a read that declares the old turn");
  return request;
}

/** The same transcript once its first message is gone. */
function withoutFirstRow(host: HostTranscript): HostTranscript {
  return {
    ...host,
    rows: host.rows.slice(1),
    entries: host.entries.slice(1),
  };
}

describe("a range read in flight while the index is rebuilt", () => {
  it.each([1, 2, 3, 4])(
    "seats its unchanged turn when the answer lands after frame %i of the rebuild",
    (position) => {
      withHarness(HELD_LINE, (harness) => {
        const host = hostTranscript("none", OVER_ONE_FRAME);
        const read = openAtSavedRow(harness, host);
        const answer = hostHeldAnswer(host, read);
        for (const [index, deliver] of rebuildFrames(harness, host).entries()) {
          deliver();
          if (index + 1 === position) harness.deliverRange(answer);
        }
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      });
    },
  );

  it("completes an answer that left out the records the read declared", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const read = declaringRead(harness, host);
      const answer = hostHeldAnswer(host, read);
      expect(answer.range.omitted?.map(({ id }) => id)).toContain("old-turn");
      reindexTo(harness, host, 3);
      rebuildAt(harness, host, 3, OLD_TURN_ROWS.fromOrdinal);
      harness.deliverRange(answer);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    });
  });

  it("does not seat a turn the rebuilt index describes differently", () => {
    withHarness(HELD_LINE, (harness) => {
      const before = hostTranscript("none", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, before);
      const after = hostTranscript("slice", OVER_ONE_FRAME);
      reindexTo(harness, after, 2);
      rebuildAt(harness, after, 2, SAVED_ROW + 1);
      harness.deliverRange(hostHeldAnswer(before, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
    });
  });

  it("does not seat a turn holding a question", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("interview", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, host);
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, SAVED_ROW + 1);
      harness.deliverRange(hostHeldAnswer(host, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
    });
  });

  it("asks again for a turn that gained a row", () => {
    withHarness(HELD_LINE, (harness) => {
      const before = hostTranscript("steer-run", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, before);
      const after = hostTranscript("none", OVER_ONE_FRAME);
      reindexTo(harness, after, 2);
      rebuildAt(harness, after, 2, SAVED_ROW + 1);
      harness.deliverRange(hostHeldAnswer(before, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
    });
  });

  it("seats the rows at the ordinals the rebuilt index gives them", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, host);
      const answer = hostHeldAnswer(host, read);
      const moved = withoutFirstRow(host);
      reindexTo(harness, moved, 2);
      rebuildAt(harness, moved, 2, SAVED_ROW);
      harness.deliverRange(answer);
      const { spans, skeleton } =
        harness.handle.store.getState().transcriptWindow;
      const span = spans.find(({ rowIds }) =>
        rowIds.includes(answer.range.rowIds[0]),
      );
      expect(span).toBeDefined();
      expect(span?.rowIds).toEqual(
        skeleton
          .slice(
            span?.fromOrdinal,
            (span?.fromOrdinal ?? 0) + (span?.rowIds.length ?? 0),
          )
          .map((entry) => entry?.rowId),
      );
      expect(seatedOldTurn(harness, SAVED_ROW - 1)).toEqual(oldTurnOf(host));
    });
  });

  it.each([HELD_LINE, null])(
    "seats only after this stream covers the turn and its neighbour on line %s",
    (line) => {
      withHarness(line, (harness) => {
        const host = hostTranscript("none", OVER_ONE_FRAME);
        const read = openAtSavedRow(harness, host);
        reindexTo(harness, host, 2);
        harness.deliverSnapshot(hostSnapshot(host, 2));
        harness.deliverRange(
          line === null
            ? hostAnswer(host, read, read.epoch)
            : hostHeldAnswer(host, read),
        );
        const edge = OLD_TURN_ROWS.toOrdinal;
        harness.deliverSkeleton(
          hostSkeleton(host, 2, { fromOrdinal: 0, toOrdinal: edge }),
        );
        expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
        harness.deliverSkeleton(
          hostSkeleton(host, 2, { fromOrdinal: edge, toOrdinal: edge + 1 }),
        );
        expect(
          harness.handle.store.getState().transcriptWindow.skeletonComplete,
        ).toBe(false);
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      });
    },
  );

  it("seats the held answer before a later append completes the index", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, host);
      reindexTo(harness, host, 2);
      const last = host.rows.length - 1;
      harness.deliverSnapshot(hostSnapshot(host, 2));
      harness.deliverSkeleton(
        hostSkeleton(host, 2, { fromOrdinal: 0, toOrdinal: last }),
      );
      harness.deliverRange(hostHeldAnswer(host, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      harness.deliverIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: host.rows.length,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [host.entries[last]] }],
        }),
      );
      expect(harness.handle.store.getState().transcriptWindow).toMatchObject({
        skeletonComplete: true,
        invalidated: false,
      });
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    });
  });

  it("recovers a missed reindex and then seats the answer that betrayed it", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, host);
      const answer = hostHeldAnswer(host, read);
      harness.deliverRange({
        ...answer,
        range: { ...answer.range, epoch: 2 },
      });
      expect(harness.resnapshotCount()).toBe(1);
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
      rebuildAt(harness, host, 2, SAVED_ROW + 1);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    });
  });

  it("forgets a read whose connection ended", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const answer = hostHeldAnswer(host, declaringRead(harness, host));
      harness.callbacks().onConnectionStatus("reconnecting", null, null, null);
      harness.callbacks().onConnectionStatus("open", null, null, null);
      rebuildAt(harness, host, 3, OLD_TURN_ROWS.fromOrdinal);
      harness.deliverRange(answer);
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
    });
  });

  it("keeps the copy already on screen over a late answer's", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const read = openAtSavedRow(harness, host);
      const late = hostHeldAnswer(host, read);
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, SAVED_ROW + 1);
      // Every read but the first, whose answer is still on its way.
      answerOldTurnAsks(harness, host, [
        {
          requestId: read.requestId,
          declaredTag: null,
          carried: true,
          omitted: false,
        },
      ]);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      harness.deliverRange({
        ...late,
        range: {
          ...late.range,
          messages: late.range.messages.map((message) =>
            message.messageId === "old-turn"
              ? { ...message, timestamp: message.timestamp - 1 }
              : message,
          ),
        },
      });
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    });
  });
});

/** An answer serving every row of `host`, whatever it weighs. */
function wholeAnswer(host: HostTranscript): OpenChatRangeResponse {
  return {
    requestId: "whole",
    epoch: 1,
    fromOrdinal: 0,
    rowIds: host.rows.map(({ rowId }) => rowId),
    messages: [...host.lookup.messagesById.values()],
    events: [...host.lookup.eventsById.values()],
    rowContext: Object.fromEntries(
      host.rows.map(({ rowId, context }) => [rowId, context]),
    ),
    reachedStart: true,
    reachedEnd: true,
  };
}

function rebuiltWindow(
  harness: ViewportHarness,
  host: HostTranscript,
): TranscriptWindow {
  harness.deliverSnapshot(hostSnapshot(host, 1));
  harness.deliverSkeleton(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
  return harness.handle.store.getState().transcriptWindow;
}

it("retires a deleted part before a second reset even without an intervening render", () => {
  withHarness(HELD_LINE, (harness) => {
    const before = hostTranscript("none", OVER_ONE_FRAME);
    const after = hostTranscript("steer-run", OVER_ONE_FRAME);
    const opened = rebuiltWindow(harness, before);
    const owner = opened.screenScope;
    if (!owner) throw new Error("Expected a window with a presentation scope");
    const ids = before.rows.map((row) => row.rowId);
    const next = new Set(after.rows.map((row) => row.rowId));
    const lost = ids.filter((id) => !next.has(id));
    expect(lost.length).toBeGreaterThan(0);
    const identity = {
      tileInstanceId: "two-resets",
      epicId: "epic-viewport",
      chatId: "chat-viewport",
    };
    const rows = transcriptListRows({
      window: windowOf({
        rowCount: ids.length,
        skeleton: opened.skeleton,
        spans: [span(0, ids)],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: ids.map(model),
      oldHistory: null,
      splitLongTurns: true,
    });
    rememberDrawnScreen({
      owner,
      identity,
      rows,
      first: 10,
      last: 18,
      epoch: 1,
      atEnd: false,
    });
    expect(screenFor(owner, identity)?.ids).toContain(lost.at(-1));
    reindexTo(harness, after, 2);
    rebuildAt(harness, after, 2, 12);
    reindexTo(harness, after, 3);
    const held = screenFor(owner, identity);
    expect(held?.ids).toContain(ids[10]);
    expect(held?.ids).not.toContain(lost.at(-1));
    expect(harness.handle.store.getState().transcriptWindow.screenScope).toBe(
      owner,
    );
  });
});

describe("provenRangePart", () => {
  it("does not prove a slice from the previous stream beyond a hole", () => {
    withHarness(null, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const window = rebuiltWindow(harness, host);
      const answer = wholeAnswer(host);
      const hole = {
        ...window,
        skeletonComplete: false,
        skeletonStreamCoveredThrough: SAVED_ROW + 1,
      };
      const proof = provenRangePart(hole, answer, null);
      expect(proof.part?.rowIds).not.toContain(host.rows[SAVED_ROW].rowId);
      expect(proof.part?.rowIds).toEqual(
        answer.rowIds.slice(0, OLD_TURN_ROWS.fromOrdinal),
      );
    });
  });

  it("takes the longest run around a turn the index rewrote", () => {
    withHarness(null, (harness) => {
      const window = rebuiltWindow(
        harness,
        hostTranscript("slice", OVER_ONE_FRAME),
      );
      const answer = wholeAnswer(hostTranscript("none", OVER_ONE_FRAME));
      const tail = window.spans[0].fromOrdinal;
      const after = tail - OLD_TURN_ROWS.toOrdinal;
      const run =
        after > OLD_TURN_ROWS.fromOrdinal
          ? { from: OLD_TURN_ROWS.toOrdinal, to: tail }
          : { from: 0, to: OLD_TURN_ROWS.fromOrdinal };
      const { part, seated } = provenRangePart(window, answer, null);
      expect(part).toMatchObject({
        fromOrdinal: run.from,
        rowIds: answer.rowIds.slice(run.from, run.to),
      });
      expect(seated).toBe(window.rowCount - tail);
    });
  });

  it("fills the rest of a partly seated turn from the copy already seated", () => {
    withHarness(HELD_LINE, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      harness.deliverRange(hostHeldAnswer(host, openAtSavedRow(harness, host)));
      const from = SAVED_ROW + 1;
      const to = OLD_TURN_ROWS.toOrdinal;
      const window = retireRows(
        harness.handle.store.getState().transcriptWindow,
        Array.from({ length: to - from }, (_, at) => from + at),
      );
      expect(isOrdinalSeated(window, SAVED_ROW)).toBe(true);
      expect(isOrdinalSeated(window, from)).toBe(false);
      const whole = wholeAnswer(host);
      const { part } = provenRangePart(
        window,
        {
          ...whole,
          fromOrdinal: SAVED_ROW,
          rowIds: whole.rowIds.slice(SAVED_ROW),
          messages: whole.messages.map((message) =>
            message.messageId === "old-turn"
              ? { ...message, timestamp: message.timestamp - 1 }
              : message,
          ),
        },
        null,
      );
      expect(part?.fromOrdinal).toBe(from);
      expect(part?.rowIds).toEqual(
        expect.arrayContaining(whole.rowIds.slice(from, to)),
      );
      expect(
        part?.messages.find(({ messageId }) => messageId === "old-turn"),
      ).toEqual(oldTurnOf(host));
    });
  });

  it("leaves out the turn being written", () => {
    withHarness(null, (harness) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const window = rebuiltWindow(harness, host);
      const answer = wholeAnswer(host);
      const settled = provenRangePart(window, answer, null);
      expect(settled.part?.rowIds).toContain(host.rows[SAVED_ROW].rowId);
      const writing = provenRangePart(window, answer, OLD_TURN);
      expect(writing.part?.rowIds).not.toContain(host.rows[SAVED_ROW].rowId);
      expect(writing.writing).toBeGreaterThan(0);
    });
  });
});
