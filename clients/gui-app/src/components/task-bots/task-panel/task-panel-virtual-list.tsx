import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  defaultRangeExtractor,
  measureElement,
  observeElementOffset,
  useVirtualizer,
  type Range,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { revealSidebarNode } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import {
  createVirtualRowPinStore,
  usePinnedRowKeys,
  VirtualRowPinContext,
  withPinnedIndexes,
} from "@/components/epic-canvas/sidebar/virtual-row-pins";
import {
  OverlayAnchorHoldContext,
  registerOverlayAnchor,
} from "@/components/ui/overlay-anchor-hold";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";
import {
  usePanelInlineExtent,
  type PanelExtentLabel,
} from "./use-panel-inline-extent";
import { PanelExtentFloor } from "./panel-extent-floor";
import {
  beginScroll,
  beginUpdate,
  count,
  elapsed,
  endGesture,
  endScroll,
  endUpdate,
  shellMount,
  shellRender,
  startMeasure,
  virtualizerChange,
} from "./panel-scroll-probe";

export interface PanelVirtualRow {
  readonly key: string;
  readonly nodeId: string | null;
  readonly estimate: number;
  readonly content: ReactNode;
  readonly semanticGroup?: {
    readonly id: string;
    readonly heading: boolean;
    readonly open: boolean;
  };
}

const NO_MOUNTED_KEYS: ReadonlySet<string> = new Set();

function measureRow(
  element: HTMLDivElement,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
  width: number | null,
): number {
  const started = startMeasure();
  count(11, 1);
  if (entry !== undefined) count(13, 1);
  try {
    const box = entry?.borderBoxSize.at(0);
    const stale =
      box !== undefined &&
      (width === null || Math.abs(box.inlineSize - width) > 0.001);
    const size = stale
      ? Number.parseFloat(getComputedStyle(element).height)
      : (box?.blockSize ?? measureElement(element, entry, instance));
    return Number.isFinite(size) && size > 0
      ? size
      : (instance.measurementsCache.at(instance.indexFromElement(element))
          ?.size ?? size);
  } finally {
    elapsed(12, started);
  }
}

function regionMargin(region: HTMLElement, scroller: HTMLElement): number {
  return (
    region.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top +
    scroller.scrollTop
  );
}

interface WidthAnchor {
  /** `null` keeps the scroller at the requested edge. */
  readonly key: string | null;
  readonly offset: number;
  readonly atEnd: boolean;
}

interface QueuedWidthAnchor {
  readonly anchor: WidthAnchor | null;
  readonly resample: boolean;
}

interface WidthWindow {
  readonly first: number;
  readonly last: number;
}

function viewportWindow(
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
  offset: number,
  height: number,
): WidthWindow | null {
  const first = instance.getVirtualItemForOffset(offset)?.index;
  if (first === undefined) return null;
  const end = Math.max(offset, offset + height - 0.001);
  const last = instance.getVirtualItemForOffset(end)?.index ?? first;
  return { first, last };
}

function coversWindow(
  items: readonly VirtualItem[],
  window: WidthWindow,
): boolean {
  const indexes = new Set(items.map((item) => item.index));
  for (let index = window.first; index <= window.last; index += 1)
    if (!indexes.has(index)) return false;
  return true;
}

function withWindowOverscan(window: WidthWindow, count: number): WidthWindow {
  return {
    first: Math.max(0, window.first - 8),
    last: Math.min(count - 1, window.last + 8),
  };
}

function coversDestination(
  items: readonly VirtualItem[],
  window: WidthWindow,
  atEnd: boolean,
  count: number,
): boolean {
  return coversWindow(
    items,
    atEnd ? withWindowOverscan(window, count) : window,
  );
}

function includeWindows(
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
  items: VirtualItem[],
  windows: readonly (WidthWindow | null)[],
): VirtualItem[] {
  if (windows.every((window) => window === null)) return items;
  const byIndex = new Map(items.map((item) => [item.index, item]));
  for (const window of windows) {
    if (window === null) continue;
    const expanded = withWindowOverscan(
      window,
      instance.measurementsCache.length,
    );
    for (let index = expanded.first; index <= expanded.last; index += 1)
      byIndex.set(index, instance.measurementsCache[index]);
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

function remeasureMountedRows(
  region: HTMLElement,
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
): boolean {
  const started = startMeasure();
  count(14, 1);
  try {
    let changed = false;
    for (const shell of region.querySelectorAll<HTMLDivElement>(
      "[data-row-key]",
    )) {
      const index = Number(shell.dataset.index);
      const item = instance.measurementsCache.at(index);
      const height = Number.parseFloat(getComputedStyle(shell).height);
      if (item === undefined || !Number.isFinite(height) || height <= 0)
        continue;
      if (Math.abs(item.size - height) < 0.001) continue;
      instance.resizeItem(index, height);
      changed = true;
    }
    if (changed) instance.getTotalSize();
    return changed;
  } finally {
    elapsed(15, started);
  }
}

/** Resample from shell starts when a scroll overtakes a queued resize. */
function visibleWidthAnchor(
  scroller: HTMLElement,
  region: HTMLElement,
): WidthAnchor | null {
  if (scroller.scrollTop === 0) return { key: null, offset: 0, atEnd: false };
  const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop;
  const viewportBottom = viewportTop + scroller.clientHeight;
  let preceding: { readonly key: string; readonly top: number } | null = null;
  let following: { readonly key: string; readonly top: number } | null = null;
  for (const shell of region.querySelectorAll<HTMLElement>("[data-row-key]")) {
    const rect = shell.getBoundingClientRect();
    const key = shell.dataset.rowKey;
    if (
      key === undefined ||
      rect.bottom <= viewportTop ||
      rect.top >= viewportBottom
    )
      continue;
    if (rect.top <= viewportTop) {
      if (preceding === null || rect.top > preceding.top)
        preceding = { key, top: rect.top };
    } else if (following === null || rect.top < following.top) {
      following = { key, top: rect.top };
    }
  }
  const row = preceding ?? following;
  return row === null
    ? null
    : { key: row.key, offset: viewportTop - row.top, atEnd: false };
}

function widthResetUnavailable(
  scroller: HTMLElement,
  nextWidth: number,
  appliedWidth: number | null,
): boolean {
  return (
    nextWidth === 0 ||
    nextWidth === appliedWidth ||
    scroller.clientWidth === 0 ||
    scroller.clientHeight === 0 ||
    !scroller.isConnected
  );
}

function insertionIndex(indexes: readonly number[], target: number): number {
  let left = 0;
  let right = indexes.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (indexes[middle] < target) left = middle + 1;
    else right = middle;
  }
  return left;
}

export function TaskPanelVirtualList(props: {
  readonly rows: readonly PanelVirtualRow[];
  readonly id: string | undefined;
  readonly testId: string;
  readonly canFocusRow:
    | ((key: string, cache: Map<string, boolean>) => boolean)
    | null;
  readonly canReveal: ((nodeId: string) => boolean) | null;
  readonly extentKeys: ReadonlySet<string> | null;
  readonly extentLabels: readonly PanelExtentLabel[] | null;
  readonly extentReportAvailable: boolean;
}): ReactNode {
  "use no memo";
  count(32, 1);
  const { rows, canFocusRow, canReveal } = props;
  const [region, setRegion] = useState<HTMLDivElement | null>(null);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const bindRegion = useCallback((element: HTMLDivElement | null): void => {
    regionRef.current = element;
    setRegion(element);
  }, []);
  const inlineExtent = usePanelInlineExtent(regionRef, props.extentLabels);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const clearFocusedKey = useCallback((key: string): void => {
    setFocusedKey((current) => (current === key ? null : current));
  }, []);
  const [margin, setMargin] = useState(0);
  const rowWidth = useRef<number | null>(null);
  const widthAnchor = useRef<WidthAnchor | null>(null);
  const widthTransaction = useRef(false);
  const widthIntent = useRef(0);
  const queuedWidthAnchor = useRef<QueuedWidthAnchor | null>(null);
  const [plannedWindow, setPlannedWindow] = useState<WidthWindow | null>(null);
  const [restoredWindow, setRestoredWindow] = useState<WidthWindow | null>(
    null,
  );
  const supersedeWidthAnchor = useCallback((): void => {
    widthIntent.current += 1;
    const queued = queuedWidthAnchor.current;
    if (queued !== null)
      queuedWidthAnchor.current = { ...queued, resample: true };
    widthAnchor.current = null;
    setPlannedWindow(null);
  }, []);
  const [pins] = useState(createVirtualRowPinStore);
  const pinnedKeys = usePinnedRowKeys(pins);
  const indexByKey = useMemo(
    () => new Map(rows.map((row, index) => [row.key, index])),
    [rows],
  );
  useLayoutEffect(() => {
    if (region === null || focusedKey === null) return;
    const observer = new MutationObserver(() => {
      const shell =
        region.ownerDocument.activeElement?.closest<HTMLElement>(
          "[data-row-key]",
        );
      if (
        shell !== null &&
        shell !== undefined &&
        region.contains(shell) &&
        shell.dataset.rowKey === focusedKey
      )
        return;
      clearFocusedKey(focusedKey);
    });
    observer.observe(region, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [clearFocusedKey, focusedKey, region]);
  const scroller = region?.parentElement ?? null;
  useLayoutEffect(() => {
    if (region === null || scroller === null) return;
    const measure = (): void => {
      const next = regionMargin(region, scroller);
      setMargin((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      count(18, entries.length);
      measure();
    });
    observer.observe(scroller, { box: "border-box" });
    return () => observer.disconnect();
  }, [region, scroller]);
  const focusableIndexes = useMemo(() => {
    const indexes: number[] = [];
    const cache = new Map<string, boolean>();
    for (let index = 0; index < rows.length; index += 1) {
      if (canFocusRow === null || canFocusRow(rows[index].key, cache))
        indexes.push(index);
    }
    return indexes;
  }, [canFocusRow, rows]);
  const edgeKeys = new Set(pinnedKeys);
  for (const key of inlineExtent.keys) edgeKeys.add(key);
  if (props.extentKeys !== null)
    for (const key of props.extentKeys) edgeKeys.add(key);
  const focusedIndex =
    focusedKey === null ? undefined : indexByKey.get(focusedKey);
  const position =
    focusedIndex === undefined
      ? 0
      : insertionIndex(focusableIndexes, focusedIndex);
  const indexes = [
    focusableIndexes.at(0),
    focusableIndexes.at(-1),
    focusedIndex === undefined ? undefined : focusableIndexes.at(position - 1),
    focusedIndex === undefined
      ? undefined
      : focusableIndexes.at(
          focusableIndexes[position] === focusedIndex ? position + 1 : position,
        ),
  ];
  for (const index of indexes)
    if (index !== undefined) edgeKeys.add(rows[index].key);
  const rangeExtractor = (range: Range): number[] =>
    withPinnedIndexes(defaultRangeExtractor(range), edgeKeys, indexByKey);
  const getItemKey = useCallback((index: number) => rows[index].key, [rows]);
  const estimateSize = useCallback(
    (index: number) => rows[index].estimate,
    [rows],
  );
  const measurePanelRow = useCallback(
    (
      element: HTMLDivElement,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLElement, HTMLDivElement>,
    ): number => measureRow(element, entry, instance, rowWidth.current),
    [],
  );
  // The mutable virtualizer stays local to this un-memoized component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize,
    overscan: 8,
    scrollMargin: margin,
    rangeExtractor,
    measureElement: measurePanelRow,
    useAnimationFrameWithResizeObserver: true,
    observeElementOffset: (instance, callback) => {
      if (props.testId !== "task-panel-bots" || instance.scrollElement === null)
        return observeElementOffset(instance, callback);
      const element = instance.scrollElement;
      let sample = -1;
      const capture = (): void => {
        sample = beginScroll(element.scrollTop);
      };
      element.addEventListener("scroll", capture, {
        capture: true,
        passive: true,
      });
      const unsubscribe = observeElementOffset(
        instance,
        (offset, scrolling) => {
          if (!scrolling) {
            try {
              callback(offset, scrolling);
            } finally {
              endGesture();
            }
            return;
          }
          if (sample < 0) sample = beginScroll(offset);
          try {
            callback(offset, scrolling);
          } finally {
            endScroll(sample);
            sample = -1;
          }
        },
      );
      return () => {
        element.removeEventListener("scroll", capture, true);
        unsubscribe?.();
      };
    },
    onChange: (_instance, sync) => {
      if (props.testId === "task-panel-bots") virtualizerChange(sync);
    },
  });
  useLayoutEffect(() => {
    if (props.testId !== "task-panel-bots") return;
    const notify: unknown = Reflect.get(virtualizer, "notify");
    if (typeof notify !== "function")
      throw new Error("virtualizer notify missing");
    const timedNotify = (sync: boolean): void => {
      const parent = beginUpdate();
      try {
        Reflect.apply(notify, virtualizer, [sync]);
      } finally {
        endUpdate(parent);
      }
    };
    Reflect.set(virtualizer, "notify", timedNotify);
    return () => {
      if (Reflect.get(virtualizer, "notify") === timedNotify)
        Reflect.set(virtualizer, "notify", notify);
    };
  }, [props.testId, virtualizer]);
  useLayoutEffect(() => {
    if (
      region === null ||
      scroller === null ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const initialWidth = Number.parseFloat(getComputedStyle(region).width);
    const initialVisibleWidth =
      Number.isFinite(initialWidth) && initialWidth > 0 ? initialWidth : null;
    rowWidth.current = initialVisibleWidth;
    let appliedWidth: number | null = initialVisibleWidth;
    let nextWidth = 0;
    let frame: number | null = null;
    let active = true;
    const logicalAnchor = (widening: boolean): WidthAnchor | null => {
      if (scroller.scrollTop === 0)
        return { key: null, offset: 0, atEnd: false };
      const max = scroller.scrollHeight - scroller.clientHeight;
      if (widening && max > 0 && Math.abs(scroller.scrollTop - max) <= 0.5)
        return { key: null, offset: 0, atEnd: true };
      const item = virtualizer.getVirtualItemForOffset(scroller.scrollTop);
      return item === undefined
        ? null
        : {
            key: String(item.key),
            offset: scroller.scrollTop - item.start,
            atEnd: false,
          };
    };
    const applyWidth = (): void => {
      if (widthResetUnavailable(scroller, nextWidth, appliedWidth)) {
        queuedWidthAnchor.current = null;
        return;
      }
      const liveWidth = Number.parseFloat(getComputedStyle(region).width);
      if (!Number.isFinite(liveWidth) || liveWidth <= 0) {
        queuedWidthAnchor.current = null;
        return;
      }
      const queued = queuedWidthAnchor.current;
      const anchor =
        queued?.resample === true
          ? (visibleWidthAnchor(scroller, region) ??
            logicalAnchor(nextWidth > (appliedWidth ?? nextWidth)))
          : (queued?.anchor ?? null);
      appliedWidth = nextWidth;
      rowWidth.current = liveWidth;
      widthAnchor.current = anchor;
      queuedWidthAnchor.current = null;
      const adjust = virtualizer.shouldAdjustScrollPositionOnItemSizeChange;
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
      widthTransaction.current = true;
      try {
        // Rewrapped rows and their absolute positions must commit together
        // before the browser paints the changed width.
        flushSync(() => {
          setMargin(regionMargin(region, scroller));
          const started = startMeasure();
          count(14, 1);
          try {
            virtualizer.measure();
            virtualizer.getTotalSize();
            for (const shell of region.querySelectorAll<HTMLDivElement>(
              "[data-row-key]",
            )) {
              const height = Number.parseFloat(getComputedStyle(shell).height);
              if (!Number.isFinite(height) || height <= 0) continue;
              virtualizer.resizeItem(Number(shell.dataset.index), height);
            }
            virtualizer.getTotalSize();
          } finally {
            elapsed(15, started);
          }
        });
      } catch (error) {
        widthTransaction.current = false;
        virtualizer.shouldAdjustScrollPositionOnItemSizeChange = adjust;
        throw error;
      }
      widthTransaction.current = false;
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = adjust;
    };
    const refreshWidths = (
      anchor: WidthAnchor | null,
      intent: number,
    ): void => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        nextWidth = Number.parseFloat(getComputedStyle(region).width);
        if (
          !Number.isFinite(nextWidth) ||
          nextWidth <= 0 ||
          nextWidth === appliedWidth
        )
          break;
        const previousWidth = appliedWidth;
        queuedWidthAnchor.current = {
          anchor: widthIntent.current === intent ? anchor : null,
          resample: false,
        };
        applyWidth();
        if (appliedWidth === previousWidth) break;
      }
    };
    const observer = new ResizeObserver((entries) => {
      count(18, entries.length);
      const next =
        entries.find((entry) => entry.target === scroller)?.contentRect.width ??
        0;
      if (next === 0) {
        nextWidth = 0;
        return;
      }
      if (appliedWidth === null) {
        appliedWidth = next;
        rowWidth.current = next;
        return;
      }
      const live = Number.parseFloat(getComputedStyle(region).width);
      if (!Number.isFinite(live) || live <= 0 || live === appliedWidth) return;
      if (widthResetUnavailable(scroller, live, appliedWidth)) return;
      const anchor =
        widthAnchor.current ??
        logicalAnchor(live > appliedWidth) ??
        visibleWidthAnchor(scroller, region);
      const intent = widthIntent.current;
      observer.unobserve(scroller);
      const rearm = (): void => {
        if (!active) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          if (active) observer.observe(scroller);
        });
      };
      try {
        refreshWidths(anchor, intent);
      } catch (error) {
        rearm();
        throw error;
      }
      rearm();
    });
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        supersedeWidthAnchor();
    };
    scroller.addEventListener("wheel", supersedeWidthAnchor, { passive: true });
    scroller.addEventListener("touchstart", supersedeWidthAnchor, {
      passive: true,
    });
    scroller.addEventListener("pointerdown", supersedeWidthAnchor);
    scroller.addEventListener("keydown", onKeyDown);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      active = false;
      if (frame !== null) cancelAnimationFrame(frame);
      scroller.removeEventListener("wheel", supersedeWidthAnchor);
      scroller.removeEventListener("touchstart", supersedeWidthAnchor);
      scroller.removeEventListener("pointerdown", supersedeWidthAnchor);
      scroller.removeEventListener("keydown", onKeyDown);
      queuedWidthAnchor.current = null;
      widthAnchor.current = null;
      rowWidth.current = null;
    };
  }, [supersedeWidthAnchor, region, scroller, virtualizer]);
  const normalItems = virtualizer.getVirtualItems();
  const items = includeWindows(virtualizer, normalItems, [
    plannedWindow,
    restoredWindow,
  ]);
  const totalSize = virtualizer.getTotalSize();
  const tabId = useEpicViewTabId();
  const request = useSidebarNodeRevealRequest(tabId ?? "");
  const range = items.map((item) => item.key).join("\n");
  const mountedKeys =
    props.extentLabels === null
      ? NO_MOUNTED_KEYS
      : new Set(items.map((item) => String(item.key)));
  const revealIndex = useMemo(
    () =>
      request === null
        ? -1
        : rows.findIndex((row) => row.nodeId === request.nodeId),
    [request, rows],
  );
  const revealAllowed = useMemo(
    () => request === null || canReveal === null || canReveal(request.nodeId),
    [request, canReveal],
  );
  useLayoutEffect(() => {
    if (
      request === null ||
      tabId === null ||
      region === null ||
      (virtualizer.scrollRect?.height ?? 0) === 0 ||
      !revealAllowed
    )
      return;
    if (
      typeof region.checkVisibility === "function" &&
      !region.checkVisibility()
    )
      return;
    if (revealSidebarNode(region, request.nodeId, request.nonce)) {
      supersedeWidthAnchor();
      clearSidebarNodeRevealRequest(tabId, request.nonce);
      return;
    }
    if (revealIndex >= 0) {
      supersedeWidthAnchor();
      virtualizer.scrollToIndex(revealIndex, { align: "auto" });
    }
  }, [
    request,
    tabId,
    region,
    range,
    virtualizer,
    revealAllowed,
    revealIndex,
    supersedeWidthAnchor,
  ]);
  useLayoutEffect(() => {
    if (
      restoredWindow === null ||
      scroller === null ||
      scroller.clientHeight === 0 ||
      virtualizer.scrollOffset === null ||
      Math.abs(virtualizer.scrollOffset - scroller.scrollTop) > 0.5
    )
      return;
    const visible = viewportWindow(
      virtualizer,
      scroller.scrollTop,
      scroller.clientHeight,
    );
    if (visible !== null && coversWindow(normalItems, visible))
      setRestoredWindow(null);
  }, [normalItems, restoredWindow, scroller, virtualizer]);
  useLayoutEffect(() => {
    if (widthTransaction.current && region !== null) {
      virtualizer.getTotalSize();
      if (remeasureMountedRows(region, virtualizer)) return;
    }
    const anchor = widthAnchor.current;
    if (anchor === null) return;
    if (
      scroller === null ||
      scroller.clientWidth === 0 ||
      scroller.clientHeight === 0
    )
      return;
    if (virtualizer.getTotalSize() !== totalSize) return;
    let target = anchor.atEnd
      ? scroller.scrollHeight - scroller.clientHeight
      : 0;
    if (anchor.key !== null) {
      const index = indexByKey.get(anchor.key);
      const item =
        index === undefined
          ? undefined
          : virtualizer.measurementsCache.at(index);
      if (item === undefined) {
        widthAnchor.current = null;
        setPlannedWindow(null);
        return;
      }
      target = item.start + Math.min(anchor.offset, item.size - 1);
    }
    target = Math.max(
      0,
      Math.min(target, scroller.scrollHeight - scroller.clientHeight),
    );
    const window = viewportWindow(virtualizer, target, scroller.clientHeight);
    if (
      window !== null &&
      !coversDestination(items, window, anchor.atEnd, rows.length)
    ) {
      setPlannedWindow((current) =>
        current?.first === window.first && current.last === window.last
          ? current
          : window,
      );
      return;
    }
    widthAnchor.current = null;
    setRestoredWindow(window);
    setPlannedWindow(null);
    if (target !== scroller.scrollTop)
      virtualizer.scrollToOffset(target, { align: "start" });
  }, [
    indexByKey,
    items,
    region,
    rows.length,
    scroller,
    totalSize,
    virtualizer,
  ]);

  const itemNodes = items.map((item) => ({
    item,
    node: (
      <VirtualPanelItem
        key={item.key}
        row={rows[item.index]}
        index={item.index}
        top={item.start - margin}
        measure={virtualizer.measureElement}
        pin={pins.pin}
        onLostFocus={clearFocusedKey}
        track={props.testId === "task-panel-bots"}
      />
    ),
  }));
  const contents = groupPanelItems(itemNodes, rows, props.id);
  return (
    <VirtualRowPinContext.Provider value={pins}>
      <div
        ref={bindRegion}
        data-testid={props.testId}
        onFocus={(event) => {
          supersedeWidthAnchor();
          const row = event.target.closest<HTMLElement>("[data-row-key]");
          if (row !== null && event.currentTarget.contains(row))
            setFocusedKey(row.dataset.rowKey ?? null);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocusedKey(null);
        }}
        className="relative"
        style={{ height: totalSize }}
      >
        {props.extentLabels === null ? (
          contents
        ) : (
          <PanelExtentFloor
            pending={inlineExtent.pending}
            typographyPending={inlineExtent.typographyPending}
            typographyVersion={inlineExtent.version}
            labels={props.extentLabels}
            reportAvailable={props.extentReportAvailable}
            range={range}
            mountedKeys={mountedKeys}
            localKeys={props.extentKeys}
            measuredKeys={inlineExtent.keys}
          >
            {contents}
          </PanelExtentFloor>
        )}
      </div>
    </VirtualRowPinContext.Provider>
  );
}

function groupPanelItems(
  itemNodes: Array<{ readonly item: VirtualItem; readonly node: ReactNode }>,
  rows: readonly PanelVirtualRow[],
  id: string | undefined,
): ReactNode {
  const filter =
    id === undefined
      ? []
      : itemNodes
          .filter(({ item }) => rows[item.index].key === "filter")
          .map(({ node }) => node);
  const resultItems =
    id === undefined
      ? itemNodes
      : itemNodes.filter(({ item }) => rows[item.index].key !== "filter");
  const renderedItems: ReactNode[] = [];
  for (let index = 0; index < resultItems.length;) {
    const current = resultItems[index];
    const group = rows[current.item.index].semanticGroup;
    if (group === undefined) {
      renderedItems.push(current.node);
      index += 1;
      continue;
    }
    const groupItems: typeof resultItems = [];
    while (
      index < resultItems.length &&
      rows[resultItems[index].item.index].semanticGroup?.id === group.id
    ) {
      groupItems.push(resultItems[index]);
      index += 1;
    }
    renderedItems.push(
      <div
        key={group.id}
        className="contents"
        data-testid="task-panel-agents-group"
      >
        {groupItems
          .filter(({ item }) => rows[item.index].semanticGroup?.heading)
          .map(({ node }) => node)}
        {group.open ? (
          <div id={group.id} className="contents">
            {groupItems
              .filter(({ item }) => !rows[item.index].semanticGroup?.heading)
              .map(({ node }) => node)}
          </div>
        ) : null}
      </div>,
    );
  }
  return id === undefined ? (
    renderedItems
  ) : (
    <>
      {filter}
      <div id={id} className="contents">
        {renderedItems}
      </div>
    </>
  );
}

function VirtualPanelItem(props: {
  readonly row: PanelVirtualRow;
  readonly index: number;
  readonly top: number;
  readonly measure: (element: HTMLDivElement | null) => void;
  readonly pin: (key: string) => () => void;
  readonly onLostFocus: (key: string) => void;
  readonly track: boolean;
}): ReactNode {
  if (props.track) shellRender(props.index, props.top);
  const focusObserver = useRef<MutationObserver | null>(null);
  const releaseFocus = useRef<(() => void) | null>(null);
  const unregisterAnchor = useRef<(() => void) | null>(null);
  const { pin, row, index, top, measure } = props;
  useLayoutEffect(() => {
    if (!props.track) return;
    shellMount(index, true);
    return () => {
      shellMount(index, false);
    };
  }, [index, props.track]);
  const hold = useCallback(() => pin(row.key), [pin, row.key]);
  const bindShell = useCallback(
    (element: HTMLDivElement | null) => {
      unregisterAnchor.current?.();
      unregisterAnchor.current =
        element === null ? null : registerOverlayAnchor(element, hold);
      measure(element);
    },
    [hold, measure],
  );
  useLayoutEffect(
    () => () => {
      focusObserver.current?.disconnect();
      releaseFocus.current?.();
    },
    [],
  );
  return (
    <div
      ref={bindShell}
      data-index={index}
      data-row-key={row.key}
      className="absolute left-0 w-full"
      style={{ top }}
      onFocus={(event) => {
        if (releaseFocus.current !== null) return;
        releaseFocus.current = hold();
        const shell = event.currentTarget;
        const observer = new MutationObserver(() => {
          if (shell.contains(shell.ownerDocument.activeElement)) return;
          observer.disconnect();
          focusObserver.current = null;
          releaseFocus.current?.();
          releaseFocus.current = null;
          props.onLostFocus(row.key);
        });
        observer.observe(shell, { childList: true, subtree: true });
        focusObserver.current = observer;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          focusObserver.current?.disconnect();
          focusObserver.current = null;
          releaseFocus.current?.();
          releaseFocus.current = null;
        }
      }}
    >
      <OverlayAnchorHoldContext.Provider value={hold}>
        {row.content}
      </OverlayAnchorHoldContext.Provider>
    </div>
  );
}
