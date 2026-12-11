import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  defaultRangeExtractor,
  measureElement,
  useVirtualizer,
  type Range,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { revealSidebarNode } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import {
  createVirtualRowPinStore,
  usePinnedRowKeys,
  VirtualRowPinContext,
  withPinnedIndexes,
} from "@/components/epic-canvas/sidebar/virtual-row-pins";
import { OverlayAnchorHoldContext } from "@/components/ui/overlay-anchor-hold";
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

function measureRow(
  element: HTMLDivElement,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLElement, HTMLDivElement>,
): number {
  const size = measureElement(element, entry, instance);
  return size > 0
    ? size
    : (instance.measurementsCache.at(instance.indexFromElement(element))
        ?.size ?? size);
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
}): ReactNode {
  "use no memo";
  const { rows, canFocusRow, canReveal } = props;
  const [region, setRegion] = useState<HTMLDivElement | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [margin, setMargin] = useState(0);
  const [pins] = useState(createVirtualRowPinStore);
  const pinnedKeys = usePinnedRowKeys(pins);
  const indexByKey = useMemo(
    () => new Map(rows.map((row, index) => [row.key, index])),
    [rows],
  );
  const scroller = region?.parentElement ?? null;
  useLayoutEffect(() => {
    if (region === null || scroller === null) return;
    const measure = (): void => {
      const next =
        region.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      setMargin((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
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
    measureElement: measureRow,
  });
  const items = virtualizer.getVirtualItems();
  const tabId = useEpicViewTabId();
  const request = useSidebarNodeRevealRequest(tabId ?? "");
  const range = items.map((item) => item.key).join("\n");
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
      clearSidebarNodeRevealRequest(tabId, request.nonce);
      return;
    }
    if (revealIndex >= 0)
      virtualizer.scrollToIndex(revealIndex, { align: "auto" });
  }, [request, tabId, region, range, virtualizer, revealAllowed, revealIndex]);
  return (
    <VirtualRowPinContext.Provider value={pins}>
      <div
        ref={setRegion}
        id={props.id}
        data-testid={props.testId}
        onFocus={(event) => {
          const row = event.target.closest<HTMLElement>("[data-row-key]");
          if (row?.parentElement === event.currentTarget)
            setFocusedKey(row.dataset.rowKey ?? null);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocusedKey(null);
        }}
        className="relative"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {items.map((item) => (
          <VirtualPanelItem
            key={item.key}
            row={rows[item.index]}
            index={item.index}
            top={item.start - margin}
            measure={virtualizer.measureElement}
            pin={pins.pin}
          />
        ))}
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
}): ReactNode {
  const releaseFocus = useRef<(() => void) | null>(null);
  const { pin, row, index, top, measure } = props;
  const bindShell = useCallback(
    (element: HTMLDivElement | null) => {
      measure(element);
    },
    [measure],
  );
  const hold = useCallback(() => pin(row.key), [pin, row.key]);
  useLayoutEffect(
    () => () => {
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
      onFocus={() => {
        if (releaseFocus.current === null) releaseFocus.current = hold();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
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
