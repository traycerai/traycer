import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { useTileTranscriptRange } from "../use-tile-transcript-range";

afterEach(cleanup);

const windowWith = (spans: Parameters<typeof windowOf>[0]["spans"]) =>
  windowOf({
    rowCount: 400,
    spans,
    skeleton: [],
    skeletonComplete: true,
    invalidated: false,
  });
const one = { fromOrdinal: 100, toOrdinal: 110 };
const two = { fromOrdinal: 300, toOrdinal: 310 };

function transcript() {
  let transcriptWindow = windowWith([]);
  // A report leaves a new window behind, with the same rows in it.
  const report = vi.fn<ChatSessionState["reportVisibleTranscriptRange"]>(() => {
    transcriptWindow = {
      ...transcriptWindow,
      clock: transcriptWindow.clock + 1,
    };
  });
  const store = {
    getState: () => ({
      reportVisibleTranscriptRange: report,
      transcriptWindow,
    }),
  };
  return {
    store,
    report,
    load: () => {
      transcriptWindow = windowWith([span(100, ["row"])]);
    },
  };
}

it("passes on every report of a tile alone", () => {
  const { store, report } = transcript();
  const tile = renderHook(() => useTileTranscriptRange(store));
  for (const range of [one, one, null, null, two]) tile.result.current(range);
  expect(report.mock.calls).toEqual([[one], [one], [null], [null], [two]]);
});

it("repeats a report another tile replaced only once rows load", () => {
  const { store, report, load } = transcript();
  const left = renderHook(() => useTileTranscriptRange(store));
  const right = renderHook(() => useTileTranscriptRange(store));
  const redraw = () => {
    left.result.current({ ...one });
    right.result.current({ ...two });
  };
  redraw();
  redraw();
  expect(report.mock.calls).toEqual([[one], [two], [two]]);
  report.mockClear();
  load();
  redraw();
  expect(report.mock.calls).toEqual([[one], [two]]);
  // A reader who moves is always heard.
  left.result.current(two);
  expect(report).toHaveBeenLastCalledWith(two);
  expect(report).toHaveBeenCalledTimes(3);
});
