import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useTileTranscriptRange } from "../use-tile-transcript-range";

afterEach(cleanup);

function transcript() {
  const reportVisibleTranscriptRange =
    vi.fn<ChatSessionState["reportVisibleTranscriptRange"]>();
  const store = { getState: () => ({ reportVisibleTranscriptRange }) };
  return { store, report: reportVisibleTranscriptRange };
}

it("keeps folded holes and merges overlapping or adjacent rows independent of report order", () => {
  const { store, report } = transcript();
  const first = renderHook(() => useTileTranscriptRange(store, true));
  const second = renderHook(() => useTileTranscriptRange(store, true));
  const screen = {
    fromOrdinal: 10,
    toOrdinal: 40,
    runs: [
      { fromOrdinal: 10, toOrdinal: 15 },
      { fromOrdinal: 30, toOrdinal: 40 },
    ],
    readAheadFrom: 5,
  };
  first.result.current(screen);
  expect(report.mock.lastCall?.[0]).toBe(screen);
  second.result.current({ fromOrdinal: 12, toOrdinal: 19 });
  expect(report).toHaveBeenLastCalledWith({
    readerCount: 2,
    fromOrdinal: 10,
    toOrdinal: 40,
    runs: [
      { fromOrdinal: 10, toOrdinal: 19 },
      { fromOrdinal: 30, toOrdinal: 40 },
    ],
  });
  second.result.current({ fromOrdinal: 5, toOrdinal: 10 });
  first.result.current(screen);
  expect(report).toHaveBeenLastCalledWith({
    readerCount: 2,
    fromOrdinal: 5,
    toOrdinal: 40,
    runs: [
      { fromOrdinal: 5, toOrdinal: 15 },
      { fromOrdinal: 30, toOrdinal: 40 },
    ],
  });
  second.result.current(null);
  expect(report.mock.lastCall?.[0]).toBe(screen);
});

it("reports a lone tile as it is, shown or hidden", () => {
  const { store, report } = transcript();
  const tile = renderHook(
    ({ visible }) => useTileTranscriptRange(store, visible),
    { initialProps: { visible: false } },
  );
  const first = { fromOrdinal: 100, toOrdinal: 110 };
  const second = { fromOrdinal: 90, toOrdinal: 100 };
  tile.result.current(first);
  tile.rerender({ visible: true });
  tile.result.current(second);
  tile.rerender({ visible: false });
  tile.result.current(first);
  tile.result.current(null);
  tile.unmount();
  expect(report.mock.calls).toEqual([[first], [second], [first], [null]]);
});

it("counts only the tiles on screen and drops one that hides, moves to another chat or closes", () => {
  const a = transcript();
  const b = transcript();
  const left = renderHook(() => useTileTranscriptRange(a.store, true));
  const right = renderHook(
    ({ store, visible }) => useTileTranscriptRange(store, visible),
    { initialProps: { store: a.store, visible: true } },
  );
  const one = { fromOrdinal: 100, toOrdinal: 110 };
  const two = { fromOrdinal: 300, toOrdinal: 310 };
  const both = {
    readerCount: 2,
    fromOrdinal: 100,
    toOrdinal: 310,
    runs: [one, two],
  };
  left.result.current(one);
  right.result.current(two);
  expect(a.report).toHaveBeenLastCalledWith(both);
  right.rerender({ store: a.store, visible: false });
  expect(a.report).toHaveBeenLastCalledWith(one);
  a.report.mockClear();
  right.result.current(two);
  expect(a.report).not.toHaveBeenCalled();
  right.rerender({ store: a.store, visible: true });
  expect(a.report).toHaveBeenLastCalledWith(both);
  right.rerender({ store: b.store, visible: true });
  expect(a.report).toHaveBeenLastCalledWith(one);
  expect(b.report).not.toHaveBeenCalled();
  right.rerender({ store: a.store, visible: true });
  right.result.current(two);
  expect(a.report).toHaveBeenLastCalledWith(both);
  right.unmount();
  expect(a.report).toHaveBeenLastCalledWith(one);
});

it("reports the tile that takes another's place on screen", () => {
  const { store, report } = transcript();
  const props = { initialProps: { visible: true } };
  const use = ({ visible }: { readonly visible: boolean }) =>
    useTileTranscriptRange(store, visible);
  const front = renderHook(use, props);
  const back = renderHook(use, { initialProps: { visible: false } });
  const one = { fromOrdinal: 100, toOrdinal: 110 };
  const two = { fromOrdinal: 300, toOrdinal: 310 };
  front.result.current(one);
  back.result.current(two);
  front.rerender({ visible: false });
  expect(report.mock.calls).toEqual([[one]]);
  back.rerender({ visible: true });
  expect(report).toHaveBeenLastCalledWith(two);
});
