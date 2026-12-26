import { expect, it } from "vitest";
import {
  applyRangeResponse,
  firstGapWithoutCarry,
  isOrdinalSeated,
  reuseCachedRows,
} from "@/stores/chats/transcript-window";
import { createRangeRecordCache } from "@/stores/chats/range-record-cache";
import { windowOf } from "./transcript-list-rows-fixtures";
import {
  createViewportHarnessOn,
  deliverHeld,
  HELD_LINE,
  hostTranscript,
  hostSkeleton,
  hostSnapshot,
  OVER_ONE_FRAME,
  reindexTo,
  rebuildAt,
  hostHeldAnswer,
  OLD_TURN,
} from "./held-records-host-fixture";

const gap = { fromOrdinal: 11, toOrdinal: 18 };
const original = hostTranscript("none", 256);
const answer = (host: typeof original) =>
  hostHeldAnswer(host, {
    fromOrdinal: gap.fromOrdinal,
    toOrdinal: gap.toOrdinal - 1,
    maxBytes: 1024 * 1024,
    requestId: "history",
    epoch: 1,
  }).range;
function empty(host: typeof original) {
  return {
    ...windowOf({
      rowCount: host.entries.length,
      skeleton: host.entries,
      spans: [],
      invalidated: false,
      skeletonComplete: true,
    }),
    epoch: 1,
  };
}
function cacheOf(host: typeof original, accepted: boolean) {
  const cache = createRangeRecordCache(1024 * 1024, () => []);
  const range = answer(host);
  const seated = applyRangeResponse(empty(host), range, null, null);
  const remember = accepted ? cache.rememberAccepted : cache.remember;
  remember(range, HELD_LINE, seated.records);
  cache.settle(empty(host).records);
  return cache;
}
it("rebuilds the accepted turn at its new ordinals without a new serve", () => {
  const range = answer(original);
  const cache = cacheOf(original, true);
  const shifted = {
    ...empty(original),
    epoch: 2,
    passiveFollowBodyFences: new Map([[10, range.rowIds[0]]]),
    skeleton: original.entries.slice(1),
    rowCount: original.entries.length - 1,
    skeletonStreamCoveredThrough: original.entries.length - 1,
  };
  const result = reuseCachedRows(
    shifted,
    { fromOrdinal: 10, toOrdinal: 17 },
    cache.readPages(HELD_LINE, range.rowIds),
    null,
  );
  expect(result.spans.map((s) => s.rowIds)).toEqual([range.rowIds]);
  expect(isOrdinalSeated(result, 10)).toBe(true);
  expect(isOrdinalSeated(result, 17)).toBe(false);
  expect(result.passiveFollowBodyFences).toBe(shifted.passiveFollowBodyFences);
  expect(result.hydratedBytes).toBeGreaterThan(0);
});
it.each(["steer", "slice", "image"] as const)(
  "checks all siblings when a %s changes",
  (edit) => {
    const changed = empty(hostTranscript(edit, 256));
    const pages = cacheOf(original, true).readPages(
      HELD_LINE,
      answer(original).rowIds,
    );
    expect(pages.length).toBe(1);
    expect(reuseCachedRows(changed, gap, pages, null)).toBe(changed);
  },
);
it("never treats a new declaration, rejected answer or a changed line as a page", () => {
  const ids = answer(original).rowIds;
  expect(cacheOf(original, false).readPages(HELD_LINE, ids)).toEqual([]);
  const cache = cacheOf(original, true);
  expect(cache.readPages(HELD_LINE + 1, ids)).toEqual([]);
  cache.remember(
    answer(hostTranscript("steer", 256)),
    HELD_LINE,
    empty(original).records,
  );
  expect(cache.readPages(HELD_LINE, ids)).toEqual([]);
});
it("leaves active turns, incomplete indexes and interviews to the host", () => {
  const window = empty(original);
  const pages = cacheOf(original, true).readPages(
    HELD_LINE,
    answer(original).rowIds,
  );
  expect(reuseCachedRows(window, gap, pages, OLD_TURN)).toBe(window);
  const partial = { ...window, skeletonComplete: false };
  expect(reuseCachedRows(partial, gap, pages, null)).toBe(partial);
  const interview = hostTranscript("interview", 256);
  const waiting = empty(interview);
  expect(
    reuseCachedRows(
      waiting,
      gap,
      cacheOf(interview, true).readPages(HELD_LINE, answer(interview).rowIds),
      null,
    ),
  ).toBe(waiting);
});

it("does not overwrite a live write or use an ambiguous index", () => {
  const window = empty(original);
  const range = answer(original);
  const pages = cacheOf(original, true).readPages(HELD_LINE, range.rowIds);
  const writing = {
    ...window,
    liveMessages: answer(hostTranscript("slice", 256)).messages,
  };
  expect(reuseCachedRows(writing, gap, pages, null)).toBe(writing);
  const duplicate = {
    ...window,
    skeleton: original.entries.map((entry, i) =>
      i === 0 ? original.entries[11] : entry,
    ),
  };
  expect(reuseCachedRows(duplicate, gap, pages, null)).toBe(duplicate);
});

it.each(["live", "mixed stale span"])(
  "leaves an extra assistant of the same turn in a %s to a host read",
  (source) => {
    const range = answer(original);
    const pages = cacheOf(original, true).readPages(HELD_LINE, range.rowIds);
    const held = applyRangeResponse(empty(original), range, null, null);
    const entry = held.records.messages.get("old-turn");
    if (entry === undefined) throw new Error("Expected the original assistant");
    const extra = { ...entry.record, messageId: "collapsed" };
    const window = empty(original);
    const mixed =
      source === "live"
        ? { ...window, liveMessages: [extra] }
        : {
            ...window,
            records: {
              ...window.records,
              messages: new Map([
                [extra.messageId, { ...entry, record: extra }],
              ]),
            },
            staleSpans: [
              {
                ...held.spans[0],
                rowIds: [range.rowIds[0], original.entries[18].rowId],
                messageIds: [extra.messageId],
              },
            ],
          };
    expect(reuseCachedRows(mixed, gap, pages, null)).toBe(mixed);
  },
);

it("declines both halves of a shared turn when their assistant IDs disagree", () => {
  const window = empty(original);
  const [page] = cacheOf(original, true).readPages(
    HELD_LINE,
    answer(original).rowIds,
  );
  const first = { ...page, rowIds: page.rowIds.slice(0, 3) };
  const second = {
    ...page,
    rowIds: page.rowIds.slice(3),
    messages: page.messages.map((message) =>
      message.role === "assistant"
        ? { ...message, messageId: "different" }
        : message,
    ),
  };
  expect(reuseCachedRows(window, gap, [first], null)).not.toBe(window);
  expect(reuseCachedRows(window, gap, [second], null)).not.toBe(window);
  expect(reuseCachedRows(window, gap, [first, second], null)).toBe(window);
  expect(reuseCachedRows(window, gap, [second, first], null)).toBe(window);
});

it("asks for the other 19 rows immediately while the last one is still drawn", () => {
  const seated = applyRangeResponse(
    empty(original),
    answer(original),
    null,
    null,
  );
  const window = {
    ...seated,
    spans: [],
    skeleton: [],
    skeletonComplete: false,
    staleSpans: [
      {
        ...seated.spans[0],
        fromOrdinal: 19,
        rowIds: [answer(original).rowIds[0]],
      },
    ],
  };
  expect(
    firstGapWithoutCarry(window, { fromOrdinal: 0, toOrdinal: 20 }, null),
  ).toEqual({ fromOrdinal: 0, toOrdinal: 19 });
  expect(
    firstGapWithoutCarry(window, { fromOrdinal: 19, toOrdinal: 20 }, null),
  ).toBeNull();
  expect(
    firstGapWithoutCarry(window, { fromOrdinal: 19, toOrdinal: 22 }, null),
  ).toEqual({ fromOrdinal: 20, toOrdinal: 22 });
  const freshBetween = {
    ...window,
    spans: [
      {
        ...seated.spans[0],
        fromOrdinal: 20,
        rowIds: [original.entries[20].rowId],
      },
    ],
  };
  expect(
    firstGapWithoutCarry(
      freshBetween,
      { fromOrdinal: 19, toOrdinal: 20 },
      { fromOrdinal: 19, toOrdinal: 22 },
    ),
  ).toEqual({ fromOrdinal: 21, toOrdinal: 22 });
});

it("waits through a split rebuild and asks only for the changed row of the visible page", () => {
  const host = hostTranscript("none", OVER_ONE_FRAME);
  const harness = createViewportHarnessOn(HELD_LINE);
  try {
    const read = { fromOrdinal: 1, toOrdinal: 7 };
    harness.deliverSnapshot(hostSnapshot(host, 1));
    harness.deliverSkeleton(
      hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
    );
    const state = () => harness.handle.store.getState();
    state().reportVisibleTranscriptRange(read);
    const request = harness.requests()[0];
    deliverHeld(harness, host, request);
    expect(isOrdinalSeated(state().transcriptWindow, 3)).toBe(true);
    const count = harness.requests().length;
    reindexTo(harness, host, 2);
    rebuildAt(harness, host, 2, 4);
    expect(isOrdinalSeated(state().transcriptWindow, 3)).toBe(true);
    expect(harness.requests()).toHaveLength(count);
    const edited = {
      ...host,
      entries: host.entries.map((entry, i) =>
        i === 3 ? { ...entry, bodyDigest: "different" } : entry,
      ),
    };
    reindexTo(harness, edited, 3);
    rebuildAt(harness, edited, 3, 4);
    const window = state().transcriptWindow;
    expect(isOrdinalSeated(window, 2)).toBe(true);
    expect(isOrdinalSeated(window, 3)).toBe(false);
    expect(isOrdinalSeated(window, 4)).toBe(true);
    expect(harness.requests().slice(count)).toMatchObject([
      { fromOrdinal: 3, toOrdinal: 3 },
    ]);
  } finally {
    harness.handle.dispose();
  }
});
