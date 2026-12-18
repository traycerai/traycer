import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  measureElement as measureRenderedElement,
  useVirtualizer,
  type Rect,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { AnimatePresence } from "motion/react";
import { NotificationRow } from "@/components/notifications/notification-row";
import type { NotificationFeedTraversal } from "@/hooks/notifications/use-notification-feed-keyboard-navigation";
import { useNotificationFeedPresence } from "@/hooks/notifications/use-notification-feed-presence";
import {
  feedRowPlacement,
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

type FeedVirtualizer = Virtualizer<HTMLDivElement, HTMLLIElement>;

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

export interface NotificationFeedWindowBindings {
  readonly scrollElement: HTMLDivElement | null;
  readonly pendingFocusRef: NotificationFeedTraversal["pendingFocusRef"];
  readonly registerScroller: NotificationFeedTraversal["registerScroller"];
}

interface NotificationFeedWindowProps {
  readonly items: readonly NotificationFeedItem[];
  readonly bindings: NotificationFeedWindowBindings;
  /** Attention rows fade out where they were. Recent rows never did. */
  readonly preserveRowExit: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  /** Draws a row that is not a notification, by the feed id its section gave it. */
  readonly drawOther: (feedId: string) => ReactNode;
}

function observeNotificationFeedRect(
  instance: FeedVirtualizer,
  cb: (rect: Rect) => void,
): void | (() => void) {
  const element = instance.scrollElement;
  if (element === null) return;
  const publish = (): void => {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    cb({
      width: width > 0 ? width : NOTIFICATION_FEED_UNMEASURED_WIDTH_PX,
      height: height > 0 ? height : NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX,
    });
  };
  publish();
  const targetWindow = instance.targetWindow;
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
function scrollNotificationFeed(
  offset: number,
  options: {
    readonly adjustments?: number;
    readonly behavior?: "auto" | "smooth" | "instant";
  },
  instance: FeedVirtualizer,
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
function measureNotificationFeedItem(
  element: HTMLLIElement,
  entry: ResizeObserverEntry | undefined,
  instance: FeedVirtualizer,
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

/**
 * Content above the list (the other section, a new arrival) moves it without
 * resizing the scrollport. Watch the scroller, the list, and siblings, and
 * any node added above the list after this effect subscribed.
 */
function watchFeedScrollLayout(
  scroller: HTMLDivElement,
  list: HTMLElement,
  measure: () => void,
): () => void {
  if (typeof ResizeObserver !== "function") return () => undefined;
  const observer = new ResizeObserver(measure);
  observer.observe(scroller);
  observer.observe(list);
  for (const child of scroller.children) observer.observe(child);
  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) observer.observe(node);
      }
    }
    measure();
  });
  mutations.observe(scroller, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    mutations.disconnect();
  };
}

function useNotificationFeedScrollMargin(
  scroller: HTMLDivElement | null,
  listRef: RefObject<HTMLUListElement | null>,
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

function windowPadding(
  virtualItems: readonly VirtualItem[],
  totalSize: number,
  scrollMargin: number,
): { readonly top: number; readonly bottom: number } {
  if (virtualItems.length === 0) return { top: 0, bottom: 0 };
  const first = virtualItems[0];
  const last = virtualItems[virtualItems.length - 1];
  return {
    top: Math.max(0, first.start - scrollMargin),
    bottom: Math.max(0, totalSize - (last.end - scrollMargin)),
  };
}

function measurementStarts(
  cache: readonly { readonly start: number }[],
  count: number,
): readonly number[] | null {
  if (cache.length < count) return null;
  const starts: number[] = [];
  for (let index = 0; index < count; index += 1) {
    starts.push(cache[index].start);
  }
  return starts;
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

function NotificationFeedRowSlot(props: {
  readonly item: NotificationFeedRowItem;
  readonly index: number;
  readonly measure: (element: HTMLLIElement | null) => void;
  readonly posInSet: number;
  readonly setSize: number;
  readonly preserveRowExit: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  readonly onExitComplete: (key: string) => void;
}): ReactNode {
  if (!props.preserveRowExit) {
    return (
      <NotificationRow
        feedId={props.item.feedId}
        highlightRelocation={props.item.highlightRelocation}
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
  const { scrollElement, pendingFocusRef, registerScroller } = bindings;
  const listRef = useRef<HTMLUListElement>(null);
  const mountedKeysRef = useRef<ReadonlySet<string>>(NO_MOUNTED_KEYS);
  const { presented, completeExit } = useNotificationFeedPresence(
    items,
    preserveRowExit,
    mountedKeysRef,
  );
  const scrollMargin = useNotificationFeedScrollMargin(scrollElement, listRef);
  const placement = useMemo(() => feedRowPlacement(presented), [presented]);
  const indexByFeedIdRef = useRef(placement.indexByFeedId);
  const virtualizerRef = useRef<FeedVirtualizer | null>(null);
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLLIElement>({
    count: presented.length,
    getScrollElement: () => scrollElement,
    estimateSize: (index) => {
      const item = presented.at(index);
      return item?.kind === "separator"
        ? NOTIFICATION_FEED_SEPARATOR_ESTIMATE_PX
        : NOTIFICATION_FEED_ROW_ESTIMATE_PX;
    },
    overscan: NOTIFICATION_FEED_ROW_OVERSCAN,
    scrollMargin,
    getItemKey: (index) => presented.at(index)?.key ?? index,
    scrollToFn: scrollNotificationFeed,
    observeElementRect: observeNotificationFeedRect,
    measureElement: measureNotificationFeedItem,
    initialRect: {
      width: NOTIFICATION_FEED_UNMEASURED_WIDTH_PX,
      height: NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX,
    },
  });
  const virtualItems = virtualizer.getVirtualItems();
  const padding = windowPadding(
    virtualItems,
    virtualizer.getTotalSize(),
    scrollMargin,
  );
  const drawn = drawnKeys(presented, virtualItems);
  const stuckGroup = stuckTemporalGroup({
    items: presented,
    mountedKeys: drawn,
    itemStartPx: presented.some((item) => item.kind === "separator")
      ? measurementStarts(virtualizer.measurementsCache, presented.length)
      : null,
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
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const departing = new Set<string>();
    // A row that is not a notification marks its own departure.
    const others = new Set<string>();
    for (const item of presented) {
      if (item.kind === "row" && item.departing) departing.add(item.feedId);
      if (item.kind === "other") others.add(item.feedId);
    }
    const rows = list.querySelectorAll<HTMLElement>("[data-notification-id]");
    for (const row of rows) {
      const feedId = row.dataset.notificationId;
      if (feedId !== undefined && others.has(feedId)) continue;
      if (feedId !== undefined && departing.has(feedId)) {
        row.setAttribute("data-notification-departing", "");
      } else {
        row.removeAttribute("data-notification-departing");
      }
    }
  }, [presented]);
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
  }, [pendingFocusRef, virtualItems]);
  useLayoutEffect(() => {
    mountedKeysRef.current = drawn;
    for (const item of presented) {
      if (item.kind === "row" && item.departing && !drawn.has(item.key)) {
        completeExit(item.key);
      }
    }
  }, [completeExit, drawn, presented]);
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
      <ul ref={listRef} className="-mx-4 flex flex-col">
        <FeedSpacer height={padding.top} />
        {virtualItems.map((virtual) => {
          const item = presented.at(virtual.index);
          if (item === undefined) return null;
          if (item.kind === "separator") {
            return (
              <NotificationFeedSeparator
                key={item.key}
                item={item}
                index={virtual.index}
                measure={virtualizer.measureElement}
              />
            );
          }
          if (item.kind === "other") {
            return (
              <NotificationFeedOtherSlot
                key={item.key}
                index={virtual.index}
                measure={virtualizer.measureElement}
                posInSet={placement.positionByFeedId.get(item.feedId) ?? 0}
                setSize={placement.setSize}
              >
                {drawOther(item.feedId)}
              </NotificationFeedOtherSlot>
            );
          }
          return (
            <NotificationFeedRowSlot
              key={item.key}
              item={item}
              index={virtual.index}
              measure={virtualizer.measureElement}
              posInSet={placement.positionByFeedId.get(item.feedId) ?? 0}
              setSize={placement.setSize}
              preserveRowExit={preserveRowExit}
              onActivate={onActivate}
              onAcknowledge={onAcknowledge}
              onExitComplete={completeExit}
            />
          );
        })}
        <FeedSpacer height={padding.bottom} />
      </ul>
    </>
  );
}
