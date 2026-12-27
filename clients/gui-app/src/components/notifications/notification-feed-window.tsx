import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  defaultRangeExtractor,
  measureElement as measureRenderedElement,
  useVirtualizer,
  type Range,
  type Rect,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { AnimatePresence } from "motion/react";
import { NeedsYouItem } from "@/components/notifications/needs-you-item";
import { NotificationRow } from "@/components/notifications/notification-row";
import type { NotificationFeedTraversal } from "@/hooks/notifications/use-notification-feed-keyboard-navigation";
import { useNotificationFeedPresence } from "@/hooks/notifications/use-notification-feed-presence";
import {
  feedRowPlacement,
  NEEDS_YOU_ROW_ESTIMATE_PX,
  NEEDS_YOU_WINDOW_THRESHOLD,
  NOTIFICATION_FEED_ROW_ESTIMATE_PX,
  NOTIFICATION_FEED_ROW_OVERSCAN,
  NOTIFICATION_FEED_SEPARATOR_ESTIMATE_PX,
  NOTIFICATION_FEED_SEPARATOR_STICKY_PX,
  NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX,
  NOTIFICATION_FEED_UNMEASURED_WIDTH_PX,
  stuckTemporalGroup,
  TEMPORAL_GROUP_LABEL,
  type NotificationFeedItem,
  type NotificationFeedRowItem,
} from "@/lib/notifications/notification-feed-window-model";
import { cn } from "@/lib/utils";
import { type MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { NeedsYouItem as NeedsYouItemData } from "@/stores/notifications/needs-you-items";

type FeedVirtualizer<TItem extends Element> = Virtualizer<
  HTMLDivElement,
  TItem
>;

const SEPARATOR_CLASS =
  "sticky top-5 z-10 bg-popover px-4 py-1 text-micro text-muted-foreground/60 first:mt-0";

/**
 * The in-flow separator gets its full-bleed bar from `ul.-mx-4`. This stand-in
 * is outside that list, so it pulls itself out the same way. The negative
 * margin is the separator's own box, `py-1` plus the micro line height, not
 * the 28px row estimate: a taller pull covers the row underneath.
 */
const STUCK_SEPARATOR_CLASS = cn(
  SEPARATOR_CLASS,
  "-mx-4 -mb-[calc(0.5rem+var(--text-micro--line-height))]",
);

const NO_MOUNTED_KEYS: ReadonlySet<string> = new Set();
const NO_VIRTUAL_ITEMS: readonly VirtualItem[] = [];

export interface NotificationFeedWindowBindings {
  readonly scrollElement: HTMLDivElement | null;
  readonly pendingFocusRef: NotificationFeedTraversal["pendingFocusRef"];
  readonly registerScroller: NotificationFeedTraversal["registerScroller"];
  readonly suspendLayout: boolean;
  readonly onWindowCommit: () => void;
}

interface NotificationFeedWindowProps {
  readonly items: readonly NotificationFeedItem[];
  readonly bindings: NotificationFeedWindowBindings;
  /** Attention rows fade out where they were. Recent rows never did. */
  readonly preserveRowExit: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  /** Draws a row that is not a notification, by the feed id its section gave it. */
  readonly drawOther: ((feedId: string) => ReactNode) | undefined;
}

function initialNotificationFeedViewportPx(): number {
  if (typeof window !== "undefined" && window.innerHeight > 0) {
    return Math.min(
      window.innerHeight,
      NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX,
    );
  }
  return NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX;
}

function observeNotificationFeedRect<TItem extends Element>(
  instance: FeedVirtualizer<TItem>,
  cb: (rect: Rect) => void,
): void | (() => void) {
  const element = instance.scrollElement;
  if (element === null) return;
  const targetWindow = instance.targetWindow;
  const publish = (): void => {
    const width = element.offsetWidth;
    const rawHeight = element.offsetHeight;
    const viewportCap =
      targetWindow !== null && targetWindow.innerHeight > 0
        ? targetWindow.innerHeight
        : Number.POSITIVE_INFINITY;
    const height =
      rawHeight > 0
        ? Math.min(rawHeight, viewportCap)
        : NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX;
    cb({
      width: width > 0 ? width : NOTIFICATION_FEED_UNMEASURED_WIDTH_PX,
      height,
    });
  };
  publish();
  if (
    targetWindow === null ||
    typeof targetWindow.ResizeObserver !== "function"
  ) {
    return;
  }
  const observer = new targetWindow.ResizeObserver(publish);
  observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Writes the offset and emits `scroll`. jsdom's `scrollTo` often does neither,
 * and the virtualizer only learns the offset from the scroll event — which is
 * also what lets a keypress mount and focus its target before the handler
 * returns.
 */
function scrollNotificationFeed<TItem extends Element>(
  offset: number,
  options: {
    readonly adjustments?: number;
    readonly behavior?: "auto" | "smooth" | "instant";
  },
  instance: FeedVirtualizer<TItem>,
): void {
  const element = instance.scrollElement;
  if (element === null) return;
  const top = offset + (options.adjustments ?? 0);
  const behavior = options.behavior === "smooth" ? "smooth" : "auto";
  // jsdom's elements have no `scrollTo`. The virtualizer calls this on every
  // measurement pass, so a missing method must not throw. Dispatch only when
  // the offset actually changes: a scroll event during the virtualizer's own
  // layout effect asks React to flushSync while it is already rendering.
  if (typeof element.scrollTo === "function") {
    element.scrollTo({ top, behavior });
  }
  if (element.scrollTop === top) return;
  element.scrollTop = top;
  element.dispatchEvent(new Event("scroll"));
}

/** A jsdom row measures 0, which would otherwise mount the entire list. */
function measureNotificationFeedItem<TItem extends Element>(
  element: TItem,
  entry: ResizeObserverEntry | undefined,
  instance: FeedVirtualizer<TItem>,
): number {
  const measured = measureRenderedElement(element, entry, instance);
  if (measured > 0) return measured;
  const index = instance.indexFromElement(element);
  if (index < 0) return NOTIFICATION_FEED_ROW_ESTIMATE_PX;
  return instance.options.estimateSize(index);
}

function readFeedScrollMargin(
  scroller: HTMLDivElement,
  list: HTMLElement,
): number {
  return (
    list.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top +
    scroller.scrollTop
  );
}

function findScrollerChild(
  scroller: HTMLDivElement,
  target: HTMLElement,
): Element | null {
  let current: Element | null = target;
  while (current !== null && current.parentElement !== scroller) {
    current = current.parentElement;
  }
  return current;
}

function collectPrecedingMarginTargets(
  scroller: HTMLDivElement,
  list: HTMLElement,
): Set<Element> {
  const hostChild = findScrollerChild(scroller, list);
  const targets = new Set<Element>();
  for (const child of scroller.children) {
    if (child === hostChild) break;
    targets.add(child);
  }
  const parent = list.parentElement;
  if (parent !== null && parent !== scroller) {
    for (const sibling of parent.children) {
      if (sibling === list) break;
      targets.add(sibling);
    }
  }
  return targets;
}

/**
 * Content above the list (an earlier section, a status banner, a new-arrivals
 * pill, or the section header) moves it without resizing the scrollport. Watch
 * only the scroller and preceding siblings — never the list itself or row
 * descendants inside it — and unobserve removed siblings so scrolling virtual
 * rows neither leaks observations nor triggers ResizeObserver feedback loops.
 */
function watchFeedScrollLayout(
  scroller: HTMLDivElement,
  list: HTMLElement,
  measure: () => void,
): () => void {
  if (typeof ResizeObserver !== "function") return () => undefined;
  const observer = new ResizeObserver(measure);
  observer.observe(scroller);
  const tracked = new Set<Element>();
  const syncTargets = (): void => {
    const nextTargets = collectPrecedingMarginTargets(scroller, list);
    for (const element of tracked) {
      if (!nextTargets.has(element)) {
        observer.unobserve(element);
        tracked.delete(element);
      }
    }
    for (const element of nextTargets) {
      if (!tracked.has(element)) {
        observer.observe(element);
        tracked.add(element);
      }
    }
  };
  syncTargets();
  const mutations = new MutationObserver(() => {
    syncTargets();
    measure();
  });
  mutations.observe(scroller, { childList: true });
  const parent = list.parentElement;
  if (parent !== null && parent !== scroller) {
    mutations.observe(parent, { childList: true });
  }
  return () => {
    observer.disconnect();
    mutations.disconnect();
    tracked.clear();
  };
}

function useNotificationFeedScrollMargin(
  scroller: HTMLDivElement | null,
  listRef: RefObject<HTMLElement | null>,
): number {
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (scroller === null || list === null) return;
    const measure = (): void => {
      const next = readFeedScrollMargin(scroller, list);
      setMargin((current) => (current === next ? current : next));
    };
    measure();
    return watchFeedScrollLayout(scroller, list, measure);
  }, [scroller, listRef]);
  return margin;
}

function drawnKeys(
  items: readonly NotificationFeedItem[],
  virtualItems: readonly VirtualItem[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const virtual of virtualItems) {
    const item = items.at(virtual.index);
    if (item === undefined) continue;
    keys.add(item.key);
  }
  return keys;
}

function focusedFeedIdFromTarget(
  container: HTMLElement | null,
  target: EventTarget | null,
): string | null {
  if (container === null || !(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>("[data-notification-id]");
  if (row === null || !container.contains(row)) return null;
  const feedId = row.dataset.notificationId;
  return feedId !== undefined && feedId.length > 0 ? feedId : null;
}

function useContainerFocusedFeedId(listRef: RefObject<HTMLElement | null>): {
  readonly focusedFeedId: string | null;
  readonly onFocusCapture: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlurCapture: (event: FocusEvent<HTMLElement>) => void;
} {
  const [focusedFeedId, setFocusedFeedId] = useState<string | null>(null);
  const onFocusCapture = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const next = focusedFeedIdFromTarget(listRef.current, event.target);
      if (next !== null) setFocusedFeedId(next);
    },
    [listRef],
  );
  const onBlurCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setFocusedFeedId(null);
  }, []);
  return { focusedFeedId, onFocusCapture, onBlurCapture };
}

function usePendingFeedFocus(
  listRef: RefObject<HTMLElement | null>,
  pendingFocusRef: NotificationFeedTraversal["pendingFocusRef"],
  virtualItems: readonly VirtualItem[],
): void {
  useLayoutEffect(() => {
    const feedId = pendingFocusRef.current;
    if (feedId === null || virtualItems.length === 0) return;
    const list = listRef.current;
    if (list === null) return;
    // An exiting Attention copy is not the live row. Leave the pending id so
    // the list that still contains it can scroll and focus that copy.
    const row = list.querySelector<HTMLElement>(
      `[data-notification-id="${CSS.escape(feedId)}"]:not([data-notification-departing])`,
    );
    if (row === null) return;
    pendingFocusRef.current = null;
    row.focus();
  }, [listRef, pendingFocusRef, virtualItems]);
}

function FeedSpacer(props: { readonly height: number }): ReactNode {
  if (props.height <= 0) return null;
  return (
    <li
      aria-hidden="true"
      className="shrink-0 overflow-hidden p-0"
      style={{ height: props.height }}
    />
  );
}

function NeedsYouSpacer(props: { readonly height: number }): ReactNode {
  if (props.height <= 0) return null;
  return (
    <div
      aria-hidden="true"
      className="shrink-0 overflow-hidden"
      style={{ height: props.height }}
    />
  );
}

function NotificationFeedRowSlot(props: {
  readonly item: NotificationFeedRowItem;
  readonly index: number;
  readonly measure: (element: HTMLLIElement | null) => void;
  readonly posInSet: number;
  readonly setSize: number;
  readonly preserveRowExit: boolean;
  readonly suspendLayout: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  readonly onExitComplete: (key: string) => void;
}): ReactNode {
  if (!props.preserveRowExit) {
    return (
      <NotificationRow
        feedId={props.item.feedId}
        highlightRelocation={props.item.highlightRelocation}
        suspendLayout={props.suspendLayout}
        onActivate={props.onActivate}
        onAcknowledge={props.onAcknowledge}
        virtual={{
          index: props.index,
          measure: props.measure,
          posInSet: props.posInSet,
          setSize: props.setSize,
        }}
      />
    );
  }
  return (
    <AnimatePresence
      initial={false}
      onExitComplete={() => props.onExitComplete(props.item.key)}
    >
      {props.item.departing ? null : (
        <NotificationRow
          key="row"
          feedId={props.item.feedId}
          highlightRelocation={props.item.highlightRelocation}
          suspendLayout={props.suspendLayout}
          onActivate={props.onActivate}
          onAcknowledge={props.onAcknowledge}
          virtual={{
            index: props.index,
            measure: props.measure,
            posInSet: props.posInSet,
            setSize: props.setSize,
          }}
        />
      )}
    </AnimatePresence>
  );
}

/**
 * A row that is not a notification, measured and numbered as one is, with the
 * same divider. Its section draws what is inside, edge to edge as a
 * notification row is.
 */
function NotificationFeedOtherSlot(props: {
  readonly index: number;
  readonly measure: (element: HTMLLIElement | null) => void;
  readonly posInSet: number;
  readonly setSize: number;
  readonly children: ReactNode;
}): ReactNode {
  const { measure } = props;
  const bind = useCallback(
    (element: HTMLLIElement | null) => {
      measure(element);
    },
    [measure],
  );
  return (
    <li
      ref={bind}
      data-index={props.index}
      aria-posinset={props.posInSet}
      aria-setsize={props.setSize}
      className="border-b border-border/60 last:border-b-0"
    >
      {props.children}
    </li>
  );
}

function NotificationFeedSeparator(props: {
  readonly item: Extract<NotificationFeedItem, { kind: "separator" }>;
  readonly index: number;
  readonly measure: (element: HTMLLIElement | null) => void;
}): ReactNode {
  const { item, index, measure } = props;
  // The virtualizer's measure reads its own refs. Calling it from this
  // callback keeps that read out of render, same as the chat tree's row shell.
  const bind = useCallback(
    (element: HTMLLIElement | null) => {
      measure(element);
    },
    [measure],
  );
  return (
    <li
      ref={bind}
      data-index={index}
      data-testid="notification-temporal-separator"
      className={SEPARATOR_CLASS}
    >
      {TEMPORAL_GROUP_LABEL[item.group]}
    </li>
  );
}

function extractPinnedIndexRange(
  range: Range,
  focusedIndex: number | undefined,
): number[] {
  const base = defaultRangeExtractor(range);
  if (focusedIndex === undefined || base.includes(focusedIndex)) return base;
  return [...base, focusedIndex].sort((left, right) => left - right);
}

function buildDirectNeedsYouRows(
  items: ReadonlyArray<NeedsYouItemData>,
  onActivate: (row: MergedNotificationRow) => void,
  dismissOf: NeedsYouDismissOf,
): ReactNode[] {
  return items.map((item) => (
    <NeedsYouItem
      key={item.row.feedId}
      item={item}
      index={undefined}
      measure={undefined}
      onActivate={onActivate}
      onDismiss={dismissOf(item)}
    />
  ));
}

function buildWindowedNeedsYouRows(input: {
  readonly items: ReadonlyArray<NeedsYouItemData>;
  readonly virtualItems: readonly VirtualItem[];
  readonly totalSize: number;
  readonly scrollMargin: number;
  readonly measure: (element: HTMLButtonElement | null) => void;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly dismissOf: NeedsYouDismissOf;
}): ReactNode[] {
  const rows: ReactNode[] = [];
  let cursorPx = 0;
  let previousIndex = -2;
  for (const virtual of input.virtualItems) {
    const item = input.items.at(virtual.index);
    if (item === undefined) continue;
    const localStart = Math.max(0, virtual.start - input.scrollMargin);
    const localEnd = Math.max(localStart, virtual.end - input.scrollMargin);
    const gapPx =
      virtual.index === previousIndex + 1
        ? 0
        : Math.max(0, localStart - cursorPx);
    if (gapPx > 0) {
      rows.push(
        <NeedsYouSpacer
          key={`spacer-before-${String(virtual.index)}`}
          height={gapPx}
        />,
      );
    }
    rows.push(
      <NeedsYouItem
        key={item.row.feedId}
        item={item}
        index={virtual.index}
        measure={input.measure}
        onActivate={input.onActivate}
        onDismiss={input.dismissOf(item)}
      />,
    );
    cursorPx = localEnd;
    previousIndex = virtual.index;
  }
  const trailingPx = Math.max(0, input.totalSize - cursorPx);
  if (trailingPx > 0) {
    rows.push(<NeedsYouSpacer key="spacer-after" height={trailingPx} />);
  }
  return rows;
}

function useNeedsYouVirtualizer(input: {
  readonly items: ReadonlyArray<NeedsYouItemData>;
  readonly windowed: boolean;
  readonly scrollElement: HTMLDivElement | null;
  readonly scrollMargin: number;
  readonly focusedFeedId: string | null;
  readonly registerScroller: NotificationFeedTraversal["registerScroller"];
}): {
  readonly virtualItems: readonly VirtualItem[];
  readonly totalSize: number;
  readonly measureElement: (element: HTMLButtonElement | null) => void;
} {
  const {
    items,
    windowed,
    scrollElement,
    scrollMargin,
    focusedFeedId,
    registerScroller,
  } = input;
  const indexByFeedId = useMemo(() => {
    const map = new Map<string, number>();
    if (!windowed) return map;
    items.forEach((item, index) => {
      map.set(item.row.feedId, index);
    });
    return map;
  }, [items, windowed]);
  const focusedIndex =
    windowed && focusedFeedId !== null
      ? indexByFeedId.get(focusedFeedId)
      : undefined;
  const extractRange = useCallback(
    (range: Range): number[] => extractPinnedIndexRange(range, focusedIndex),
    [focusedIndex],
  );
  const indexByFeedIdRef = useRef(indexByFeedId);
  const virtualizerRef = useRef<FeedVirtualizer<HTMLButtonElement> | null>(
    null,
  );
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLButtonElement>({
    count: windowed ? items.length : 0,
    enabled: windowed,
    getScrollElement: () => scrollElement,
    initialOffset: () => scrollElement?.scrollTop ?? 0,
    estimateSize: () => NEEDS_YOU_ROW_ESTIMATE_PX,
    overscan: NOTIFICATION_FEED_ROW_OVERSCAN,
    scrollMargin,
    rangeExtractor: extractRange,
    getItemKey: (index) => items.at(index)?.row.feedId ?? index,
    scrollToFn: scrollNotificationFeed,
    observeElementRect: observeNotificationFeedRect,
    measureElement: measureNotificationFeedItem,
    initialRect: {
      width: NOTIFICATION_FEED_UNMEASURED_WIDTH_PX,
      height: initialNotificationFeedViewportPx(),
    },
  });
  useLayoutEffect(() => {
    virtualizerRef.current = virtualizer;
    indexByFeedIdRef.current = indexByFeedId;
  });
  useLayoutEffect(() => {
    if (!windowed) return undefined;
    return registerScroller((feedId) => {
      const index = indexByFeedIdRef.current.get(feedId);
      const current = virtualizerRef.current;
      if (index === undefined || current === null) return false;
      current.scrollToIndex(index, { align: "auto" });
      return true;
    });
  }, [registerScroller, windowed]);
  return {
    virtualItems: windowed ? virtualizer.getVirtualItems() : NO_VIRTUAL_ITEMS,
    totalSize: windowed ? virtualizer.getTotalSize() : 0,
    measureElement: virtualizer.measureElement,
  };
}

/**
 * The drawer's `Needs you` list, drawn directly when short and windowed inside
 * the shared scrollport when large so hundreds of waiting prompts keep DOM row
 * counts bounded while remaining scrollable and reachable by keyboard.
 */
/** A Needs you row's dismissal, or `null` for a row that cannot be dismissed. */
export type NeedsYouDismissOf = (
  item: NeedsYouItemData,
) => ((item: NeedsYouItemData) => void) | null;

export function NeedsYouFeedWindow(props: {
  readonly items: ReadonlyArray<NeedsYouItemData>;
  readonly bindings: NotificationFeedWindowBindings;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly dismissOf: NeedsYouDismissOf;
}): ReactNode {
  const { items, bindings, onActivate, dismissOf } = props;
  const { scrollElement, pendingFocusRef, registerScroller, onWindowCommit } =
    bindings;
  const windowed = items.length > NEEDS_YOU_WINDOW_THRESHOLD;
  const listRef = useRef<HTMLDivElement>(null);
  const focus = useContainerFocusedFeedId(listRef);
  const scrollMargin = useNotificationFeedScrollMargin(
    windowed ? scrollElement : null,
    listRef,
  );
  const windowState = useNeedsYouVirtualizer({
    items,
    windowed,
    scrollElement,
    scrollMargin,
    focusedFeedId: focus.focusedFeedId,
    registerScroller,
  });
  usePendingFeedFocus(listRef, pendingFocusRef, windowState.virtualItems);
  useLayoutEffect(() => {
    if (windowed) onWindowCommit();
  }, [onWindowCommit, windowed, windowState.virtualItems]);
  const rows = windowed
    ? buildWindowedNeedsYouRows({
        items,
        virtualItems: windowState.virtualItems,
        totalSize: windowState.totalSize,
        scrollMargin,
        measure: windowState.measureElement,
        onActivate,
        dismissOf,
      })
    : buildDirectNeedsYouRows(items, onActivate, dismissOf);
  return (
    <div
      ref={listRef}
      className="-mx-2 flex flex-col"
      onFocusCapture={focus.onFocusCapture}
      onBlurCapture={focus.onBlurCapture}
    >
      {rows}
    </div>
  );
}

function resolveFocusedFeedIndex(
  focusedFeedId: string | null,
  items: readonly NotificationFeedItem[],
): number | undefined {
  if (focusedFeedId === null) return undefined;
  const index = items.findIndex(
    (item) => item.kind !== "separator" && item.feedId === focusedFeedId,
  );
  return index >= 0 ? index : undefined;
}

function renderFeedWindowItem(input: {
  readonly item: NotificationFeedItem | undefined;
  readonly index: number;
  readonly measure: (element: HTMLLIElement | null) => void;
  readonly positionByFeedId: ReadonlyMap<string, number>;
  readonly setSize: number;
  readonly preserveRowExit: boolean;
  readonly suspendLayout: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  readonly onExitComplete: (key: string) => void;
  readonly drawOther: ((feedId: string) => ReactNode) | undefined;
}): ReactNode {
  const { item, index, measure } = input;
  if (item === undefined) return null;
  if (item.kind === "separator") {
    return (
      <NotificationFeedSeparator
        key={item.key}
        item={item}
        index={index}
        measure={measure}
      />
    );
  }
  if (item.kind === "other") {
    return (
      <NotificationFeedOtherSlot
        key={item.key}
        index={index}
        measure={measure}
        posInSet={input.positionByFeedId.get(item.feedId) ?? 0}
        setSize={input.setSize}
      >
        {input.drawOther?.(item.feedId) ?? null}
      </NotificationFeedOtherSlot>
    );
  }
  return (
    <NotificationFeedRowSlot
      key={item.key}
      item={item}
      index={index}
      measure={measure}
      posInSet={input.positionByFeedId.get(item.feedId) ?? 0}
      setSize={input.setSize}
      preserveRowExit={input.preserveRowExit}
      suspendLayout={input.suspendLayout}
      onActivate={input.onActivate}
      onAcknowledge={input.onAcknowledge}
      onExitComplete={input.onExitComplete}
    />
  );
}

function buildWindowedFeedRows(input: {
  readonly presented: readonly NotificationFeedItem[];
  readonly virtualItems: readonly VirtualItem[];
  readonly totalSize: number;
  readonly scrollMargin: number;
  readonly measure: (element: HTMLLIElement | null) => void;
  readonly positionByFeedId: ReadonlyMap<string, number>;
  readonly setSize: number;
  readonly preserveRowExit: boolean;
  readonly suspendLayout: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  readonly onExitComplete: (key: string) => void;
  readonly drawOther: ((feedId: string) => ReactNode) | undefined;
}): ReactNode[] {
  const rows: ReactNode[] = [];
  let cursorPx = 0;
  let previousIndex = -2;
  for (const virtual of input.virtualItems) {
    const item = input.presented.at(virtual.index);
    if (item === undefined) continue;
    const localStart = Math.max(0, virtual.start - input.scrollMargin);
    const localEnd = Math.max(localStart, virtual.end - input.scrollMargin);
    const gapPx =
      virtual.index === previousIndex + 1
        ? 0
        : Math.max(0, localStart - cursorPx);
    if (gapPx > 0) {
      rows.push(
        <FeedSpacer
          key={`spacer-before-${String(virtual.index)}`}
          height={gapPx}
        />,
      );
    }
    rows.push(
      renderFeedWindowItem({
        item,
        index: virtual.index,
        measure: input.measure,
        positionByFeedId: input.positionByFeedId,
        setSize: input.setSize,
        preserveRowExit: input.preserveRowExit,
        suspendLayout: input.suspendLayout,
        onActivate: input.onActivate,
        onAcknowledge: input.onAcknowledge,
        onExitComplete: input.onExitComplete,
        drawOther: input.drawOther,
      }),
    );
    cursorPx = localEnd;
    previousIndex = virtual.index;
  }
  const trailingPx = Math.max(0, input.totalSize - cursorPx);
  if (trailingPx > 0) {
    rows.push(<FeedSpacer key="spacer-after" height={trailingPx} />);
  }
  return rows;
}

/**
 * One section of the notification feed, drawn as a window of rows inside the
 * center's existing scrollport. Spacers carry the unmounted height so date
 * separators stay sticky, the scroll anchor can still measure mounted rows,
 * and the last row keeps its divider until it really is the last.
 */
export function NotificationFeedWindow(
  props: NotificationFeedWindowProps,
): ReactNode {
  const {
    items,
    bindings,
    preserveRowExit,
    onActivate,
    onAcknowledge,
    drawOther,
  } = props;
  const {
    scrollElement,
    pendingFocusRef,
    registerScroller,
    suspendLayout,
    onWindowCommit,
  } = bindings;
  const listRef = useRef<HTMLUListElement>(null);
  const focus = useContainerFocusedFeedId(listRef);
  const mountedKeysRef = useRef<ReadonlySet<string>>(NO_MOUNTED_KEYS);
  const { presented, completeExit } = useNotificationFeedPresence(
    items,
    preserveRowExit,
    mountedKeysRef,
  );
  const scrollMargin = useNotificationFeedScrollMargin(scrollElement, listRef);
  const placement = useMemo(() => feedRowPlacement(presented), [presented]);
  const focusedIndex = useMemo(
    () => resolveFocusedFeedIndex(focus.focusedFeedId, presented),
    [focus.focusedFeedId, presented],
  );
  const extractRange = useCallback(
    (range: Range): number[] => extractPinnedIndexRange(range, focusedIndex),
    [focusedIndex],
  );
  const indexByFeedIdRef = useRef(placement.indexByFeedId);
  const virtualizerRef = useRef<FeedVirtualizer<HTMLLIElement> | null>(null);
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLLIElement>({
    count: presented.length,
    getScrollElement: () => scrollElement,
    initialOffset: () => scrollElement?.scrollTop ?? 0,
    estimateSize: (index) => {
      const item = presented.at(index);
      return item?.kind === "separator"
        ? NOTIFICATION_FEED_SEPARATOR_ESTIMATE_PX
        : NOTIFICATION_FEED_ROW_ESTIMATE_PX;
    },
    overscan: NOTIFICATION_FEED_ROW_OVERSCAN,
    scrollMargin,
    rangeExtractor: extractRange,
    getItemKey: (index) => presented.at(index)?.key ?? index,
    scrollToFn: scrollNotificationFeed,
    observeElementRect: observeNotificationFeedRect,
    measureElement: measureNotificationFeedItem,
    initialRect: {
      width: NOTIFICATION_FEED_UNMEASURED_WIDTH_PX,
      height: initialNotificationFeedViewportPx(),
    },
  });
  const virtualItems = virtualizer.getVirtualItems();
  const drawn = drawnKeys(presented, virtualItems);
  const stuckGroup = stuckTemporalGroup({
    separators: placement.separators,
    mountedKeys: drawn,
    measurements: virtualizer.measurementsCache,
    itemCount: presented.length,
    scrollOffsetPx: virtualizer.scrollOffset ?? 0,
    stickyOffsetPx: NOTIFICATION_FEED_SEPARATOR_STICKY_PX,
  });
  useLayoutEffect(() => {
    virtualizerRef.current = virtualizer;
    indexByFeedIdRef.current = placement.indexByFeedId;
  });
  useLayoutEffect(() => {
    return registerScroller((feedId) => {
      const index = indexByFeedIdRef.current.get(feedId);
      const current = virtualizerRef.current;
      if (index === undefined || current === null) return false;
      current.scrollToIndex(index, { align: "auto" });
      return true;
    });
  }, [registerScroller]);
  usePendingFeedFocus(listRef, pendingFocusRef, virtualItems);
  useLayoutEffect(() => {
    mountedKeysRef.current = drawn;
    for (const item of presented) {
      if (item.kind === "row" && item.departing && !drawn.has(item.key)) {
        completeExit(item.key);
      }
    }
    onWindowCommit();
  }, [completeExit, drawn, onWindowCommit, presented]);
  const rows = buildWindowedFeedRows({
    presented,
    virtualItems,
    totalSize: virtualizer.getTotalSize(),
    scrollMargin,
    measure: virtualizer.measureElement,
    positionByFeedId: placement.positionByFeedId,
    setSize: placement.setSize,
    preserveRowExit,
    suspendLayout,
    onActivate,
    onAcknowledge,
    onExitComplete: completeExit,
    drawOther,
  });
  return (
    <>
      {stuckGroup === null ? null : (
        <div
          data-testid="notification-temporal-separator"
          className={STUCK_SEPARATOR_CLASS}
        >
          {TEMPORAL_GROUP_LABEL[stuckGroup]}
        </div>
      )}
      <ul
        ref={listRef}
        className="-mx-4 flex flex-col"
        onFocusCapture={focus.onFocusCapture}
        onBlurCapture={focus.onBlurCapture}
      >
        {rows}
      </ul>
    </>
  );
}
