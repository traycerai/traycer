import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

/** Shared with N-new: within this many px of the top, new rows insert live
 * and the scroll-anchor correction must not run. */
export const NOTIFICATION_CENTER_SCROLL_TOP_THRESHOLD_PX = 8;

const FEED_ROW_ATTRIBUTE = "notificationId";
const DEPARTING_ATTR = "data-notification-departing";
const LIVE_ROW_SELECTOR = `[data-notification-id]:not([${DEPARTING_ATTR}])`;
const SCROLL_IDLE_SETTLE_MS = 120;

export interface NotificationCenterScrollAnchorInput {
  /** The rendered feed order (Needs you, Attention, Recent) - must match
   * DOM order exactly, since anchoring reads row positions by `feedId`. */
  readonly orderedFeedIds: ReadonlyArray<string>;
}

export interface NotificationCenterScrollAnchorResult {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  /** Within the 8px top threshold - callers gate N-new baseline joins and
   * this hook's own compensation on the same flag so neither logic drifts
   * from the other's idea of "at top". */
  readonly isAtTop: boolean;
  /** True during an active user/programmatic scroll gesture; used to suspend
   * layout projection while virtual rows recycle on scroll frames. */
  readonly isScrolling: boolean;
  /** Re-checks the visible anchor after a virtual window commits rows. */
  readonly syncVisibleAnchor: (renderedOrder: ReadonlyArray<string>) => void;
  readonly scrollToTop: () => void;
}

interface FeedRowMetrics {
  readonly offsetTopPx: number;
  readonly heightPx: number;
}

interface AnchorSnapshot {
  readonly feedId: string;
  readonly offsetTopPx: number;
}

interface StoredAnchorState {
  readonly anchor: AnchorSnapshot;
  readonly elementRef: WeakRef<HTMLElement> | null;
  readonly orderedFeedIds: ReadonlyArray<string>;
  readonly scrollTop: number;
}

type FeedOrder = ReadonlyArray<string>;

interface ActiveScrollState {
  readonly active: boolean;
  readonly orderedFeedIds: FeedOrder;
}

interface TimerRef {
  current: number | null;
}

function clearIdleTimer(timerRef: TimerRef): void {
  if (timerRef.current === null) return;
  window.clearTimeout(timerRef.current);
  timerRef.current = null;
}

function sameFeedOrder(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** One DOM read of every rendered row's position relative to the scrollport,
 * keyed by `feedId` - a single pass instead of one `querySelector` per
 * candidate row. */
export function collectFeedRowMetrics(
  scrollEl: HTMLElement,
): ReadonlyMap<string, FeedRowMetrics> {
  const scrollRect = scrollEl.getBoundingClientRect();
  const metrics = new Map<string, FeedRowMetrics>();
  const rows = scrollEl.querySelectorAll<HTMLElement>(LIVE_ROW_SELECTOR);
  rows.forEach((row) => {
    const feedId = row.dataset[FEED_ROW_ATTRIBUTE];
    if (feedId === undefined) return;
    const rowRect = row.getBoundingClientRect();
    metrics.set(feedId, {
      offsetTopPx: rowRect.top - scrollRect.top,
      heightPx: rowRect.height,
    });
  });
  return metrics;
}

/** The first row (in render order) that is at least partially below the
 * scrollport's top edge - the topmost visible or partially-visible row. */
export function findFirstVisibleAnchor(
  orderedFeedIds: ReadonlyArray<string>,
  metrics: ReadonlyMap<string, FeedRowMetrics>,
): AnchorSnapshot | null {
  for (const feedId of orderedFeedIds) {
    const row = metrics.get(feedId);
    if (row === undefined) continue;
    if (row.offsetTopPx + row.heightPx > 0) {
      return { feedId, offsetTopPx: row.offsetTopPx };
    }
  }
  return null;
}

/**
 * `scrollTop` delta to keep the surviving anchor row visually fixed: the
 * same row if it survived, else the nearest surviving successor from its
 * prior position, else the nearest surviving predecessor. `null` when
 * nothing from the prior order survives at all.
 */
export function computeScrollAnchorCorrectionPx(input: {
  readonly previousAnchor: AnchorSnapshot;
  readonly previousOrderedFeedIds: ReadonlyArray<string>;
  readonly currentMetrics: ReadonlyMap<string, FeedRowMetrics>;
  /** scrollTop at the moment `previousAnchor` was captured, and now - folded
   * into the correction so a user scroll between commits isn't mistaken for
   * content shift and undone. */
  readonly previousScrollTop: number;
  readonly currentScrollTop: number;
}): number | null {
  const {
    previousAnchor,
    previousOrderedFeedIds,
    currentMetrics,
    previousScrollTop,
    currentScrollTop,
  } = input;
  const scrollDeltaPx = currentScrollTop - previousScrollTop;
  const exact = currentMetrics.get(previousAnchor.feedId);
  if (exact !== undefined) {
    return exact.offsetTopPx - previousAnchor.offsetTopPx + scrollDeltaPx;
  }
  const anchorIndex = previousOrderedFeedIds.indexOf(previousAnchor.feedId);
  if (anchorIndex === -1) return null;
  for (let i = anchorIndex + 1; i < previousOrderedFeedIds.length; i += 1) {
    const successor = currentMetrics.get(previousOrderedFeedIds[i]);
    if (successor !== undefined) {
      return successor.offsetTopPx - previousAnchor.offsetTopPx + scrollDeltaPx;
    }
  }
  for (let i = anchorIndex - 1; i >= 0; i -= 1) {
    const predecessor = currentMetrics.get(previousOrderedFeedIds[i]);
    if (predecessor !== undefined) {
      return (
        predecessor.offsetTopPx - previousAnchor.offsetTopPx + scrollDeltaPx
      );
    }
  }
  return null;
}

function captureStoredAnchor(
  scrollEl: HTMLElement,
  orderedFeedIds: ReadonlyArray<string>,
  metrics: ReadonlyMap<string, FeedRowMetrics>,
  scrollTop: number,
): StoredAnchorState | null {
  const nextAnchor = findFirstVisibleAnchor(orderedFeedIds, metrics);
  if (nextAnchor === null) return null;
  const element = scrollEl.querySelector<HTMLElement>(
    `[data-notification-id="${CSS.escape(nextAnchor.feedId)}"]:not([${DEPARTING_ATTR}])`,
  );
  return {
    anchor: nextAnchor,
    elementRef: element === null ? null : new WeakRef(element),
    orderedFeedIds,
    scrollTop,
  };
}

function isStoredAnchorStillVisible(
  scrollEl: HTMLElement,
  previous: StoredAnchorState | null,
): boolean {
  if (previous === null) return false;
  const element = previous.elementRef?.deref() ?? null;
  if (element === null || !element.isConnected) return false;
  if (element.hasAttribute(DEPARTING_ATTR)) return false;
  if (scrollEl.scrollTop === previous.scrollTop) return true;
  const scrollRect = scrollEl.getBoundingClientRect();
  const rowRect = element.getBoundingClientRect();
  return rowRect.bottom > scrollRect.top && rowRect.top < scrollRect.bottom;
}

function useScrollIdleTracker(orderedFeedIds: FeedOrder): {
  readonly isScrolling: boolean;
  readonly markScrolling: (currentOrder: FeedOrder) => void;
  readonly clearPendingIdle: () => void;
} {
  const idleTimerRef = useRef<number | null>(null);
  const [scrollState, setScrollState] = useState<ActiveScrollState>(() => ({
    active: false,
    orderedFeedIds,
  }));
  const clearPendingIdle = useCallback(() => {
    clearIdleTimer(idleTimerRef);
  }, []);
  const markScrolling = useCallback((currentOrder: FeedOrder) => {
    setScrollState((current) =>
      current.active && current.orderedFeedIds === currentOrder
        ? current
        : { active: true, orderedFeedIds: currentOrder },
    );
    clearIdleTimer(idleTimerRef);
    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null;
      setScrollState((current) =>
        current.active
          ? { active: false, orderedFeedIds: current.orderedFeedIds }
          : current,
      );
    }, SCROLL_IDLE_SETTLE_MS);
  }, []);
  const isScrolling =
    scrollState.active &&
    sameFeedOrder(scrollState.orderedFeedIds, orderedFeedIds);
  return { isScrolling, markScrolling, clearPendingIdle };
}

/**
 * Preserves the reader's visual place across live insertions, lifecycle
 * moves (read/resolution), and pagination: `overflow-anchor: none` stops the
 * browser's own heuristic from double-applying this explicit correction.
 * Each commit that changes `orderedFeedIds` re-measures every rendered row,
 * corrects `scrollTop` against the anchor captured from the PRIOR commit
 * (falling back to the nearest surviving successor, then predecessor, if
 * that exact row disappeared), then captures a fresh anchor for the next
 * commit. When a long virtualized scroll unmounts the previously captured
 * anchor row, re-captures from the newly mounted visible window so a later
 * live arrival never mistakes the virtualized gap for content shift.
 */
export function useNotificationCenterScrollAnchor(
  input: NotificationCenterScrollAnchorInput,
): NotificationCenterScrollAnchorResult {
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<StoredAnchorState | null>(null);
  const committedOrderRef = useRef<FeedOrder | null>(null);
  const lastScrollTopRef = useRef(0);
  const [isAtTop, setIsAtTop] = useState(true);
  const idle = useScrollIdleTracker(input.orderedFeedIds);
  const { markScrolling, clearPendingIdle } = idle;

  useLayoutEffect(() => {
    const scrollEl = scrollRef.current;
    if (scrollEl === null) {
      committedOrderRef.current = input.orderedFeedIds;
      return;
    }
    let metrics = collectFeedRowMetrics(scrollEl);
    const previous = anchorRef.current;
    let currentScrollTop = scrollEl.scrollTop;
    if (
      previous !== null &&
      currentScrollTop > NOTIFICATION_CENTER_SCROLL_TOP_THRESHOLD_PX
    ) {
      const correction = computeScrollAnchorCorrectionPx({
        previousAnchor: previous.anchor,
        previousOrderedFeedIds: previous.orderedFeedIds,
        currentMetrics: metrics,
        previousScrollTop: previous.scrollTop,
        currentScrollTop,
      });
      if (correction !== null && correction !== 0) {
        const beforeCorrectionTop = currentScrollTop;
        scrollEl.scrollTop += correction;
        currentScrollTop = scrollEl.scrollTop;
        lastScrollTopRef.current = currentScrollTop;
        if (currentScrollTop !== beforeCorrectionTop) {
          metrics = collectFeedRowMetrics(scrollEl);
        }
      }
    }
    anchorRef.current = captureStoredAnchor(
      scrollEl,
      input.orderedFeedIds,
      metrics,
      currentScrollTop,
    );
    committedOrderRef.current = input.orderedFeedIds;
  }, [input.orderedFeedIds]);

  const syncVisibleAnchor = useCallback(
    (renderedOrder: ReadonlyArray<string>) => {
      const committedOrder = committedOrderRef.current;
      if (committedOrder === null || renderedOrder !== committedOrder) return;
      const scrollEl = scrollRef.current;
      if (scrollEl === null) return;
      const top = scrollEl.scrollTop;
      if (top <= NOTIFICATION_CENTER_SCROLL_TOP_THRESHOLD_PX) return;
      if (isStoredAnchorStillVisible(scrollEl, anchorRef.current)) return;
      const metrics = collectFeedRowMetrics(scrollEl);
      anchorRef.current = captureStoredAnchor(
        scrollEl,
        committedOrder,
        metrics,
        top,
      );
    },
    [],
  );

  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (scrollEl === null) return;
    function syncAtTop(top: number): void {
      setIsAtTop(top <= NOTIFICATION_CENTER_SCROLL_TOP_THRESHOLD_PX);
    }
    function handleScroll(): void {
      if (scrollEl === null) return;
      const top = scrollEl.scrollTop;
      syncAtTop(top);
      const currentOrder = committedOrderRef.current;
      if (top !== lastScrollTopRef.current && currentOrder !== null) {
        lastScrollTopRef.current = top;
        markScrolling(currentOrder);
      }
      if (currentOrder !== null) {
        syncVisibleAnchor(currentOrder);
      }
    }
    lastScrollTopRef.current = scrollEl.scrollTop;
    syncAtTop(scrollEl.scrollTop);
    scrollEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      clearPendingIdle();
      scrollEl.removeEventListener("scroll", handleScroll);
    };
  }, [clearPendingIdle, markScrolling, syncVisibleAnchor]);

  const scrollToTop = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  return {
    scrollRef,
    isAtTop,
    isScrolling: idle.isScrolling,
    syncVisibleAnchor,
    scrollToTop,
  };
}
