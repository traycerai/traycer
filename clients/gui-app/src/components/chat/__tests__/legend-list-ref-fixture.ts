import type { LegendListRef, LegendListState } from "@legendapp/list/react";

/** Throws if ever actually invoked. */
function notImplemented(): never {
  throw new Error("not implemented in this test double");
}

/** A list's rows and where they sit, over a state otherwise at rest. */
export function makeFakeListState(list: {
  readonly rowTops: ReadonlyMap<string, number>;
  readonly contentLength: number;
  readonly rowElements: ReadonlyMap<string, HTMLElement>;
  readonly renderedEnd: number | null;
  readonly rowSizes: ReadonlyMap<string, number>;
}) {
  const { rowTops, contentLength, rowElements, renderedEnd, rowSizes } = list;
  const keys = [...rowTops.keys()];
  const state: LegendListState = {
    activeStickyIndex: -1,
    contentLength,
    data: keys,
    elementAtIndex: (index) => rowElements.get(keys[index]) ?? null,
    end: renderedEnd ?? keys.length - 1,
    endBuffered: 0,
    isAtEnd: false,
    isAtStart: false,
    isNearEnd: false,
    isNearStart: false,
    isEndReached: false,
    isStartReached: false,
    isWithinMaintainScrollAtEndThreshold: false,
    getAverageItemSizes: () => ({}),
    indexByKey: (key) => {
      const index = keys.indexOf(key);
      return index === -1 ? undefined : index;
    },
    keyAtIndex: (index) => keys[index],
    listen: () => () => undefined,
    listenToPosition: () => () => undefined,
    positionAtIndex: (index) => rowTops.get(keys[index]),
    positionByKey: (key) => rowTops.get(key),
    scroll: 0,
    scrollAdjustPending: 0,
    scrollLength: 0,
    scrollVelocity: 0,
    // The list answers `sizesKnown.get(...)`, so a row it has never
    // measured has no size - it does not fall back to the estimate it lays
    // the row out with, and it answers `undefined` rather than a number.
    sizeAtIndex: (index) => rowSizes.get(keys[index]),
    sizes: new Map(),
    start: 0,
    startBuffered: 0,
  };
  return state;
}

/** A real, uncast `LegendListRef` over `node`: it answers its node and state,
 *  and every other member throws. A test overrides the ones it exercises. */
export function makeUnimplementedListRef(
  node: HTMLDivElement,
  getState: () => LegendListState,
): LegendListRef {
  return {
    cancelPendingScroll: notImplemented,
    cancelPendingEndScroll() {
      return this.cancelPendingScroll();
    },
    getRowExtent: notImplemented,
    setRowReserve: notImplemented,
    recordRowLanding: () => undefined,
    clearCaches: notImplemented,
    flashScrollIndicators: notImplemented,
    getAnimatableRef: () => node,
    getNativeScrollRef: () => node,
    getScrollableNode: () => node,
    getScrollResponder: () => null,
    getState,
    reportContentInset: notImplemented,
    recheckReaderAnchor: notImplemented,
    retireReaderAnchor: notImplemented,
    holdTouchScroll: () => () => undefined,
    scrollIndexIntoView: notImplemented,
    scrollItemIntoView: notImplemented,
    scrollToEnd: notImplemented,
    scrollToIndex: notImplemented,
    scrollToItem: notImplemented,
    scrollToOffset: notImplemented,
    setItemSize: notImplemented,
    setScrollProcessingEnabled: notImplemented,
    setVisibleContentAnchorOffset: notImplemented,
  };
}
