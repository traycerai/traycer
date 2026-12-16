import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { StateSnapshot, VirtuosoHandle } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useBundleDiffScrollRestoration } from "@/hooks/scroll/use-bundle-diff-scroll-restoration";
import { useNativeDivScrollRestoration } from "@/hooks/scroll/use-native-div-scroll-restoration";
import { useScrollRestoration } from "@/hooks/scroll/use-scroll-restoration";
import type {
  ApplyAnchorResult,
  ScrollRestorationAdapter,
  TileScrollAnchor,
} from "@/hooks/scroll/scroll-restoration-adapter";
import {
  activateReadingPositionAccount,
  flushPendingReadingPositionWrites,
  readReadingPosition,
  resetReadingPositionServiceForTests,
  saveReadingPosition,
  type ReadingPositionIdentity,
} from "@/lib/reading-position";
import { isTileScrollAnchor } from "@/hooks/scroll/scroll-anchor-types";

const liveness = vi.hoisted(() => ({ live: true }));

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => liveness.live,
}));

const ANCHOR: TileScrollAnchor = {
  kind: "native",
  scrollTop: 120,
  scrollLeft: 0,
  scrollHeight: 1000,
  scrollWidth: 500,
};

function identity(viewKey: string): ReadingPositionIdentity {
  return {
    viewKey,
    contentKey: null,
    deletionKey: null,
    epicId: null,
    hostId: null,
    durability: "renderer-live",
  };
}

function durableIdentity(viewKey: string): ReadingPositionIdentity {
  return {
    viewKey,
    contentKey: `artifact:${viewKey}`,
    deletionKey: `artifact:${viewKey}`,
    epicId: "epic-1",
    hostId: "host-1",
    durability: "durable",
  };
}

function seed(viewKey: string): void {
  saveReadingPosition(identity(viewKey), "native", ANCHOR);
}

function read(viewKey: string): TileScrollAnchor | null {
  return readReadingPosition(identity(viewKey), "native", isTileScrollAnchor);
}

interface MockAdapter {
  readonly adapter: ScrollRestorationAdapter;
  readonly applied: TileScrollAnchor[];
  captureCalls: number;
  queueApplyResults: (...results: ApplyAnchorResult[]) => void;
  setCaptureValue: (value: TileScrollAnchor | null) => void;
}

function makeMockAdapter(): MockAdapter {
  let captureValue: TileScrollAnchor | null = null;
  const applyResults: ApplyAnchorResult[] = [];
  const state: MockAdapter = {
    applied: [],
    captureCalls: 0,
    queueApplyResults: (...results) => applyResults.push(...results),
    setCaptureValue: (value) => {
      captureValue = value;
    },
    adapter: {
      surfaceKind: "native",
      captureAnchor: () => {
        state.captureCalls += 1;
        return captureValue;
      },
      applyAnchor: (anchor) => {
        state.applied.push(anchor);
        return applyResults.shift() ?? "applied";
      },
    },
  };
  return state;
}

function exactViewStorageEvent(target: ReadingPositionIdentity): StorageEvent {
  const exactKey = Object.keys(window.localStorage).find((key) =>
    key.includes(encodeURIComponent(target.viewKey)),
  );
  if (exactKey === undefined) throw new Error("Expected exact-view key");
  return new StorageEvent("storage", {
    key: exactKey,
    newValue: window.localStorage.getItem(exactKey),
    storageArea: window.localStorage,
  });
}

interface QueuedRaf {
  readonly id: number;
  readonly callback: FrameRequestCallback;
}

let rafQueue: QueuedRaf[] = [];
let canceledRafIds = new Set<number>();
let nextRafId = 1;

function flushRaf(): void {
  const pending = rafQueue;
  rafQueue = [];
  pending
    .filter((raf) => !canceledRafIds.has(raf.id))
    .forEach((raf) => raf.callback(0));
}

describe("useScrollRestoration", () => {
  beforeEach(() => {
    resetReadingPositionServiceForTests();
    window.localStorage.clear();
    liveness.live = true;
    rafQueue = [];
    canceledRafIds = new Set<number>();
    nextRafId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, callback: cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      canceledRafIds.add(id);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("commits the anchor when the tile becomes hidden", () => {
    const mock = makeMockAdapter();
    mock.setCaptureValue(ANCHOR);
    const { rerender } = renderHook(
      ({ visible }) => useScrollRestoration("t1", mock.adapter, visible, true),
      { initialProps: { visible: true } },
    );

    rerender({ visible: false });

    expect(read("t1")).toEqual(ANCHOR);
  });

  it("restores when a hidden tile becomes visible", () => {
    seed("t1");
    const mock = makeMockAdapter();
    const { rerender } = renderHook(
      ({ visible }) => useScrollRestoration("t1", mock.adapter, visible, true),
      { initialProps: { visible: false } },
    );
    expect(mock.applied).toHaveLength(0);

    rerender({ visible: true });

    expect(mock.applied).toEqual([ANCHOR]);
  });

  it("restores on first mount when already visible (remount path)", () => {
    seed("t1");
    const mock = makeMockAdapter();

    renderHook(() => useScrollRestoration("t1", mock.adapter, true, true));

    expect(mock.applied).toEqual([ANCHOR]);
  });

  it("does not restore until content is ready, then restores on the transition", () => {
    seed("t1");
    const mock = makeMockAdapter();
    const { rerender } = renderHook(
      ({ contentReady }) =>
        useScrollRestoration("t1", mock.adapter, true, contentReady),
      { initialProps: { contentReady: false } },
    );
    expect(mock.applied).toHaveLength(0);

    rerender({ contentReady: true });

    expect(mock.applied).toEqual([ANCHOR]);
  });

  it("commits the anchor on unmount", () => {
    const mock = makeMockAdapter();
    mock.setCaptureValue(ANCHOR);
    const { unmount } = renderHook(() =>
      useScrollRestoration("t2", mock.adapter, true, true),
    );

    unmount();

    expect(read("t2")).toEqual(ANCHOR);
  });

  it("neither commits nor clears on unmount when the tile was already removed", () => {
    liveness.live = false;
    seed("t2");
    const mock = makeMockAdapter();
    const { unmount } = renderHook(() =>
      useScrollRestoration("t2", mock.adapter, true, true),
    );

    unmount();

    // The store's anchor sweep owns clearing on a permanent close; the hook
    // must not re-commit a dead tile (would resurrect a swept anchor) and must
    // not clear (would duplicate the sweep). So the pre-set anchor is left
    // untouched here, and capture is never called.
    expect(mock.captureCalls).toBe(0);
    expect(read("t2")).toEqual(ANCHOR);
  });

  it("retries restoration on later frames while the adapter reports retry", () => {
    seed("t3");
    const mock = makeMockAdapter();
    mock.queueApplyResults("retry", "retry", "applied");

    renderHook(() => useScrollRestoration("t3", mock.adapter, true, true));
    expect(mock.applied).toEqual([ANCHOR]); // first attempt: retry

    flushRaf(); // second attempt: retry
    flushRaf(); // third attempt: applied
    expect(mock.applied).toEqual([ANCHOR, ANCHOR, ANCHOR]);

    flushRaf(); // no further attempts once applied
    expect(mock.applied).toEqual([ANCHOR, ANCHOR, ANCHOR]);
  });

  it("keeps re-asserting on later frames while the adapter reports defend", () => {
    seed("t3");
    const mock = makeMockAdapter();
    mock.queueApplyResults("defend", "defend", "applied");

    renderHook(() => useScrollRestoration("t3", mock.adapter, true, true));
    expect(mock.applied).toEqual([ANCHOR]); // first attempt: defend

    flushRaf(); // second attempt: defend
    flushRaf(); // third attempt: applied
    expect(mock.applied).toEqual([ANCHOR, ANCHOR, ANCHOR]);

    flushRaf(); // stops once applied
    expect(mock.applied).toEqual([ANCHOR, ANCHOR, ANCHOR]);
  });

  it("lets callers cancel a retry loop when user input takes over", () => {
    seed("t3");
    const mock = makeMockAdapter();
    mock.queueApplyResults("retry", "retry", "applied");

    const { result } = renderHook(() =>
      useScrollRestoration("t3", mock.adapter, true, true),
    );
    expect(mock.applied).toEqual([ANCHOR]);

    result.current.cancelRetry();
    flushRaf();

    expect(mock.applied).toEqual([ANCHOR]);
  });

  it("does nothing to restore when no anchor was saved", () => {
    const mock = makeMockAdapter();

    renderHook(() => useScrollRestoration("fresh", mock.adapter, true, true));

    expect(mock.applied).toHaveLength(0);
  });

  it("performs one late cross-window reconciliation when the destination has not moved", () => {
    activateReadingPositionAccount("account-1");
    const target = durableIdentity("late-view");
    const mock = makeMockAdapter();
    renderHook(() => useScrollRestoration(target, mock.adapter, true, true));

    saveReadingPosition(target, "native", ANCHOR);
    flushPendingReadingPositionWrites();
    const arrived = exactViewStorageEvent(target);
    window.dispatchEvent(arrived);

    expect(mock.applied).toEqual([ANCHOR]);
    window.dispatchEvent(arrived);
    expect(mock.applied).toEqual([ANCHOR]);
  });

  it("lets destination interaction win over a late source storage event", () => {
    activateReadingPositionAccount("account-1");
    const target = durableIdentity("locally-moved-view");
    const mock = makeMockAdapter();
    mock.setCaptureValue(ANCHOR);
    renderHook(() => useScrollRestoration(target, mock.adapter, true, true));

    saveReadingPosition(target, "native", ANCHOR);
    flushPendingReadingPositionWrites();
    window.dispatchEvent(exactViewStorageEvent(target));

    expect(mock.applied).toHaveLength(0);
  });

  it("restores a real local scroll when a kept-alive native tile is hidden and shown again", () => {
    function Scroller() {
      const { scrollContainerRef, onScroll } = useNativeDivScrollRestoration(
        "kept-alive-tile",
        true,
      );
      return (
        <div
          data-testid="scroller"
          ref={scrollContainerRef}
          onScroll={onScroll}
        />
      );
    }
    const tile = (visible: boolean) => (
      <PaneVisibilityContext.Provider value={visible}>
        <Scroller />
      </PaneVisibilityContext.Provider>
    );
    const { rerender } = render(tile(true));
    const scroller = screen.getByTestId("scroller");
    Object.defineProperty(scroller, "clientHeight", { value: 320 });
    Object.defineProperty(scroller, "scrollHeight", { value: 1000 });
    scroller.scrollTop = 40;
    fireEvent.scroll(scroller);

    rerender(tile(false));
    // A concealed container reads 0 and fires no scroll the tile acts on.
    scroller.scrollTop = 0;
    rerender(tile(true));

    expect(scroller.scrollTop).toBe(40);
  });

  describe("with a saved position from another window", () => {
    const STALE = { ...ANCHOR, scrollTop: 160 };
    const LOCAL = { ...ANCHOR, scrollTop: 40 };

    function seedFromOtherWindow(viewKey: string) {
      activateReadingPositionAccount("account-1");
      const target = durableIdentity(viewKey);
      saveReadingPosition(target, "native", STALE);
      flushPendingReadingPositionWrites();
      return { target, arrived: exactViewStorageEvent(target) };
    }

    function readRegistry(target: ReadingPositionIdentity) {
      return readReadingPosition(target, "native", isTileScrollAnchor);
    }

    describe("and a restore frame pending", () => {
      function mountWithPendingRetry(viewKey: string) {
        const seeded = seedFromOtherWindow(viewKey);
        const mock = makeMockAdapter();
        mock.queueApplyResults("retry");
        const { result } = renderHook(() =>
          useScrollRestoration(seeded.target, mock.adapter, true, true),
        );
        expect(mock.applied).toEqual([STALE]);
        return { ...seeded, mock, hook: result };
      }

      it.each(["before", "after"])(
        "keeps a local scroll when the stale source event arrives %s the local commit",
        (order) => {
          const { target, arrived, mock, hook } = mountWithPendingRetry(
            `pending-${order}`,
          );
          if (order === "before") window.dispatchEvent(arrived);
          mock.setCaptureValue(LOCAL);
          hook.current.commit();
          if (order === "after") window.dispatchEvent(arrived);
          flushRaf();

          expect(readRegistry(target)).toEqual(LOCAL);
          expect(mock.applied).toEqual([STALE]);
        },
      );

      it("uses a position that arrives before the retry when nothing moved locally", () => {
        const { target, mock } = mountWithPendingRetry("pending-unmoved");
        const arrivedLater = { ...ANCHOR, scrollTop: 80 };
        saveReadingPosition(target, "native", arrivedLater);
        flushPendingReadingPositionWrites();
        window.dispatchEvent(exactViewStorageEvent(target));
        flushRaf();

        expect(mock.applied).toEqual([STALE, arrivedLater]);
      });
    });

    it.each(["immediate", "delayed"])(
      "keeps the local position after a stale event on show with %s layout",
      (layout) => {
        const { target, arrived } = seedFromOtherWindow("hidden-after-move");
        const mock = makeMockAdapter();
        const { result, rerender } = renderHook(
          ({ visible }) =>
            useScrollRestoration(target, mock.adapter, visible, true),
          { initialProps: { visible: true } },
        );
        mock.setCaptureValue(LOCAL);
        result.current.commit();
        rerender({ visible: false });
        if (layout === "delayed") mock.queueApplyResults("retry");
        rerender({ visible: true });
        window.dispatchEvent(arrived);
        flushRaf();

        expect(mock.applied).toEqual(
          layout === "delayed" ? [STALE, LOCAL, LOCAL] : [STALE, LOCAL],
        );
        expect(readRegistry(target)).toEqual(LOCAL);
      },
    );
  });

  it("reapplies a bundle diff position settled while the tile was hidden", () => {
    const state = (scrollTop: number): StateSnapshot => ({
      ranges: [],
      scrollTop,
    });
    let current = state(160);
    const scrollTo = vi.fn();
    const handle: VirtuosoHandle = {
      autoscrollToBottom: vi.fn(),
      getState: (callback) => callback(current),
      scrollBy: vi.fn(),
      scrollIntoView: vi.fn(),
      scrollTo,
      scrollToIndex: vi.fn(),
    };
    let visible = true;
    const { result, rerender } = renderHook(
      () => useBundleDiffScrollRestoration("bundle-tile", true),
      {
        wrapper: ({ children }) => (
          <PaneVisibilityContext.Provider value={visible}>
            {children}
          </PaneVisibilityContext.Provider>
        ),
      },
    );
    result.current.virtuosoRef.current = handle;
    result.current.isScrolling(false);

    result.current.isScrolling(true);
    visible = false;
    rerender();
    // The scroll that began while visible settles after the tile is hidden.
    current = state(40);
    result.current.isScrolling(false);
    expect(
      readReadingPosition(
        identity("bundle-tile"),
        "bundle-diff",
        isTileScrollAnchor,
      ),
    ).toEqual({
      kind: "bundle-diff",
      virtuosoState: current,
    });
    current = state(0);
    visible = true;
    rerender();

    expect(scrollTo).toHaveBeenLastCalledWith({ top: 40 });
  });
});
