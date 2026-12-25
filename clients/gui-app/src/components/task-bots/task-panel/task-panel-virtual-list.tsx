import { use } from "react";
import { Button } from "@/components/ui/button";
import { AttentionContext } from "./task-attention";
import type { AttentionItem } from "./task-attention";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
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
  type VirtualRowPinStore,
  createOwnedVirtualRowPins,
  usePinnedRowKeys,
  VirtualRowPinContext,
  withPinnedIndexes,
} from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
import {
  OverlayAnchorHoldContext,
  registerOverlayAnchor,
} from "@/components/ui/overlay-anchor-hold";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";

export interface PanelVirtualRow {
  readonly key: string;
  readonly nodeId: string | null;
  readonly estimate: number;
  readonly content: ReactNode;
}

/** A row the list has mounted, drawn at its place in the list. */
export interface PanelMountedRow {
  readonly key: string;
  readonly node: ReactNode;
}

function measureRow(
  element: HTMLDivElement,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
  width: number | null,
): number {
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
  let changed = false;
  for (const shell of region.querySelectorAll<HTMLDivElement>(
    "[data-row-key]",
  )) {
    const index = Number(shell.dataset.index);
    const item = instance.measurementsCache.at(index);
    const height = Number.parseFloat(getComputedStyle(shell).height);
    if (item === undefined || !Number.isFinite(height) || height <= 0) continue;
    if (Math.abs(item.size - height) < 0.001) continue;
    instance.resizeItem(index, height);
    changed = true;
  }
  if (changed) instance.getTotalSize();
  return changed;
}

/** A remount first renders with an unmeasured margin. Both a remount and
 * a resize can rewrap rows, which must settle before locating the anchor. */
function anchorLayoutReady(
  region: HTMLElement | null,
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
  margin: number,
  resizing: boolean,
): boolean {
  const scroller = instance.scrollElement;
  if (
    region === null ||
    scroller === null ||
    scroller.clientWidth === 0 ||
    scroller.clientHeight === 0
  )
    return false;
  if (
    !resizing &&
    ((instance.scrollRect?.height ?? 0) === 0 ||
      Math.abs(regionMargin(region, scroller) - margin) > 0.5)
  )
    return false;
  instance.getTotalSize();
  return !remeasureMountedRows(region, instance);
}

/** Find the visible row when the virtualizer has no logical anchor. */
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
  fontChanged: boolean,
): boolean {
  return (
    nextWidth === 0 ||
    (!fontChanged && nextWidth === appliedWidth) ||
    scroller.clientWidth === 0 ||
    scroller.clientHeight === 0 ||
    !scroller.isConnected
  );
}

function visibleRegionWidth(
  region: HTMLElement,
  scroller: HTMLElement,
): number | null {
  if (
    !scroller.isConnected ||
    scroller.clientWidth === 0 ||
    scroller.clientHeight === 0
  )
    return null;
  const width = Number.parseFloat(getComputedStyle(region).width);
  return Number.isFinite(width) && width > 0 ? width : null;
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

export interface PanelListPosition {
  readonly offset: number;
  readonly anchor: WidthAnchor | null;
}

export function TaskPanelVirtualList(props: {
  readonly initialPosition?: PanelListPosition | null;
  readonly capturePosition?: Ref<() => PanelListPosition>;
  readonly loadMore?: (() => void) | null;
  readonly rows: readonly PanelVirtualRow[];
  readonly testId: string;
  readonly pinStore?: VirtualRowPinStore;
  readonly canFocusRow: (key: string) => boolean;
  readonly revealActive: boolean;
  readonly onVisibleRows?:
    | ((keys: readonly string[] | null) => void)
    | undefined;
  /**
   * Puts the mounted rows, in row order, inside the caller's own elements,
   * such as a labelled region around a group's rows; `null` draws them as
   * they are. Those elements must not be positioned: each row is placed
   * against the list.
   */
  readonly arrange:
    | ((rows: ReadonlyArray<PanelMountedRow>) => ReactNode)
    | null;
  /**
   * Also given the element the rows are placed in, whose parent is the
   * scroller; `null` when nothing else needs it.
   */
  readonly regionRef: ((element: HTMLDivElement | null) => void) | null;
}): ReactNode {
  "use no memo";
  const { rows, canFocusRow, regionRef, onVisibleRows } = props;
  const [region, setRegionState] = useState<HTMLDivElement | null>(null);
  const setRegion = useCallback(
    (element: HTMLDivElement | null) => {
      setRegionState(element);
      regionRef?.(element);
    },
    [regionRef],
  );
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const clearFocusedKey = useCallback((key: string): void => {
    setFocusedKey((current) => (current === key ? null : current));
  }, []);
  const [margin, setMargin] = useState(0);
  const rowWidth = useRef<number | null>(null);
  const appliedCacheWidth = useRef<number | null>(null);
  const scrollSample = useRef<{
    readonly offset: number;
    readonly height: number;
  } | null>(null);
  const observedMax = useRef<number | null>(null);
  const appliedFontSize = useRef<number | null>(null);
  // Resume at the same row after search. Its height and the heights above
  // it may have changed while the results occupied this scrollport.
  const initialPosition = props.initialPosition ?? { offset: 0, anchor: null };
  const widthAnchor = useRef<WidthAnchor | null>(initialPosition.anchor);
  const widthTransaction = useRef(false);
  const widthIntent = useRef(0);
  const [plannedWindow, setPlannedWindow] = useState<WidthWindow | null>(null);
  const [restoredWindow, setRestoredWindow] = useState<WidthWindow | null>(
    null,
  );
  const supersedeWidthAnchor = useCallback((): void => {
    widthIntent.current += 1;
    widthAnchor.current = null;
    setPlannedWindow(null);
  }, []);
  const [pins] = useState(() =>
    createOwnedVirtualRowPins(props.pinStore ?? createVirtualRowPinStore()),
  );
  useEffect(() => {
    if (region === null) return undefined;
    return () => {
      if (!region.isConnected) pins.releaseAll();
    };
  }, [pins, region]);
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
      if (scroller.clientWidth === 0 || scroller.clientHeight === 0) return;
      const next = regionMargin(region, scroller);
      setMargin((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller, { box: "border-box" });
    return () => observer.disconnect();
  }, [region, scroller]);
  const focusableIndexes = useMemo(() => {
    const indexes: number[] = [];
    for (let index = 0; index < rows.length; index += 1) {
      if (canFocusRow(rows[index].key)) indexes.push(index);
    }
    return indexes;
  }, [canFocusRow, rows]);
  const edgeKeys = new Set(pinnedKeys);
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
  const observePanelOffset = useCallback(
    (
      instance: Virtualizer<HTMLElement, HTMLDivElement>,
      callback: (offset: number, isScrolling: boolean) => void,
    ) => {
      let previousScrollOffset = instance.scrollElement?.scrollTop ?? null;
      return observeElementOffset(instance, (offset, isScrolling) => {
        // The idle callback can read a compensated offset before its scroll
        // event. Only compare scroll events so that event isn't lost as a replay.
        if (isScrolling && offset !== previousScrollOffset) {
          previousScrollOffset = offset;
          const element = instance.scrollElement;
          const max = observedMax.current;
          scrollSample.current =
            element !== null && max !== null && Math.abs(offset - max) <= 0.5
              ? { offset, height: element.clientHeight }
              : null;
        }
        callback(offset, isScrolling);
      });
    },
    [],
  );
  // The mutable virtualizer stays local to this un-memoized component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    initialOffset: initialPosition.offset,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize,
    overscan: 8,
    scrollMargin: margin,
    rangeExtractor,
    measureElement: measurePanelRow,
    observeElementOffset: observePanelOffset,
    useAnimationFrameWithResizeObserver: true,
  });
  useImperativeHandle(
    props.capturePosition,
    () => () => ({
      offset: scroller?.scrollTop ?? 0,
      anchor: scroller && region ? visibleWidthAnchor(scroller, region) : null,
    }),
    [scroller, region],
  );

  // A reused tab scrollport can still have its previous dimensions
  // before the new virtualizer attaches. Measure after attachment.
  const { loadMore } = props;
  useEffect(() => {
    if (!loadMore || scroller === null) return;
    let previous = scroller.scrollTop;
    const fill = (): void => {
      if (
        scroller.clientHeight > 0 &&
        scroller.scrollHeight <= scroller.clientHeight
      )
        loadMore();
    };
    // Overscan, pins and focus navigation can mount the last row early.
    const scroll = (): void => {
      const offset = scroller.scrollTop;
      const down = offset > previous;
      previous = offset;
      if (!down || scroller.clientHeight === 0) return;
      if (scroller.scrollHeight - scroller.clientHeight - offset <= 48)
        loadMore();
    };
    scroller.addEventListener("scroll", scroll);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fill);
    observer?.observe(scroller);
    for (const child of scroller.children) observer?.observe(child);
    fill();
    return () => {
      observer?.disconnect();
      scroller.removeEventListener("scroll", scroll);
    };
  }, [loadMore, scroller]);
  useLayoutEffect(() => {
    if (
      region === null ||
      scroller === null ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const fontProbe = region.querySelector<HTMLElement>(
      "[data-panel-font-probe]",
    );
    if (fontProbe === null) return;
    const initialVisibleWidth = visibleRegionWidth(region, scroller);
    rowWidth.current = initialVisibleWidth;
    let appliedWidth = appliedCacheWidth.current;
    if (appliedWidth === null && initialVisibleWidth !== null) {
      appliedWidth = initialVisibleWidth;
      appliedCacheWidth.current = initialVisibleWidth;
    }
    let previousHeight = scroller.clientHeight;
    if (previousHeight > 0) {
      const max = scroller.scrollHeight - previousHeight;
      scrollSample.current =
        max > 0 && Math.abs(scroller.scrollTop - max) <= 0.5
          ? { offset: scroller.scrollTop, height: previousHeight }
          : null;
      observedMax.current = max;
    }
    let nextWidth = 0;
    let frame: number | null = null;
    let active = true;
    const initialFontSize = fontProbe.getBoundingClientRect().height;
    if (appliedFontSize.current === null && initialFontSize > 0)
      appliedFontSize.current = initialFontSize;
    const logicalAnchor = (
      widening: boolean,
      priorHeight: number,
      priorMax: number | null,
    ): WidthAnchor | null => {
      if (scroller.scrollTop === 0)
        return { key: null, offset: 0, atEnd: false };
      // A shrink must use the old viewport; a growth may already clamp to
      // the new maximum before ResizeObserver runs.
      const liveMax = scroller.scrollHeight - scroller.clientHeight;
      if (
        widening &&
        ((priorMax !== null &&
          priorMax > 0 &&
          Math.abs(scroller.scrollTop - priorMax) <= 0.5 &&
          scrollSample.current?.height === priorHeight &&
          Math.abs(scrollSample.current.offset - scroller.scrollTop) <= 0.5) ||
          (liveMax > 0 && Math.abs(scroller.scrollTop - liveMax) <= 0.5))
      )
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
    const applyWidth = (
      anchor: WidthAnchor | null,
      fontChanged: boolean,
    ): void => {
      if (widthResetUnavailable(scroller, nextWidth, appliedWidth, fontChanged))
        return;
      const liveWidth = Number.parseFloat(getComputedStyle(region).width);
      if (!Number.isFinite(liveWidth) || liveWidth <= 0) return;
      const liveFontSize = fontProbe.getBoundingClientRect().height;
      if (fontChanged && liveFontSize <= 0) return;
      appliedWidth = nextWidth;
      appliedCacheWidth.current = nextWidth;
      rowWidth.current = liveWidth;
      if (fontChanged) {
        appliedFontSize.current = liveFontSize;
      }
      widthAnchor.current = anchor;
      const adjust = virtualizer.shouldAdjustScrollPositionOnItemSizeChange;
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
      widthTransaction.current = true;
      try {
        // Rewrapped rows and their absolute positions must commit together
        // before the browser paints the changed width.
        flushSync(() => {
          setMargin(regionMargin(region, scroller));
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
      fontChanged: boolean,
    ): void => {
      let needsFontReset = fontChanged;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        nextWidth = Number.parseFloat(getComputedStyle(region).width);
        if (
          !Number.isFinite(nextWidth) ||
          nextWidth <= 0 ||
          (nextWidth === appliedWidth && !needsFontReset)
        )
          break;
        const previousWidth = appliedWidth;
        // A synchronous commit can service a reveal before the next pass.
        applyWidth(
          widthIntent.current === intent ? anchor : null,
          needsFontReset,
        );
        needsFontReset = false;
        if (appliedWidth === previousWidth) break;
      }
    };
    const observer = new ResizeObserver(() => {
      const priorHeight = previousHeight;
      const priorMax = observedMax.current;
      if (scroller.clientHeight > 0) {
        previousHeight = scroller.clientHeight;
        observedMax.current = scroller.scrollHeight - previousHeight;
      }
      if (scroller.clientWidth === 0 || scroller.clientHeight === 0) {
        nextWidth = 0;
        return;
      }
      const live = Number.parseFloat(getComputedStyle(region).width);
      const liveFontSize = fontProbe.getBoundingClientRect().height;
      if (!Number.isFinite(live) || live <= 0 || liveFontSize <= 0) return;
      if (appliedFontSize.current === null)
        appliedFontSize.current = liveFontSize;
      const fontChanged = liveFontSize !== appliedFontSize.current;
      if (appliedWidth === null) {
        appliedWidth = live;
        appliedCacheWidth.current = live;
        rowWidth.current = live;
        if (!fontChanged) return;
      }
      if (live === appliedWidth && !fontChanged) return;
      if (widthResetUnavailable(scroller, live, appliedWidth, fontChanged))
        return;
      const anchor =
        widthAnchor.current ??
        logicalAnchor(live > appliedWidth, priorHeight, priorMax) ??
        visibleWidthAnchor(scroller, region);
      const intent = widthIntent.current;
      observer.unobserve(scroller);
      observer.unobserve(fontProbe);
      const rearm = (): void => {
        if (!active) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          if (active) {
            observer.observe(scroller);
            observer.observe(fontProbe);
          }
        });
      };
      try {
        refreshWidths(anchor, intent, fontChanged);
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
    observer.observe(fontProbe);
    return () => {
      observer.disconnect();
      active = false;
      if (frame !== null) cancelAnimationFrame(frame);
      scroller.removeEventListener("wheel", supersedeWidthAnchor);
      scroller.removeEventListener("touchstart", supersedeWidthAnchor);
      scroller.removeEventListener("pointerdown", supersedeWidthAnchor);
      scroller.removeEventListener("keydown", onKeyDown);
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
  const viewportHeight = virtualizer.scrollRect?.height;
  // Overscan, pins and keyboard neighbours may mount rows far outside the
  // viewport. Only the intersection with the scrollport can trigger reads.
  useLayoutEffect(() => {
    if (!onVisibleRows) return;
    if (!region || !scroller || !viewportHeight) {
      onVisibleRows(null);
      return;
    }
    const search = scroller.querySelector<HTMLElement>(
      '[data-testid="task-panel-bots-search-bar"]',
    );
    const report = (): void => {
      if (
        !region.isConnected ||
        !scroller.clientWidth ||
        !scroller.clientHeight ||
        document.hidden
      ) {
        onVisibleRows(null);
        return;
      }
      const covered = search
        ? Math.max(
            0,
            search.getBoundingClientRect().bottom -
              scroller.getBoundingClientRect().top -
              scroller.clientTop,
          )
        : 0;
      const top = scroller.scrollTop + scroller.clientTop - margin;
      const start = Math.max(0, top + covered);
      const end = Math.min(totalSize, top + scroller.clientHeight);
      const visible =
        end > start
          ? viewportWindow(virtualizer, start + margin, end - start)
          : null;
      onVisibleRows(
        visible === null
          ? []
          : rows.slice(visible.first, visible.last + 1).map((row) => row.key),
      );
    };
    report();
    scroller.addEventListener("scroll", report, { passive: true });
    document.addEventListener("visibilitychange", report);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(report);
    observer?.observe(scroller);
    observer?.observe(region);
    if (search) observer?.observe(search);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", report);
      scroller.removeEventListener("scroll", report);
    };
  }, [
    margin,
    onVisibleRows,
    region,
    rows,
    scroller,
    totalSize,
    virtualizer,
    viewportHeight,
  ]);
  // A size commit can change the end without a scroller resize or scroll.
  useLayoutEffect(() => {
    if (scroller === null || scroller.clientHeight === 0) return;
    observedMax.current = scroller.scrollHeight - scroller.clientHeight;
  }, [scroller, totalSize, margin]);
  const tabId = useEpicViewTabId();
  const request = useSidebarNodeRevealRequest(tabId ?? "");
  const range = items.map((item) => item.key).join("\n");
  const layoutReady = (virtualizer.scrollRect?.height ?? 0) > 0;
  const revealIndex = useMemo(
    () =>
      request === null
        ? -1
        : rows.findIndex((row) => row.nodeId === request.nodeId),
    [request, rows],
  );
  useLayoutEffect(() => {
    if (
      request === null ||
      tabId === null ||
      region === null ||
      !layoutReady ||
      !props.revealActive
    )
      return;
    if (
      typeof region.checkVisibility === "function" &&
      !region.checkVisibility()
    )
      return;
    if (revealSidebarNode(region, request.nodeId, request.nonce)) {
      if (scroller !== null) {
        const search = scroller.querySelector<HTMLElement>(
          '[data-testid="task-panel-bots-search-bar"]',
        );
        const row = region.querySelector<HTMLElement>(
          `[data-sidebar-reveal-nonce="${String(request.nonce)}"]`,
        );
        if (search !== null && row !== null) {
          const covered =
            search.getBoundingClientRect().bottom -
            row.getBoundingClientRect().top;
          if (covered > 0) scroller.scrollTop -= covered;
        }
      }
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
    props.revealActive,
    tabId,
    region,
    scroller,
    range,
    layoutReady,
    virtualizer,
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
    const anchor = widthAnchor.current;
    if (anchor === null && !widthTransaction.current) return;
    if (
      !anchorLayoutReady(region, virtualizer, margin, widthTransaction.current)
    )
      return;
    if (anchor === null || scroller === null) return;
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
    margin,
    region,
    rows.length,
    scroller,
    totalSize,
    virtualizer,
  ]);

  const edges = useAttentionEdges(rows, props.testId, virtualizer, margin);
  const mounted = items.map((item) => ({
    key: rows[item.index].key,
    node: (
      <VirtualPanelItem
        key={item.key}
        row={rows[item.index]}
        index={item.index}
        top={item.start - margin}
        measure={virtualizer.measureElement}
        pin={pins.pin}
        onLostFocus={clearFocusedKey}
      />
    ),
  }));
  return (
    <VirtualRowPinContext.Provider value={pins}>
      <div
        ref={setRegion}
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
        <span
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 h-0 overflow-hidden"
        >
          <span data-panel-font-probe="" className="block h-[1rem] w-0" />
        </span>
        {edges.top}
        {props.arrange === null
          ? mounted.map((row) => row.node)
          : props.arrange(mounted)}
        {edges.bottom}
      </div>
    </VirtualRowPinContext.Provider>
  );
}

function VirtualPanelItem(props: {
  readonly row: PanelVirtualRow;
  readonly index: number;
  readonly top: number;
  readonly measure: (element: HTMLDivElement | null) => void;
  readonly pin: (key: string) => () => void;
  readonly onLostFocus: (key: string) => void;
}): ReactNode {
  const focusObserver = useRef<MutationObserver | null>(null);
  const releaseFocus = useRef<(() => void) | null>(null);
  const unregisterAnchor = useRef<(() => void) | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const { pin, row, index, top, measure } = props;
  const hold = useCallback(() => pin(row.key), [pin, row.key]);
  const { onLostFocus } = props;
  const armFocus = useCallback(
    (shell: HTMLDivElement): void => {
      if (releaseFocus.current !== null) return;
      releaseFocus.current = hold();
      const observer = new MutationObserver(() => {
        if (shell.contains(shell.ownerDocument.activeElement)) return;
        observer.disconnect();
        focusObserver.current = null;
        releaseFocus.current?.();
        releaseFocus.current = null;
        onLostFocus(row.key);
      });
      observer.observe(shell, { childList: true, subtree: true });
      focusObserver.current = observer;
    },
    [hold, onLostFocus, row.key],
  );
  const bindShell = useCallback(
    (element: HTMLDivElement | null) => {
      shellRef.current = element;
      unregisterAnchor.current?.();
      unregisterAnchor.current =
        element === null ? null : registerOverlayAnchor(element, hold);
      measure(element);
    },
    [hold, measure],
  );
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (shell?.contains(shell.ownerDocument.activeElement)) armFocus(shell);
    return () => {
      focusObserver.current?.disconnect();
      focusObserver.current = null;
      releaseFocus.current?.();
      releaseFocus.current = null;
    };
  }, [armFocus]);
  return (
    <div
      ref={bindShell}
      data-index={index}
      data-row-key={row.key}
      className="absolute left-0 w-full"
      style={{ top }}
      onFocus={(event) => {
        if (event.currentTarget.contains(event.target))
          armFocus(event.currentTarget);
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

function AttentionEdge({
  items,
  top,
}: {
  items: readonly AttentionItem[];
  top: number | null;
}) {
  const { open } = use(AttentionContext);
  const item = items[0];
  const label = items.every((entry) => entry.tone === "unread")
    ? "unread"
    : "need attention";
  return (
    <div
      className="pointer-events-none sticky z-10 flex h-0 justify-center"
      style={top === null ? { top: "100%" } : { top }}
    >
      <div
        className={
          top === null
            ? "pointer-events-auto -translate-y-full h-fit"
            : "pointer-events-auto h-fit"
        }
      >
        {/* `outline` is see-through in dark, and on hover in light. */}
        <span className="opaque-background inline-flex rounded-sm text-foreground shadow-sm">
          <Button variant="outline" size="xs" onClick={() => open(item)}>
            {top === null ? "↓" : "↑"} {items.length} {label}
          </Button>
        </span>
      </div>
    </div>
  );
}

function useAttentionEdges(
  rows: readonly PanelVirtualRow[],
  testId: string,
  virtualizer: Virtualizer<HTMLElement, HTMLDivElement>,
  margin: number,
) {
  "use no memo";
  const attention = use(AttentionContext);
  const indexed = useMemo(
    () =>
      testId !== "task-panel-bots" || attention.chats.size === 0
        ? []
        : rows.flatMap((row, index) => {
            const item =
              row.nodeId === null ? undefined : attention.chats.get(row.nodeId);
            return item ? [{ index, item }] : [];
          }),
    [attention.chats, testId, rows],
  );
  const { above, below } = offscreenAttention(indexed, virtualizer, margin);
  return {
    top: above.length > 0 && (
      <AttentionEdge items={above.reverse()} top={margin} />
    ),
    bottom: below.length > 0 && <AttentionEdge items={below} top={null} />,
  };
}

function offscreenAttention(
  indexed: readonly { index: number; item: AttentionItem }[],
  virtualizer: Virtualizer<HTMLElement, HTMLDivElement>,
  margin: number,
) {
  const above: AttentionItem[] = [];
  const below: AttentionItem[] = [];
  if ((virtualizer.scrollRect?.height ?? 0) > 0 && indexed.length > 0) {
    const offset = virtualizer.scrollOffset ?? 0;
    const height = virtualizer.scrollRect?.height ?? 0;
    for (const { index, item } of indexed) {
      const measurement = virtualizer.measurementsCache.at(index);
      if (!measurement) continue;
      if (measurement.end <= offset + margin) above.push(item);
      else if (measurement.start >= offset + height) below.push(item);
    }
  }
  return { above, below };
}
