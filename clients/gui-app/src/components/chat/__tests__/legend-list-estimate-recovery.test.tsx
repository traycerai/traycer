import { createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  LegendList,
  type LegendListRef,
  type MaintainVisibleContentPositionConfig,
} from "@legendapp/list/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ITEM_HEIGHT_PX,
  advanceLegendListFrames,
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "./legend-list-test-environment";

/** The measurement an assertion below is about. `positionAtIndex` and
 *  `sizeAtIndex` answer `undefined` for a row the list has not laid out or
 *  has never measured; every caller here settles the list first, so an
 *  `undefined` means the fixture stopped exercising what the test claims,
 *  not that the number is zero. Reading it as one would make the
 *  surrounding arithmetic `NaN` and the comparison pass vacuously. */
function measured(value: number | undefined): number {
  if (value === undefined) {
    throw new Error("the list has not measured this row");
  }
  return value;
}

class ControllableResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    constructedResizeObservers.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }
}

/** Every observer this file has constructed, never reset between tests.
 *  LegendList creates its one process-wide observer on first use and keeps it
 *  for every later test, so a list emptied per test would stop reaching it
 *  after the first. A list unmounting unobserves its own elements, so only
 *  the current test's targets are ever observed. */
const constructedResizeObservers: ControllableResizeObserver[] = [];

function fireResizeObserver(
  observer: ControllableResizeObserver,
  targets: Iterable<Element>,
): void {
  const entries = [...targets].map((target) => {
    const contentRect = target.getBoundingClientRect();
    const size = [
      { inlineSize: contentRect.width, blockSize: contentRect.height },
    ];
    return {
      target,
      contentRect,
      borderBoxSize: size,
      contentBoxSize: size,
      devicePixelContentBoxSize: size,
    };
  });
  observer.callback(entries, observer);
}

/** Reports the current size of every observed element. */
function fireAllResizeObservers(): void {
  for (const observer of constructedResizeObservers) {
    fireResizeObserver(observer, observer.observed);
  }
}

/** Reports the current size of one element only. */
function fireResizeObserversOf(target: Element): void {
  for (const observer of constructedResizeObservers) {
    if (observer.observed.has(target)) {
      fireResizeObserver(observer, [target]);
    }
  }
}

type Row = {
  readonly id: string;
};

function rows(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => ({ id: `row-${index}` }));
}

function createTestList(
  data: readonly Row[],
  listRef: React.RefObject<LegendListRef | null>,
) {
  return (
    <LegendList
      ref={listRef}
      data={data}
      estimatedItemSize={90}
      getItemType={() => "assistant"}
      keyExtractor={(item) => item.id}
      recycleItems={false}
      renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
    />
  );
}

const TALL_ROW_ID = "tall";

/** `ChatTimeline`'s own maintain configuration, on a bare list. The transcript
 *  never passes the library's `maintainScrollAtEnd` (it owns bottom-follow
 *  itself), so the only maintain behavior under test is MVCP. */
function createTranscriptList(
  data: readonly Row[],
  listRef: React.RefObject<LegendListRef | null>,
  maintainVisibleContentPosition: MaintainVisibleContentPositionConfig<Row>,
) {
  return (
    <LegendList
      ref={listRef}
      data={data}
      estimatedItemSize={90}
      getFixedItemSize={(item) =>
        item.id === TALL_ROW_ID ? 5 * ITEM_HEIGHT_PX : undefined
      }
      getItemType={() => "assistant"}
      keyExtractor={(item) => item.id}
      maintainScrollAtEndThreshold={0}
      maintainVisibleContentPosition={maintainVisibleContentPosition}
      recycleItems={false}
      renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
    />
  );
}

/** Every row starts exactly where the previous one ends. A row whose offset
 *  was computed from a size a sibling has already invalidated paints on top of
 *  that sibling. */
function positionGapsAndSizes(list: LegendListRef): {
  readonly gaps: number[];
  readonly sizes: number[];
} {
  const state = list.getState();
  const gaps: number[] = [];
  const sizes: number[] = [];
  for (let index = 0; index < 11; index += 1) {
    gaps.push(
      measured(state.positionAtIndex(index + 1)) -
        measured(state.positionAtIndex(index)),
    );
    sizes.push(measured(state.sizeAtIndex(index)));
  }
  return { gaps, sizes };
}

describe("LegendList estimate recovery", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: ControllableResizeObserver,
    });
    installLegendListViewportMetrics();
    installLegendListTestClock();
  });

  afterEach(() => {
    cleanup();
    restoreLegendListTestClock();
  });

  it("refreshes never-measured cached estimates after the live item-type average converges", async () => {
    const listRef = createRef<LegendListRef | null>();
    const dataChangedEstimates: number[] = [];
    const { rerender } = render(createTestList(rows(50), listRef));
    act(() => {
      fireAllResizeObservers();
    });
    await settleLegendList();

    const list = listRef.current;
    if (list === null) throw new Error("LegendList ref did not mount");

    const captureDataChangedEstimate = (position: number): void => {
      dataChangedEstimates.push(
        position - measured(list.getState().positionAtIndex(50)),
      );
    };

    // Thresholds are expressed against the settled measurement rather than
    // pixel constants, so the assertions describe the ratio the guard keys
    // on (a cached estimate more than 2x off the live average is stale) and
    // not the harness's row height.
    const measuredSize = list.getState().getAverageItemSizes()
      .assistant.average;
    const grosslyOff = measuredSize * 10;

    // An offscreen row reports a grossly oversized measurement - the shape a
    // hidden/collapsed pane produces. Nothing re-measures it while it stays
    // outside the render window, so the live type average keeps that value.
    act(() => {
      list.setItemSize("row-45", { height: measuredSize * 1_000, width: 800 });
    });
    const poisonedAverage = list.getState().getAverageItemSizes().assistant;
    expect(poisonedAverage.average).toBeGreaterThan(grosslyOff);

    // Rows appended while that average stands cache it as their estimate.
    // They are never measured, so nothing revisits them on its own.
    rerender(createTestList(rows(60), listRef));
    await settleLegendList();

    const poisonedEstimate =
      measured(list.getState().positionAtIndex(51)) -
      measured(list.getState().positionAtIndex(50));
    expect(poisonedEstimate).toBeGreaterThan(grosslyOff);

    act(() => {
      list.setItemSize("row-45", { height: measuredSize, width: 800 });
    });
    const recoveredAverage = list.getState().getAverageItemSizes().assistant;
    expect(recoveredAverage.average).toBeLessThan(measuredSize * 2);

    const stopCapturing = list
      .getState()
      .listenToPosition("row-51", captureDataChangedEstimate);
    rerender(createTestList(rows(61), listRef));
    stopCapturing();

    expect(dataChangedEstimates).toHaveLength(1);
    expect(dataChangedEstimates[0]).toBeLessThan(measuredSize * 2);
  });

  it("rejects a zero-width vertical item measurement", async () => {
    const listRef = createRef<LegendListRef | null>();
    render(createTestList(rows(20), listRef));
    await settleLegendList();

    const list = listRef.current;
    if (list === null) throw new Error("LegendList ref did not mount");
    const sizeBefore = list.getState().sizes.get("row-10");
    const averageBefore = list.getState().getAverageItemSizes().assistant;

    act(() => {
      list.setItemSize("row-10", { height: 85_195, width: 0 });
    });

    expect(list.getState().sizes.get("row-10")).toBe(sizeBefore);
    expect(list.getState().getAverageItemSizes().assistant).toEqual(
      averageBefore,
    );
  });

  // The follow latch records a row by `keyAtIndex` and later looks its top up
  // with `positionByKey`. The list's id for a row is the extractor's string,
  // or, when the list has no extractor, the index as a string, so the key
  // from `keyAtIndex` has to find the row through the lookups in both cases.
  describe("a row key read with keyAtIndex", () => {
    it("finds the same row through positionByKey when the list has a key extractor", async () => {
      const listRef = createRef<LegendListRef | null>();
      render(createTestList(rows(12), listRef));
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      const state = list.getState();

      for (const index of [0, 5, 11]) {
        expect(state.keyAtIndex(index)).toBe(`row-${index}`);
        expect(state.positionByKey(state.keyAtIndex(index))).toBe(
          measured(state.positionAtIndex(index)),
        );
      }
    });

    it("finds the same row through positionByKey when the list has no key extractor", async () => {
      const listRef = createRef<LegendListRef | null>();
      render(
        <LegendList
          ref={listRef}
          data={rows(12)}
          estimatedItemSize={90}
          getItemType={() => "assistant"}
          recycleItems={false}
          renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
        />,
      );
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      const state = list.getState();

      for (const index of [0, 5, 11]) {
        expect(state.keyAtIndex(index)).toBe(String(index));
        expect(state.positionByKey(state.keyAtIndex(index))).toBe(
          measured(state.positionAtIndex(index)),
        );
      }
      // Distinct rows resolve to distinct tops, so the lookup is not
      // answering with one row's position for every key.
      expect(state.positionByKey(state.keyAtIndex(5))).toBeGreaterThan(
        measured(state.positionByKey(state.keyAtIndex(0))),
      );
    });
  });

  it("cancels consecutive imperative scrolls without rebinding the browser canceller", async () => {
    const listRef = createRef<LegendListRef | null>();
    render(createTestList(rows(20), listRef));
    await settleLegendList();

    const list = listRef.current;
    if (list === null) throw new Error("LegendList ref did not mount");

    const clearTimeout = globalThis.clearTimeout;
    const clearTimeoutSpy = vi
      .spyOn(globalThis, "clearTimeout")
      .mockImplementation(function receiverCheckedClearTimeout(
        this: unknown,
        handle: NodeJS.Timeout | string | number | undefined,
      ): void {
        if (this !== undefined && this !== globalThis) {
          throw new TypeError("Illegal invocation");
        }
        clearTimeout(handle);
      });

    try {
      void list.scrollToIndex({ animated: false, index: 18 });
      const replacementScroll = list.scrollToIndex({
        animated: false,
        index: 19,
      });
      const replacementSettled =
        expect(replacementScroll).resolves.toBeUndefined();
      await advanceLegendListTime(100);

      await replacementSettled;
    } finally {
      clearTimeoutSpy.mockRestore();
    }
  });

  /**
   * Every row has to start exactly where the previous one ends: a position
   * computed from a size that a sibling's later measurement has already
   * invalidated paints two rows on top of each other. This holds the
   * invariant when several rows remeasure in the same frame, the shape a
   * streaming transcript produces. It is a guard, not a reproduction - jsdom
   * applies these measurements deterministically, so it stays green on a
   * library build that overlaps rows in a real browser.
   */
  it("keeps row positions contiguous when several rows grow in one frame", async () => {
    const listRef = createRef<LegendListRef | null>();
    render(createTestList(rows(12), listRef));
    await settleLegendList();

    const list = listRef.current;
    if (list === null) throw new Error("LegendList ref did not mount");

    const measuredSize = list.getState().getAverageItemSizes()
      .assistant.average;
    act(() => {
      for (const index of [2, 3, 4]) {
        list.setItemSize(`row-${index}`, {
          height: measuredSize * 3,
          width: 800,
        });
      }
    });

    const { gaps, sizes } = positionGapsAndSizes(list);
    expect(gaps).toEqual(sizes);
  });

  /**
   * A streaming reply hands the list a structurally-changed array on every
   * token while the row it is appending to keeps growing. Both halves land in
   * the same commit, so the offsets of the rows after the growing one have to
   * be rewritten before the browser paints - the browser has already laid that
   * row out at its new height, and any row still carrying its previous offset
   * paints inside the grown row's band.
   *
   * The two cases below are the same sequence under the two MVCP
   * configurations. They pin the channel the transcript selects for a
   * same-key token and, in the second case, hold the reproduction that made
   * it necessary - so this stays a regression suite rather than a description
   * of current behavior. The parked-anchor describe that follows pins the
   * other arm, and the two together are why the channel is chosen per commit
   * instead of being turned off outright.
   */
  describe("streaming growth after a data change", () => {
    async function streamTokenThenGrowRow(
      maintainVisibleContentPosition: MaintainVisibleContentPositionConfig<Row>,
    ): Promise<LegendListRef> {
      const listRef = createRef<LegendListRef | null>();
      const { rerender } = render(
        createTranscriptList(rows(12), listRef, maintainVisibleContentPosition),
      );
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      const measuredSize = list.getState().getAverageItemSizes()
        .assistant.average;

      // One token: same keys, fresh row objects. With no `itemsAreEqual` the
      // library reads that as a structural data change, exactly as a live
      // transcript does on every token.
      rerender(
        createTranscriptList(rows(12), listRef, maintainVisibleContentPosition),
      );
      act(() => {
        list.setItemSize("row-3", { height: measuredSize * 3, width: 800 });
      });
      return list;
    }

    it("rewrites positions in the same commit under the transcript's config", async () => {
      const list = await streamTokenThenGrowRow({ data: false, size: true });

      const { gaps, sizes } = positionGapsAndSizes(list);
      expect(gaps).toEqual(sizes);
    });

    it("leaves positions a frame stale once the data channel arms the MVCP anchor lock", async () => {
      const list = await streamTokenThenGrowRow({ data: true, size: true });

      // The lock is armed by the data change and holds for 300ms, re-armed by
      // every further token. While it is held the library stops recalculating
      // positions inline and defers the pass to an animation frame, so the row
      // after the grown one still carries its previous offset.
      const stale = positionGapsAndSizes(list);
      expect(stale.gaps).not.toEqual(stale.sizes);

      await advanceLegendListFrames(1);

      const settled = positionGapsAndSizes(list);
      expect(settled.gaps).toEqual(settled.sizes);
    });
  });

  /**
   * The other half of the contract. A transcript is not append-only: rows are
   * removed when a settled turn's last segment is suppressed, moved when a
   * setup card reaches its anchor, and dropped when a steer nests into its
   * assistant turn or a branch edit lands. A reader parked below one of those
   * has nothing else holding their place - the scroller sets
   * `overflow-anchor: none`, so the browser's own anchoring is off - which is
   * what the data channel is for, and why it is selected rather than removed.
   */
  describe("a row removed above a parked reader", () => {
    const ANCHOR_KEY = "row-22";

    async function viewportOffsetAcrossRemoval(
      maintainVisibleContentPosition: MaintainVisibleContentPositionConfig<Row>,
    ): Promise<{ readonly before: number; readonly after: number }> {
      const listRef = createRef<LegendListRef | null>();
      const data = rows(40);
      const { rerender } = render(
        createTranscriptList(data, listRef, maintainVisibleContentPosition),
      );
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      // Park the reader well down the list, detached from both edges. The
      // scroll promise settles on the virtual clock, so it is fired here and
      // awaited by the settle below rather than directly.
      act(() => {
        void list.scrollToIndex({ animated: false, index: 20 });
      });
      await settleLegendList();

      const offsetOf = (): number => {
        const state = list.getState();
        const position = state.positionByKey(ANCHOR_KEY);
        if (position === undefined) {
          throw new Error(`${ANCHOR_KEY} left the list`);
        }
        return position - state.scroll;
      };
      const before = offsetOf();

      // A row ABOVE the parked one disappears. Everything below it shifts up
      // by that row's height unless the scroll offset is corrected to match.
      rerender(
        createTranscriptList(
          data.filter((row) => row.id !== "row-5"),
          listRef,
          maintainVisibleContentPosition,
        ),
      );
      await settleLegendList();

      return { after: offsetOf(), before };
    }

    it("holds the parked row at the same viewport offset with the data channel on", async () => {
      const { before, after } = await viewportOffsetAcrossRemoval({
        data: true,
        size: true,
      });

      expect(after).toBeCloseTo(before, 0);
    });

    it("shifts the parked row when the data channel is off", async () => {
      const { before, after } = await viewportOffsetAcrossRemoval({
        data: false,
        size: true,
      });

      // The regression a blanket `data: false` would have shipped: the reader
      // is moved by the height of the row that vanished above them.
      expect(after).not.toBeCloseTo(before, 0);
    });
  });

  /**
   * Companion to "refreshes never-measured cached estimates..." above, for
   * the transcript's OTHER maintain configuration: a same-key, content-only
   * commit (`{data: false, size: true}` - what `chat-timeline.tsx` sends
   * for the accepted-message/first-token pass, when the row key sequence
   * did not change; see quote-send-scroll-position.test.tsx). The test
   * above only proves a poisoned estimate recovers across an APPEND
   * (`{data: true}`, key sequence changed). A production fix for a
   * detached reader's position moving on the same-key commit must not
   * "fix" it by leaving a stale cached estimate frozen there forever - this
   * proves recovery still reaches a never-individually-measured row on
   * that commit too.
   */
  describe("estimate recovery across a same-key (data: false) commit", () => {
    it("recovers a poisoned estimate through a same-key content commit, not only through an append", async () => {
      const listRef = createRef<LegendListRef | null>();
      const sameKeyMvcp: MaintainVisibleContentPositionConfig<Row> = {
        data: false,
        size: true,
      };
      const data = rows(50);
      const { rerender } = render(
        createTranscriptList(data, listRef, sameKeyMvcp),
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      // A genuinely measured baseline, mirroring "refreshes never-measured
      // cached estimates..." above - `sizeAtIndex` reads `sizesKnown`
      // (measured-only) and is `undefined` for row-40 below, which this
      // test deliberately never measures, so it cannot supply this value.
      const measuredSize = list.getState().getAverageItemSizes()
        .assistant.average;

      const effectiveSizeAt = (index: number): number => {
        const state = list.getState();
        return (
          measured(state.positionAtIndex(index + 1)) -
          measured(state.positionAtIndex(index))
        );
      };

      // Poison the live average through a row this test never mounts or
      // scrolls near, exactly as "refreshes never-measured cached
      // estimates..." above does with row-45 - a row close to the top
      // (like row-10) sits inside the render+buffer window a top-mounted
      // list actually draws, so its own real (unmocked) layout-effect
      // measurement re-fires on every rerender and overwrites this poke
      // back to the flat 90px default; row-45 stays outside that window.
      act(() => {
        list.setItemSize("row-45", {
          height: measuredSize * 1_000,
          width: 800,
        });
      });
      const poisonedAverage = list.getState().getAverageItemSizes().assistant;
      expect(poisonedAverage.average).toBeGreaterThan(measuredSize * 10);

      // A same-key, content-only rerender - new row objects, same ids - is
      // exactly what an accepted-message/token commit looks like; it goes
      // through the same `{data: false, size: true}` config the transcript
      // selects for it.
      rerender(
        createTranscriptList(
          data.map((row) => ({ ...row })),
          listRef,
          sameKeyMvcp,
        ),
      );
      await settleLegendList();

      expect(effectiveSizeAt(40)).toBeGreaterThan(measuredSize * 10);

      // Heal the poisoning row back to a normal size.
      act(() => {
        list.setItemSize("row-45", { height: measuredSize, width: 800 });
      });
      const recoveredAverage = list.getState().getAverageItemSizes().assistant;
      expect(recoveredAverage.average).toBeLessThan(measuredSize * 2);

      // Another same-key, content-only rerender under the same
      // `{data: false}` config: row-40's effective size must not stay
      // frozen at the poisoned value - it should reflect the healed
      // average, exactly as the append-direction test above requires of an
      // appended row.
      rerender(
        createTranscriptList(
          data.map((row) => ({ ...row })),
          listRef,
          sameKeyMvcp,
        ),
      );
      await settleLegendList();

      expect(effectiveSizeAt(40)).toBeLessThan(measuredSize * 2);
    });
  });

  /**
   * A reader parked near the end of a long list has many never-measured rows
   * above them, each holding a cached estimate. When the type average then
   * jumps, a scroll-driven pass maintains no visible content position, so
   * replacing those estimates would move every row below them - the reader
   * included - with nothing to compensate. That pass has to keep the cached
   * estimates; the next pass that does maintain the position refreshes them.
   */
  describe("a scroll-driven pass after the type average jumps", () => {
    it("holds the row at the top of the reader's view instead of re-estimating the rows above", async () => {
      const listRef = createRef<LegendListRef | null>();
      // End-aligned like the transcript: the rows near the top are never
      // rendered or measured, so each caches the estimate from mount time.
      render(
        <LegendList
          ref={listRef}
          data={rows(70)}
          estimatedItemSize={90}
          getItemType={() => "assistant"}
          initialScrollAtEnd
          keyExtractor={(item) => item.id}
          maintainScrollAtEndThreshold={0}
          maintainVisibleContentPosition={{ data: false, size: true }}
          recycleItems={false}
          renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
        />,
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      const measuredSize = list.getState().getAverageItemSizes()
        .assistant.average;

      // row-69 sits at the edge of the window and is not re-measured here, so
      // the average keeps whatever it is told.
      act(() => {
        list.setItemSize("row-69", {
          height: measuredSize * 20,
          width: 800,
        });
      });
      await settleLegendList();
      // Past the factor of two at which a cached estimate counts as stale,
      // but small enough that the position pass still reaches the reader's
      // rows from the top. The unmeasured rows above the view are the ones
      // that re-estimate.
      expect(
        list.getState().getAverageItemSizes().assistant.average,
      ).toBeGreaterThan(measuredSize * 2);

      // A one-pixel change to a row far above the window records the lowest
      // changed index without running a pass, so the next pass recomputes
      // every position from the top - the shape a real timeline reaches
      // whenever an earlier row remeasures.
      act(() => {
        list.setItemSize("row-0", { height: measuredSize + 1, width: 800 });
      });
      await settleLegendList();

      const scrollBefore = list.getState().scroll;

      // Far enough to leave the range the list already calculated, or the
      // scroll event would not run a position pass at all, and short of the
      // top.
      const SCROLL_TARGET = 30 * measuredSize;

      // The row that will sit at the top of the reader's view after the
      // scroll. Rows below the view's bottom edge may re-estimate, since the
      // reader cannot see them move; this row is what the reader is looking at.
      const state = list.getState();
      let anchorIndex = 0;
      while (measured(state.positionAtIndex(anchorIndex)) < SCROLL_TARGET) {
        anchorIndex += 1;
      }
      const offsetOf = (): number => {
        const current = list.getState();
        return measured(current.positionAtIndex(anchorIndex)) - current.scroll;
      };
      const before = offsetOf();

      const scrollNode = list.getScrollableNode();
      act(() => {
        scrollNode.scrollTop = SCROLL_TARGET;
        scrollNode.dispatchEvent(new Event("scroll"));
      });
      await settleLegendList();

      const scrolled = list.getState().scroll - scrollBefore;
      expect(scrolled).toBe(SCROLL_TARGET - scrollBefore);
      // Within a few px: only the scroll and row-0's pixel may move the row
      // at the top of the reader's view, not a re-estimate of the unmeasured
      // rows above it.
      expect(offsetOf()).toBeCloseTo(before - scrolled, -1);
    });
  });

  /**
   * A transcript is end-aligned, so the rows near its top are never rendered
   * or measured and each caches the estimate from mount time. Once the type
   * average has jumped those estimates are stale, and any pass that
   * re-estimates them moves every row below them, the reader's included. A
   * pass that anchors nothing has to keep them.
   */
  describe("a pass that maintains no visible content position", () => {
    function endAlignedList(
      count: number,
      listRef: React.RefObject<LegendListRef | null>,
    ) {
      return (
        <LegendList
          ref={listRef}
          data={rows(count)}
          estimatedItemSize={90}
          getItemType={() => "assistant"}
          initialScrollAtEnd
          keyExtractor={(item) => item.id}
          maintainScrollAtEndThreshold={0}
          maintainVisibleContentPosition={{ data: false, size: true }}
          recycleItems={false}
          renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
        />
      );
    }

    /** Mounts end-aligned, then pushes the type average past twice the cached
     *  estimate of the never-measured rows above the window. */
    async function mountWithStaleEstimates(
      listRef: React.RefObject<LegendListRef | null>,
    ) {
      const view = render(endAlignedList(70, listRef));
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      const measuredSize = list.getState().getAverageItemSizes()
        .assistant.average;
      act(() => {
        list.setItemSize("row-69", {
          height: measuredSize * 60,
          width: 800,
        });
      });
      await settleLegendList();
      expect(
        list.getState().getAverageItemSizes().assistant.average,
      ).toBeGreaterThan(measuredSize * 2);
      return { list, measuredSize, rerender: view.rerender };
    }

    it("an append that MVCP does not anchor keeps the unmeasured rows above the view at their estimates", async () => {
      const listRef = createRef<LegendListRef | null>();
      const { list, measuredSize, rerender } =
        await mountWithStaleEstimates(listRef);

      // Park the reader well above the end, with the unmeasured rows between
      // the top of the list and the view.
      const SCROLL_TARGET = 30 * measuredSize;
      const scrollNode = list.getScrollableNode();
      act(() => {
        scrollNode.scrollTop = SCROLL_TARGET;
        scrollNode.dispatchEvent(new Event("scroll"));
      });
      await settleLegendList();

      const state = list.getState();
      let anchorIndex = 0;
      while (measured(state.positionAtIndex(anchorIndex)) < state.scroll) {
        anchorIndex += 1;
      }
      const offsetOf = (): number => {
        const current = list.getState();
        return measured(current.positionAtIndex(anchorIndex)) - current.scroll;
      };
      const before = offsetOf();

      // `{data: false}` anchors nothing for a data change, so the rows above
      // the view are the only thing that could move the reader's row.
      rerender(endAlignedList(71, listRef));
      await settleLegendList();

      expect(offsetOf()).toBeCloseTo(before, -1);
    });

    it("the settled re-layout after an end request leaves the rows above the view alone", async () => {
      const listRef = createRef<LegendListRef | null>();
      const { list, measuredSize } = await mountWithStaleEstimates(listRef);

      // Park the reader above the end, then ask for the end.
      const scrollNode = list.getScrollableNode();
      act(() => {
        scrollNode.scrollTop = 30 * measuredSize;
        scrollNode.dispatchEvent(new Event("scroll"));
      });
      await settleLegendList();

      const rowCount = 70;
      const positionsBefore = Array.from({ length: rowCount }, (_, index) =>
        measured(list.getState().positionAtIndex(index)),
      );

      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await settleLegendList();

      // The settled pass after an end request anchors nothing, so it must
      // keep the estimate of every unmeasured row the reader has left above
      // the view.
      const after = list.getState();
      const movedAboveView = positionsBefore.flatMap((before, index) =>
        before < after.scroll && after.positionAtIndex(index) !== before
          ? [index]
          : [],
      );
      expect(movedAboveView).toEqual([]);
    });
  });

  /**
   * The transcript mounts end-aligned (`initialScrollAtEnd`), and rows
   * appended while it is still at the end re-arm that bootstrap. A reader who
   * wheels up in that window gets a pass the library runs with
   * `doMVCP: true`, but no anchor is prepared while the bootstrap is active,
   * so the position pass must not treat itself as anchored: re-estimating the
   * unmeasured rows above the reader there moves every row below them with
   * nothing to compensate.
   */
  describe("a pass during a re-armed initial-scroll bootstrap", () => {
    it("keeps the reader's row where it was instead of re-estimating the rows above", async () => {
      const listRef = createRef<LegendListRef | null>();
      const endAlignedList = (count: number) => (
        <LegendList
          ref={listRef}
          data={rows(count)}
          estimatedItemSize={90}
          getItemType={() => "assistant"}
          initialScrollAtEnd
          keyExtractor={(item) => item.id}
          maintainScrollAtEndThreshold={0}
          maintainVisibleContentPosition={{ data: true, size: true }}
          recycleItems={false}
          renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
        />
      );
      const { rerender } = render(endAlignedList(70));
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      const measuredSize = list.getState().getAverageItemSizes()
        .assistant.average;

      // Appending while end-aligned re-arms the bootstrap. The new rows are
      // never measured here, so it stays active through the steps below.
      rerender(endAlignedList(72));

      // The reader wheels up from the end.
      const scrollNode = list.getScrollableNode();
      act(() => {
        scrollNode.scrollTop = list.getState().scroll - 1_500;
        scrollNode.dispatchEvent(new Event("scroll"));
      });

      // The average jumps through a measured row at the end, below the reader.
      act(() => {
        list.setItemSize("row-69", {
          height: measuredSize * 1_000,
          width: 800,
        });
      });
      expect(
        list.getState().getAverageItemSizes().assistant.average,
      ).toBeGreaterThan(measuredSize * 10);

      // A one-pixel change to a row far above the window records the lowest
      // changed index without running a pass, so the next pass recomputes
      // every position from the top.
      act(() => {
        list.setItemSize("row-0", { height: measuredSize + 1, width: 800 });
      });

      const anchorKey = "row-47";
      const positionBefore = list.getState().positionByKey(anchorKey);
      if (positionBefore === undefined) {
        throw new Error("The anchor row is not in the list");
      }

      // A row in the window remeasures: the pass the library runs with
      // `doMVCP: true`, while the bootstrap is still active.
      act(() => {
        list.setItemSize("row-70", { height: measuredSize + 1, width: 800 });
      });
      await advanceLegendListFrames(1);

      const positionAfter = list.getState().positionByKey(anchorKey);
      if (positionAfter === undefined) {
        throw new Error("The anchor row is not in the list");
      }
      // Only row-0's pixel may move the row, not a re-estimate of the rows
      // above it.
      expect(Math.abs(positionAfter - positionBefore)).toBeLessThan(5);
    });
  });

  /**
   * While an animated scroll is in flight, MVCP adjustments are held instead
   * of moving the scroller. The reader's wheel ends that command, and the
   * held adjust then lands as an absolute write. The wheel has already moved
   * the scroller by then, but its scroll event has not reached the list, so
   * the write has to start from the scroller's offset: from the list's
   * lagging `state.scroll` it would put the reader back where they were
   * before the wheel.
   */
  describe("a held MVCP adjust landed by the reader's wheel", () => {
    it("keeps the wheel's scroll the list has not seen yet", async () => {
      const listRef = createRef<LegendListRef | null>();
      render(
        createTranscriptList(rows(70), listRef, { data: false, size: true }),
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      act(() => {
        void list.scrollToIndex({ animated: false, index: 22 });
      });
      await settleLegendList();

      const measuredSize = list.getState().getAverageItemSizes()
        .assistant.average;
      // A smooth scroll that has not moved the scroller yet: the harness's
      // `scrollTo` would land the target at once and end the command.
      const scrollNode = list.getScrollableNode();
      const smoothScrollTo = vi
        .spyOn(scrollNode, "scrollTo")
        .mockImplementation(() => undefined);
      act(() => {
        void list.scrollToIndex({ animated: true, index: 20 });
      });
      await advanceLegendListFrames(3);

      // A row above the reader grows while the command is in flight. The
      // list holds that growth back as the anchor shift for the scroller.
      const sizeBefore = measured(list.getState().sizeAtIndex(19));
      act(() => {
        list.setItemSize("row-19", { height: measuredSize * 3, width: 800 });
      });
      const growth = measured(list.getState().sizeAtIndex(19)) - sizeBefore;
      expect(growth).toBeGreaterThan(0);

      // The reader's wheel moves the scroller; its scroll event has not
      // reached the list.
      const WHEEL_STEP = -100;
      const wheeledTo = scrollNode.scrollTop + WHEEL_STEP;
      scrollNode.scrollTop = wheeledTo;

      // From here the scroller takes the list's writes, as the harness does.
      smoothScrollTo.mockImplementation(
        (options: ScrollToOptions | number | undefined) => {
          if (typeof options === "object" && options.top !== undefined) {
            scrollNode.scrollTop = options.top;
          }
        },
      );
      let cancelled = false;
      act(() => {
        cancelled = list.cancelPendingScroll();
      });
      expect(cancelled).toBe(true);
      await advanceLegendListFrames(1);

      expect(scrollNode.scrollTop).toBeCloseTo(wheeledTo + growth, 0);
    });
  });

  /**
   * The initial scroll to the end leaves its end target standing so that a
   * resize keeps the reader at the tail. A reader who then scrolls up has left
   * the tail, and a layout change shortly after must not carry them back to
   * it. The footer is what keeps the target alive past the scroll event
   * itself: with a footer layout pending, a scroll away only retargets it, so
   * it is the reader's own scroll that has to retire it.
   */
  describe("a reader's scroll away from the end after the initial scroll to the end", () => {
    it("retires the end target: a later layout change leaves the reader where they are", async () => {
      const listRef = createRef<LegendListRef | null>();
      render(
        <LegendList
          ref={listRef}
          data={rows(70)}
          estimatedItemSize={90}
          getItemType={() => "assistant"}
          initialScrollAtEnd
          keyExtractor={(item) => item.id}
          ListFooterComponent={<div aria-hidden="true" />}
          maintainScrollAtEndThreshold={0}
          maintainVisibleContentPosition={{ data: false, size: true }}
          recycleItems={false}
          renderItem={({ item }) => <div data-index={item.id}>{item.id}</div>}
        />,
      );
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      const scrollNode = list.getScrollableNode();

      // The reader scrolls up from the end: one native scroll event.
      const readerOffset = scrollNode.scrollTop - 1_500;
      act(() => {
        scrollNode.scrollTop = readerOffset;
        scrollNode.dispatchEvent(new Event("scroll"));
      });
      await advanceLegendListFrames(2);
      expect(scrollNode.scrollTop).toBe(readerOffset);

      // The scroller's height changes, well inside the target's lifetime.
      vi.spyOn(scrollNode, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 500),
      );
      act(() => {
        fireResizeObserversOf(scrollNode);
      });
      await advanceLegendListFrames(10);

      expect(scrollNode.scrollTop).toBe(readerOffset);
    });
  });

  /**
   * Cancelling a reader-ended command must not take the runner that later
   * `scrollToEnd` commands go through: once it is gone, every later
   * `scrollToEnd` never runs, so its promise never settles and the view stays
   * where it was.
   */
  describe("a scrollToEnd after a cancelled one", () => {
    it("still lands at the end and settles", async () => {
      const listRef = createRef<LegendListRef | null>();
      render(
        createTranscriptList(rows(70), listRef, { data: false, size: true }),
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();

      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      // A scrollToEnd waiting for its commit, ended by the reader.
      let cancelled = false;
      act(() => {
        void list.scrollToEnd({ animated: false });
        cancelled = list.cancelPendingScroll();
      });
      expect(cancelled).toBe(true);
      await settleLegendList();

      act(() => {
        void list.scrollToIndex({ animated: false, index: 10 });
      });
      await settleLegendList();
      const scrollNode = list.getScrollableNode();
      const away = scrollNode.scrollTop;
      expect(away).toBeLessThan(
        scrollNode.scrollHeight - scrollNode.clientHeight - 1,
      );

      let settled = false;
      act(() => {
        void list.scrollToEnd({ animated: false }).then(() => {
          settled = true;
        });
      });
      await settleLegendList();

      expect(scrollNode.scrollTop).toBeGreaterThan(away);
      expect(list.getState().isAtEnd).toBe(true);
      expect(settled).toBe(true);
    });
  });

  /**
   * An end-aligned command keeps its landing correct as its target row grows:
   * the growth reaches the scroller as an adjust, which is how the transcript
   * stays pinned to a streaming reply. A loaded machine still holds that
   * command behind its layout when the reader presses Home, and the command
   * then no longer owns the view - the growth is far below where the reader
   * put themselves, and carrying them by it takes them off the top they asked
   * for. The two cases differ only in whether the reader moved.
   */
  describe("an end command whose target row grows", () => {
    /** The list at the end, with a `scrollToEnd` still held for its layout,
     *  as the transcript's follow correction issues on every growth. Its own
     *  write is mocked away; the returned `land` lets later writes through,
     *  which is how a scroll adjust reaches the scroller. */
    async function heldEndCommandAtTheEnd(): Promise<{
      readonly scrollNode: HTMLElement;
      readonly endBefore: number;
      readonly land: () => void;
      readonly resize: (index: number, delta: number) => number;
      readonly clampLikeBrowser: () => number;
    }> {
      const listRef = createRef<LegendListRef | null>();
      render(
        createTranscriptList(rows(70), listRef, { data: false, size: true }),
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();
      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");

      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await settleLegendList();
      const scrollNode = list.getScrollableNode();
      const endBefore = scrollNode.scrollTop;
      expect(endBefore).toBeGreaterThan(0);

      const held = vi
        .spyOn(scrollNode, "scrollTo")
        .mockImplementation(() => undefined);
      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await advanceLegendListFrames(1);

      return {
        clampLikeBrowser: () => {
          const furthest = Math.max(
            0,
            list.getState().contentLength - scrollNode.clientHeight,
          );
          if (scrollNode.scrollTop > furthest) {
            scrollNode.scrollTop = furthest;
            act(() => {
              scrollNode.dispatchEvent(new Event("scroll"));
            });
          }
          return scrollNode.scrollTop;
        },
        endBefore,
        resize: (index: number, delta: number) => {
          const before = measured(list.getState().sizeAtIndex(index));
          act(() => {
            list.setItemSize(`row-${String(index)}`, {
              height: before + delta,
              width: 800,
            });
          });
          return measured(list.getState().sizeAtIndex(index)) - before;
        },
        land: () => {
          held.mockImplementation(
            (options: ScrollToOptions | number | undefined) => {
              if (typeof options === "object" && options.top !== undefined) {
                scrollNode.scrollTop = options.top;
              }
            },
          );
        },
        scrollNode,
      };
    }

    /** The reader presses Home: an absolute write to the scroller, reported. */
    function pressHome(scrollNode: HTMLElement): void {
      scrollNode.scrollTop = 0;
      act(() => {
        scrollNode.dispatchEvent(new Event("scroll"));
      });
    }

    it("leaves the reader at the top they wrote, which the command did not", async () => {
      const { scrollNode, land, resize } = await heldEndCommandAtTheEnd();
      pressHome(scrollNode);
      land();

      expect(resize(69, 28)).toBeGreaterThan(0);
      await advanceLegendListFrames(3);

      expect(scrollNode.scrollTop).toBe(0);
    });

    // The command anchors on its own target row, so a row ABOVE that row is the
    // other route to the same symptom: the reader is nowhere near the growth,
    // and the target's own shift would carry them off the top just the same.
    it("leaves the reader at the top when a row above the target grows", async () => {
      const { scrollNode, land, resize } = await heldEndCommandAtTheEnd();
      pressHome(scrollNode);
      land();

      expect(resize(68, 28)).toBeGreaterThan(0);
      await advanceLegendListFrames(3);

      expect(scrollNode.scrollTop).toBe(0);
    });

    it("pins the view to the new end while that command still holds it", async () => {
      const { scrollNode, endBefore, land, resize } =
        await heldEndCommandAtTheEnd();
      land();

      // Nobody else moved the view, so the command still owns it: every growth
      // of its target row carries the view to the end that growth made. The
      // second one needs the command's own record of where it put the view to
      // have come along with the first, or it reads the view as somebody
      // else's.
      const first = resize(69, 28);
      await advanceLegendListFrames(3);
      expect(scrollNode.scrollTop).toBe(endBefore + first);

      const second = resize(69, 28);
      await advanceLegendListFrames(3);
      expect(scrollNode.scrollTop).toBe(endBefore + first + second);
    });

    // An instant `scrollToEnd` issued from the end writes where the view
    // already is. It still has to stay held while its target row grows.
    it("follows a last row that grows right after an instant command that moved nothing", async () => {
      const listRef = createRef<LegendListRef | null>();
      render(
        createTranscriptList(rows(70), listRef, { data: false, size: true }),
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();
      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await settleLegendList();
      const scrollNode = list.getScrollableNode();
      const endBefore = scrollNode.scrollTop;
      expect(endBefore).toBeGreaterThan(0);

      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await advanceLegendListFrames(1);
      expect(scrollNode.scrollTop).toBe(endBefore);
      const before = measured(list.getState().sizeAtIndex(69));
      act(() => {
        list.setItemSize("row-69", { height: before + 28, width: 800 });
      });
      const grown = measured(list.getState().sizeAtIndex(69)) - before;
      expect(grown).toBeGreaterThan(0);
      await advanceLegendListFrames(3);

      expect(scrollNode.scrollTop).toBe(endBefore + grown);
    });

    // A row above the target can also take the content below the view. The list
    // then moves the view to the clamped end by writing its own offset, with no
    // adjust to carry the command's record along, and a browser clamps its
    // scroller to the same place and reports it (jsdom has no layout, so the
    // test does what the browser would). The reader is following a streaming
    // reply throughout, and the row that shrank grows back: they have to be at
    // the end it ends up at.
    it("keeps pinning after a row above the target shrank the content", async () => {
      const { scrollNode, endBefore, land, resize, clampLikeBrowser } =
        await heldEndCommandAtTheEnd();
      land();

      const shrunk = resize(68, -28);
      expect(shrunk).toBeLessThan(0);
      await advanceLegendListFrames(3);
      expect(clampLikeBrowser()).toBe(endBefore + shrunk);

      expect(resize(69, 28)).toBeGreaterThan(0);
      await advanceLegendListFrames(3);
      expect(scrollNode.scrollTop).toBe(endBefore);
    });

    // A row above the target moves the target itself, so the view travels by
    // that shift as well. That shift has to come along too, or the command
    // reads every later growth as somebody else's and the pin to a streaming
    // reply dies after the first row above it settles its estimate.
    it("keeps pinning after a row above the target has moved the view", async () => {
      const { scrollNode, endBefore, land, resize } =
        await heldEndCommandAtTheEnd();
      land();

      const above = resize(68, 28);
      await advanceLegendListFrames(3);
      expect(scrollNode.scrollTop).toBe(endBefore + above);

      const tail = resize(69, 28);
      await advanceLegendListFrames(3);
      expect(scrollNode.scrollTop).toBe(endBefore + above + tail);
    });
  });

  // Rows that load above the end can fold into fewer, so the row an end command
  // was sent to stands at a lower index in the new data than in the command.
  describe("a command when the new data has fewer rows", () => {
    const config = { data: true, size: true };
    const foldedRows = Array.from({ length: 40 }, (_, index) => ({
      id: `fold-${index}`,
    }));

    function writeScrollTop(scrollNode: HTMLElement) {
      return (options: ScrollToOptions | number | undefined): void => {
        if (typeof options === "object" && options.top !== undefined) {
          scrollNode.scrollTop = options.top;
        }
      };
    }

    async function mountRows(): Promise<{
      readonly list: LegendListRef;
      readonly give: (data: readonly Row[]) => void;
    }> {
      const listRef = createRef<LegendListRef | null>();
      const { rerender } = render(
        createTranscriptList(rows(70), listRef, config),
      );
      act(() => {
        fireAllResizeObservers();
      });
      await settleLegendList();
      const list = listRef.current;
      if (list === null) throw new Error("LegendList ref did not mount");
      return {
        list,
        give: (data) => {
          rerender(createTranscriptList(data, listRef, config));
        },
      };
    }

    /** The list at the end, with a `scrollToEnd` still held for its layout. */
    async function mountUnderEndCommand() {
      const { list, give } = await mountRows();
      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await settleLegendList();
      const scrollNode = list.getScrollableNode();
      const held = vi
        .spyOn(scrollNode, "scrollTo")
        .mockImplementation(() => undefined);
      act(() => {
        void list.scrollToEnd({ animated: false });
      });
      await advanceLegendListFrames(1);
      return { list, give, scrollNode, held };
    }

    it("keeps the row it was sent to drawn, and the content as long as its rows", async () => {
      const { list, give } = await mountUnderEndCommand();
      const lastRow = document.querySelector('[data-index="row-69"]');
      expect(lastRow).not.toBeNull();

      give([...foldedRows, ...rows(70).slice(62)]);
      expect(list.getState().contentLength).toBe(48 * ITEM_HEIGHT_PX);

      // A row that came with the new data is measured at another height, and
      // the list picks the rows to draw from the length it holds.
      act(() => {
        list.setItemSize("fold-39", { height: 30, width: 800 });
      });
      expect(list.getState().end).toBe(47);
      expect(document.querySelector('[data-index="row-69"]')).toBe(lastRow);
    });

    it("goes to the new last row when the row it was sent to is gone", async () => {
      const { list, give } = await mountUnderEndCommand();

      give([...foldedRows, ...rows(69).slice(62)]);

      expect(list.getState().contentLength).toBe(47 * ITEM_HEIGHT_PX);
      expect(list.getState().end).toBe(46);
    });

    it("goes to the new last row when fresh rows follow the ones that stay", async () => {
      const { list, give, scrollNode, held } = await mountUnderEndCommand();
      held.mockImplementation(writeScrollTop(scrollNode));

      const fresh = ["fresh-0", "fresh-1", "fresh-2"].map((id) => ({ id }));
      give([...foldedRows.slice(0, 38), ...rows(69).slice(62), ...fresh]);

      const end = 48 * ITEM_HEIGHT_PX - scrollNode.clientHeight;
      expect(list.getState().scroll).toBe(end);
      expect(scrollNode.scrollTop).toBe(end);
      expect(list.getState().end).toBe(47);
    });

    it.each([
      {
        name: "gone",
        end: [{ id: "row-66" }, { id: TALL_ROW_ID }],
        grows: "row-66",
      },
      {
        name: "kept",
        end: [{ id: TALL_ROW_ID }, { id: "row-69" }],
        grows: "row-65",
      },
    ])(
      "leaves a reader who has scrolled up on their row, with the command's own $name",
      async ({ end, grows }) => {
        const { list, give, scrollNode, held } = await mountUnderEndCommand();
        held.mockImplementation(writeScrollTop(scrollNode));
        const commandOffset = scrollNode.scrollTop;
        act(() => {
          scrollNode.scrollTop = commandOffset - ITEM_HEIGHT_PX;
          fireEvent.scroll(scrollNode);
        });

        // The new first row takes the reader's row down by one, so their view
        // stands at the offset the command was sent to.
        const data = [{ id: "insert" }, ...rows(66), ...end];
        give(data);

        expect(list.getState().scroll).toBe(commandOffset);
        expect(scrollNode.scrollTop).toBe(commandOffset);

        // Nor is a row dropped below theirs a reason to move them.
        give([{ id: "insert" }, ...rows(66), { id: TALL_ROW_ID }]);
        expect(list.getState().scroll).toBe(commandOffset);
        expect(scrollNode.scrollTop).toBe(commandOffset);
        give(data);

        // Growth below the reader's row is not theirs to follow.
        act(() => {
          list.setItemSize(grows, { height: 2 * ITEM_HEIGHT_PX, width: 800 });
        });
        expect(list.getState().scroll).toBe(commandOffset);
        expect(scrollNode.scrollTop).toBe(commandOffset);
      },
    );

    it.each([
      { name: "gone", data: rows(48) },
      { name: "kept", data: [...foldedRows, ...rows(70).slice(62)] },
    ])(
      "leaves a reader whose scroll is not reported yet, with its row $name",
      async ({ data }) => {
        const { list, give, scrollNode, held } = await mountUnderEndCommand();
        held.mockImplementation(writeScrollTop(scrollNode));
        scrollNode.scrollTop = 0;

        give(data);

        expect(scrollNode.scrollTop).toBe(0);

        // No later pass takes them back before the report either.
        act(() => {
          list.setItemSize(data[1].id, {
            height: 2 * ITEM_HEIGHT_PX,
            width: 800,
          });
        });
        give(data.slice(1));

        expect(scrollNode.scrollTop).toBe(0);
      },
    );

    it("goes to the new end when the rows after it are dropped", async () => {
      const { list, give, scrollNode, held } = await mountUnderEndCommand();
      held.mockImplementation(writeScrollTop(scrollNode));

      give(rows(48));

      // Row 47 stands where it stood, so nothing but the end moved.
      const end = 48 * ITEM_HEIGHT_PX - scrollNode.clientHeight;
      expect(list.getState().scroll).toBe(end);
      expect(list.getState().end).toBe(47);
    });

    it("counts the size of a replaced last row once", async () => {
      const { list, give, scrollNode, held } = await mountUnderEndCommand();
      held.mockImplementation(writeScrollTop(scrollNode));
      act(() => {
        list.setItemSize("row-69", { height: ITEM_HEIGHT_PX + 28, width: 800 });
      });
      await advanceLegendListFrames(3);
      const end = 70 * ITEM_HEIGHT_PX - scrollNode.clientHeight;
      expect(scrollNode.scrollTop).toBe(end + 28);

      give([...rows(69), { id: "fresh" }]);
      await advanceLegendListFrames(3);

      expect(list.getState().contentLength).toBe(70 * ITEM_HEIGHT_PX);
      expect(list.getState().scroll).toBe(end);
    });

    it.each([
      { name: "as many rows", kept: rows(69) },
      { name: "fewer rows", kept: [...foldedRows, ...rows(69).slice(62)] },
    ])("follows a new last row that grows, in $name", async ({ kept }) => {
      const { list, give, scrollNode, held } = await mountUnderEndCommand();
      const data = [...kept, { id: "fresh" }];
      give(data);
      const end = data.length * ITEM_HEIGHT_PX - scrollNode.clientHeight;
      // jsdom has no layout, so the test clamps the scroller as a browser does.
      scrollNode.scrollTop = Math.min(scrollNode.scrollTop, end);
      held.mockImplementation(writeScrollTop(scrollNode));

      act(() => {
        list.setItemSize("fresh", {
          height: ITEM_HEIGHT_PX + 28,
          width: 800,
        });
      });
      await advanceLegendListFrames(3);

      expect(scrollNode.scrollTop).toBe(end + 28);
    });

    /** The list at row 50, with the command to it still held for its layout. */
    async function mountUnderRowCommand() {
      const { list, give } = await mountRows();
      const scrollNode = list.getScrollableNode();
      vi.spyOn(scrollNode, "scrollTo").mockImplementation(
        writeScrollTop(scrollNode),
      );
      act(() => {
        void list.scrollToIndex({
          index: 50,
          viewPosition: 0,
          animated: false,
        });
      });
      await advanceLegendListFrames(1);
      expect(list.getState().scroll).toBe(50 * ITEM_HEIGHT_PX);
      return { list, give };
    }

    it("goes to the end when the row it was sent to and all rows on screen are gone", async () => {
      const { list, give } = await mountUnderRowCommand();

      give([...foldedRows, ...rows(70).slice(62)]);

      const end = 48 * ITEM_HEIGHT_PX - list.getScrollableNode().clientHeight;
      expect(list.getState().scroll).toBe(end);
      expect(list.getState().end).toBe(47);
    });

    it("keeps the rows on screen in place when only the row it was sent to is gone", async () => {
      const { list, give } = await mountUnderRowCommand();
      const next = document.querySelector('[data-index="row-51"]');
      expect(next).not.toBeNull();

      give([...foldedRows.slice(0, 30), ...rows(70).slice(51)]);

      // Row 51 stood one row below the top of the view, and is now row 30.
      expect(list.getState().scroll).toBe(29 * ITEM_HEIGHT_PX);
      expect(document.querySelector('[data-index="row-51"]')).toBe(next);
    });

    it.each([
      { name: "kept", data: [...rows(28), ...rows(70).slice(50)] },
      { name: "gone", data: [...rows(30), ...rows(70).slice(51)] },
    ])(
      "leaves a reader at the top whose scroll is not reported yet, with its row $name",
      async ({ data }) => {
        const { list, give } = await mountUnderRowCommand();
        const scrollNode = list.getScrollableNode();
        scrollNode.scrollTop = 0;

        give(data);

        expect(scrollNode.scrollTop).toBe(0);

        // No later pass takes them back before the report either.
        act(() => {
          list.setItemSize(data[1].id, {
            height: 2 * ITEM_HEIGHT_PX,
            width: 800,
          });
        });
        give(data.slice(1));

        expect(scrollNode.scrollTop).toBe(0);
      },
    );

    it("stays within the content when the rows above the view are dropped", async () => {
      const { list, give } = await mountUnderRowCommand();

      // Row 51 is the first row now, and it stood one row below the view's top.
      give(rows(70).slice(51));

      expect(list.getState().scroll).toBe(0);
    });

    it("keeps no anchor from before the jump once its row is gone", async () => {
      const { list, give } = await mountRows();
      // New data at the top leaves a lock on the first row.
      give(rows(71));
      const scrollNode = list.getScrollableNode();
      vi.spyOn(scrollNode, "scrollTo").mockImplementation(
        writeScrollTop(scrollNode),
      );
      act(() => {
        void list.scrollToIndex({
          index: 50,
          viewPosition: 0,
          animated: false,
        });
      });
      const kept = [{ id: "first" }, ...rows(10), ...rows(71).slice(51)];
      give(kept);
      const scroll = list.getState().scroll;
      expect(scroll).toBe(10 * ITEM_HEIGHT_PX);

      give([...kept, { id: "last" }]);

      expect(list.getState().scroll).toBe(scroll);
    });

    it("draws the new last rows at once when an animated command is on its way", async () => {
      const { list, give } = await mountRows();
      const scrollNode = list.getScrollableNode();
      vi.spyOn(scrollNode, "scrollTo").mockImplementation(() => undefined);
      act(() => {
        void list.scrollToEnd({ animated: true });
      });
      await advanceLegendListFrames(1);
      act(() => {
        scrollNode.scrollTop = 5000;
        fireEvent.scroll(scrollNode);
      });
      expect(list.getState().scroll).toBe(5000);

      give([...foldedRows, ...rows(70).slice(62)]);

      expect(list.getState().end).toBe(47);
    });

    it("leaves the view on its rows while an animated command has yet to reach the end", async () => {
      const { list, give } = await mountRows();
      vi.spyOn(list.getScrollableNode(), "scrollTo").mockImplementation(
        () => undefined,
      );
      act(() => {
        void list.scrollToEnd({ animated: true });
      });
      await advanceLegendListFrames(1);

      give([...foldedRows, ...rows(70).slice(62)]);

      expect(list.getState().contentLength).toBe(48 * ITEM_HEIGHT_PX);
      expect(list.getState().start).toBe(0);
      // Drawn at its own place, with no part of the fold waiting to move it.
      const first = document.querySelector('[data-index="fold-0"]');
      expect(first?.parentElement?.style.top).toBe("0px");
    });
  });
});
