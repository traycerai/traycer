import { afterEach, describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  DEFAULT_UI_FONT_SIZE,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import type { TranscriptIndex, TranscriptWindow } from "../transcript-window";
import { openingScreenPlan } from "../opening-screen";
import {
  AT_THE_NEWEST,
  focused,
  windowFrom,
} from "./background-transcript-fixtures";
import { skeletonEntry, span, windowOf } from "./transcript-list-rows-fixtures";

function servedScreen(people: number, hidden: number) {
  const end = 300 + people + hidden;
  const entries = Array.from(
    { length: end + 899 },
    (_, i): RowSkeletonEntry => {
      const row = { ...skeletonEntry(String(i)), role: "user" as const };
      if (i < 300 || i >= end)
        return {
          ...row,
          outside: {
            kind: "arrival",
            provider: "slack",
            placeId: "eng",
            name: "#eng",
            conversation: row.rowId,
            messageId: row.rowId,
            category: "message",
            count: 1,
            replyable: true,
            activity: "ended",
          },
        };
      return { ...row, focusedClass: i < 300 + people ? "drawn" : "exchange" };
    },
  );
  // The host includes the preceding fold unless it meets a 65th body.
  const from = people + hidden > 64 ? end - 64 : 0;
  const ids = entries.map((entry) => entry.rowId);
  const start = Math.max(300, from);
  const tail = entries.length - 20;
  const window = focused(
    windowOf({
      rowCount: entries.length,
      spans: [span(start, ids.slice(start, end)), span(tail, ids.slice(tail))],
      skeleton: entries.slice(0, 8),
      skeletonComplete: false,
      carriedSkeleton: entries,
      invalidated: false,
    }),
  );
  return {
    ...window,
    outsideView: "focused" as const,
    openingSuffixFrom: from,
    skeletonStreamCoveredThrough: 8,
  };
}

function plan(
  window: TranscriptWindow,
  index: TranscriptIndex,
  screenHeightPx: number,
  size: number,
) {
  useSettingsStore.getState().setUiFontSize(size);
  return openingScreenPlan({
    window,
    index,
    opening: AT_THE_NEWEST,
    screenHeightPx,
    exchangePeers: window.exchangePeers,
  });
}

function expected(people: number, count: number) {
  const visible = Math.min(people, count);
  return {
    ordinals: Array.from(
      { length: visible },
      (_, i) => 300 + people - visible + i,
    ),
    folded: true,
    unresolved: false,
  };
}

const original = useSettingsStore.getState().uiFontSize;
afterEach(() => useSettingsStore.getState().setUiFontSize(original));

describe.each([
  [50, 0],
  [50, 14],
  [51, 14],
  [60, 14],
  [34, 31],
])(
  "Focused opening with %i people and %i hidden exchanges",
  (people, hidden) => {
    const window = servedScreen(people, hidden);
    it.each([
      [844, 23, 21, 20],
      [1440, 39, 36, 33],
      [2160, 59, 54, 50],
    ])(
      "covers %i pixels before revealing the line",
      (height, atTen, atEleven, standard) => {
        const available = Math.min(people, 64 - hidden);
        for (const [size, count] of [
          [10, atTen],
          [11, atEleven],
          [12, standard],
          [DEFAULT_UI_FONT_SIZE, standard],
          [20, standard],
        ]) {
          const screen = plan(window, "focused", height, size);
          if (count > available && available < people) {
            expect(screen?.unresolved).toBe(true);
          } else expect(screen).toEqual(expected(people, count));
        }
      },
    );
  },
);

it.each([
  { height: 844, focusedRows: 20, detailedRows: 11, small: [15, 14, 13, 12] },
  { height: 1440, focusedRows: 33, detailedRows: 18, small: [26, 23, 21, 20] },
  { height: 2160, focusedRows: 50, detailedRows: 27, small: [38, 35, 32, 29] },
])(
  "covers $height pixels with a full index in both views",
  ({ height, focusedRows, detailedRows, small }) => {
    const served = servedScreen(100, 0);
    const full = {
      ...served,
      focused: null,
      skeleton: served.carriedSkeleton,
      skeletonComplete: true,
      skeletonStreamCoveredThrough: served.rowCount,
      spans: served.spans.slice(-1),
    };
    const worker = { ...full, outsideView: "worker" as const };
    for (const size of [14, DEFAULT_UI_FONT_SIZE, 20]) {
      expect(plan(full, "focused", height, size)).toEqual(
        expected(100, focusedRows),
      );
      expect(plan(worker, "detailed", height, size)).toEqual(
        expected(100, detailedRows),
      );
    }
    for (const [offset, count] of small.entries()) {
      expect(plan(worker, "detailed", height, 10 + offset)).toEqual(
        expected(100, count),
      );
    }
  },
);

it("waits for the remaining index at the folded read limit", () => {
  const window = servedScreen(100, 0);
  expect(plan(window, "focused", 3000, 10)).toEqual({
    ...expected(100, 64),
    unresolved: true,
  });
  const complete = {
    ...window,
    skeleton: window.carriedSkeleton,
    skeletonComplete: true,
    skeletonStreamCoveredThrough: window.rowCount,
  };
  expect(plan(complete, "focused", 3000, 10)).toEqual(expected(100, 64));
});

it("keeps ordinary opening plans identical at every interface size", () => {
  const full = windowFrom({ rowCount: 100, heldFrom: 80, byteLength: 5000 });
  for (const index of ["focused", "detailed"] as const) {
    for (const window of [full, focused(full)]) {
      const baseline = plan(window, index, 844, DEFAULT_UI_FONT_SIZE);
      for (let size = 10; size <= 20; size++)
        expect(plan(window, index, 844, size)).toEqual(baseline);
    }
  }
});

it("waits for the full index on a cold open with only 64 final arrivals known", () => {
  const served = servedScreen(50, 0);
  const from = served.rowCount - 64;
  const cold = {
    ...served,
    focused: null,
    skeleton: [],
    skeletonStreamCoveredThrough: 0,
    openingSuffixFrom: from,
    carriedSkeleton: served.carriedSkeleton.map((entry, at) =>
      at < from ? undefined : entry,
    ),
    spans: served.spans.slice(-1),
  };
  expect(plan(cold, "focused", 2160, 10)?.unresolved).toBe(true);
  const complete = {
    ...cold,
    skeleton: served.carriedSkeleton,
    skeletonComplete: true,
    skeletonStreamCoveredThrough: served.rowCount,
  };
  expect(plan(complete, "focused", 2160, 10)).toEqual(expected(50, 50));
});
