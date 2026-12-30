import {
  LegendList,
  type LegendListReaderAnchor,
  type LegendListReaderAnchorCandidate,
  type LegendListReaderAnchorHeld,
  type LegendListRef,
  type MaintainVisibleContentPositionConfig,
} from "@legendapp/list/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { isRecord } from "@/lib/editor/prosemirror-json";

/**
 * The chat transcript's list (`LegendList`) holding a reader anchor set by
 * hand: the page stands in for the app that captures what a reader away from
 * the end is looking at and passes it as `readerAnchor`, so the list's hold is
 * driven on its own, before any app code supplies one.
 *
 * Sixty rows of content `c0` to `c59`, each a media block, a paragraph and a
 * tail block. The paragraph is the reading element
 * (`[data-reading=<content id>]`); its text reflows with the pane's width
 * (`[data-testid=pane]`, 600x700 at load). `__resizeBlock` sets a media or
 * tail block's height on its element with no React commit, so the list's
 * ResizeObserver is the only one to hear of it, and keeps that height for the
 * row's later renders. `__reindex` gives every row a new list key for the same
 * content, as the transcript's window does on a re-index, and remaps the
 * anchor's candidates to the new keys in the same commit.
 *
 * The scroller is `[data-testid=list]`. Every hold the list reports
 * (`legend-list-reader-anchor-held`), every write it announces
 * (`legend-list-scroller-moved`), every scroll event and every wheel event is
 * logged with the animation frame it arrived in (`__log`). `__wheelPlan` is
 * what the page, as the app, does about the next wheel: retire the anchor in
 * the wheel's own handler or not, and resize a block on the first scroll event
 * after it. Scroll events run before the frame's ResizeObserver delivery, so
 * the list's size pass for that block runs in the frame the wheel scrolled in,
 * after the scroll.
 *
 * `__setPaneHeight` and `__setHeaderHeight` change the pane's and the list
 * header's (`[data-testid=header]`, 40px at load) size on their elements with
 * no React commit and no data change. `__scrollToEnd` queues
 * `scrollToEnd()` on the list. `__retireOnRead` makes the next reading
 * element a candidate's `node` function returns (anchors captured with their
 * node) first retire the anchor's generation, as an app does when the reader's
 * input lands while the list is reading the anchor; `__retireOnViewable`
 * does the same from the list's `onViewableItemsChanged`, which a scroll
 * command reaches while it is being issued. `__reindexWithoutHeader` removes
 * the header in the commit that re-keys. `__scrollToOffset` is a non-animated
 * `scrollToOffset`; `__recheck` is the app's `recheckReaderAnchor`;
 * `__setOverflow` makes the scroller's overflow reach past its content with
 * no box change. `__refill` is `__reindex` as fresh data (the list's
 * `dataKey` changes with the rows and the remapped anchor), and `?initial=end`
 * loads the list with its first-paint scroll to the end, which fresh data
 * arms again. `&jump=<offset>` with it is a listener of the list's own size
 * that calls a non-animated `scrollToOffset` the first time that size changes
 * with the scroller at the end: inside the re-layout that ends that scroll,
 * which moves the end when `&estimate=<height>` (300 without it) is far under
 * the rows' own height.
 *
 * `?anchor=missing` mounts with an anchor whose only key is in no row, and
 * `?anchor=refused` with one on a row of the data whose `canHold` says no.
 * `__refuseHold` gives the committed anchor such a `canHold`.
 *
 * The list types each row (`getItemType`) as content or placeholder.
 * `__makePlaceholder` swaps a content's row for an empty block of a height and
 * `__loadRow` swaps it back, each in one commit under the same list key.
 * `__rowTop` is a content's row, either way, down from the scroller's top.
 * `__prependRowsAndLoad` adds 35 rows above and swaps a placeholder back in
 * that same commit, as a chat does when its older messages arrive; given a
 * `last` row, it also drops the rows below that one.
 *
 * `__armUnderLock` appends a row with no anchor supplied, a structural commit
 * that arms the list's anchor lock, and resizes a block, so the list leaves
 * the size pass for an animation frame. A microtask queued from the row's
 * `onItemSizeChanged` runs between the two: it records
 * `__readerAnchorArmed`, captures the plan's anchor if it has one, then does
 * the plan's step.
 */

type Block = "media" | "tail";

interface BlockResize {
  readonly contentId: string;
  readonly block: Block;
  readonly height: number;
}

interface AnchorSpec {
  readonly generation: number;
  /** Content ids, in the order the list tries them. */
  readonly contentIds: readonly string[];
  /** Whether each candidate names its reading element, or only its offset. */
  readonly withNode: boolean;
}

interface WheelPlan {
  readonly retire: boolean;
  readonly resize: BlockResize | null;
}

/** What runs while the size pass waits for its frame: the app's recheck, or
 *  the reader's scroll up by 150px once the anchor is retired. */
type UnderLockStep = "recheck" | "retire-and-scroll";

interface UnderLockPlan {
  /** Committed once the size pass waits for its frame; null for none. */
  readonly anchor: AnchorSpec | null;
  readonly resize: BlockResize;
  readonly step: UnderLockStep;
}

interface ShrinkObservation {
  readonly previous: number;
  readonly size: number;
  readonly inCommand: boolean;
}

interface ScrollToOffsetResult {
  readonly lockBeforePosition: number | null;
  readonly commandIssued: boolean;
  readonly shrinks: readonly ShrinkObservation[];
}

interface CommandShrinkTarget {
  readonly contentId: string;
  readonly minDrop: number;
  readonly command: unknown;
  readonly shrinks: ShrinkObservation[];
}

interface Armed {
  readonly frame: number;
  /** Whether the deferred size pass waited for its frame. */
  readonly framePending: boolean;
}

/** A held report; `refused` is absent from lists that predate it. */
type HeldDetail = Omit<LegendListReaderAnchorHeld, "refused"> & {
  readonly refused: boolean | undefined;
};

interface ScrollerMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

type LogEntry =
  | {
      readonly kind: "held";
      readonly frame: number;
      readonly scrollTop: number;
      readonly detail: HeldDetail;
    }
  | {
      readonly kind: "moved";
      readonly frame: number;
      readonly scrollTop: number;
      readonly from: number;
      readonly to: number;
      readonly cause: string;
    }
  | {
      readonly kind: "scroll" | "wheel";
      readonly frame: number;
      readonly scrollTop: number;
    };

interface ViewableEntry {
  readonly start: number;
  readonly end: number;
  readonly startBuffered: number;
  readonly endBuffered: number;
}

declare global {
  interface Window {
    /** The offset the view stood at when `?jump` took it; unset until then. */
    __jumpedFrom?: number;
    /** Sets the anchor from where each content's reading element stands now. */
    __capture?: (spec: AnchorSpec) => LegendListReaderAnchor;
    /** Sets an anchor of these list keys, each with no element and no offsets. */
    __setAnchorKeys?: (generation: number, keys: readonly string[]) => void;
    /** Stops supplying an anchor. */
    __clearAnchor?: () => void;
    /** `retireReaderAnchor` on the list, for the generation last supplied. */
    __retire?: () => boolean;
    /** `retireReaderAnchor` on the list for a given generation, supplied or not. */
    __retireGeneration?: (generation: number) => boolean;
    __resizeBlock?: (resize: BlockResize) => void;
    /** New list keys for every row, the anchor remapped in the same commit. */
    __reindex?: () => void;
    /** Sets the pane's width on its element, with no React commit. */
    __setPaneWidth?: (width: number) => void;
    /** Sets the pane's height on its element, with no React commit. */
    __setPaneHeight?: (height: number) => void;
    /** Sets the list header's height on its element, with no React commit. */
    __setHeaderHeight?: (height: number) => void;
    __refuseHold?: () => void;
    __makePlaceholder?: (contentId: string, height: number) => void;
    __loadRow?: (contentId: string) => void;
    __rowTop?: (contentId: string) => number | null;
    /** Same as `__reindex`, as fresh data: the list's `dataKey` changes too. */
    __refill?: () => void;
    __refillWithCommand?: (index: number) => void;
    __measureRow?: (contentId: string) => void;
    /** Same as `__reindex`, with the list header removed in the same commit. */
    __reindexWithoutHeader?: () => void;
    /** The next `onViewableItemsChanged` the list calls retires the anchor first. */
    __retireOnViewable?: () => void;
    /** Non-animated `scrollToOffset` on the list. */
    __scrollToOffset?: (offset: number) => void;
    /** Non-animated `scrollToOffset` returning the list's completion promise
     *  plus any qualifying row shrink observed while that command stayed active. */
    __scrollToOffsetAsync?: (
      offset: number,
      observedContentId: string,
      minDrop: number,
    ) => Promise<ScrollToOffsetResult>;
    /** `recheckReaderAnchor` on the list for the generation last supplied. */
    __recheck?: () => boolean;
    /** Sets how far past the list's content an absolutely positioned child
     *  makes the scroller's overflow reach (0 removes it): no React commit and
     *  no change to any box the list observes. */
    __setOverflow?: (extent: number) => void;
    /** Queues `scrollToEnd()` on the list. */
    __scrollToEnd?: () => void;
    /** The next node function the list calls retires the anchor first. */
    __retireOnRead?: () => void;
    __scrollToEndOnRead?: () => void;
    /** The reading element's offset from the scroller's top; null unmounted. */
    __reading?: (contentId: string) => number | null;
    __metrics?: () => ScrollerMetrics;
    __armUnderLock?: (plan: UnderLockPlan) => void;
    __readerAnchorArmed?: Armed | null;
    __log?: LogEntry[];
    __viewableLog?: ViewableEntry[];
    __bufferedRange?: () => {
      readonly startBuffered: number;
      readonly endBuffered: number;
    };
    __prependRows?: () => void;
    __prependRowsAndLoad?: (contentId: string, last: string | null) => void;
    __frame?: number;
    /** One-shot: what the page does about the next wheel. */
    __wheelPlan?: WheelPlan | null;
  }
}

interface Row {
  readonly key: string;
  readonly contentId: string;
  readonly text: string;
  /** The height of the empty block standing in for the row; null for content. */
  readonly placeholder: number | null;
}

const ROW_COUNT = 60;
/** `?initial=end` loads the list with its first-paint scroll to the end. */
const startsAtEnd =
  new URLSearchParams(window.location.search).get("initial") === "end";
function numberParam(name: string): number | null {
  const value = new URLSearchParams(window.location.search).get(name);
  return value === null ? null : Number(value);
}
/** Where `?jump` takes the view; null without it. */
const jumpOffset = numberParam("jump");
const estimatedRowHeight = numberParam("estimate") ?? 300;
/** An anchor of one list key, with no element and no offsets. */
function keyAnchor(
  generation: number,
  keys: readonly string[],
): LegendListReaderAnchor {
  return {
    generation,
    candidates: keys.map((key) => ({
      key,
      node: null,
      offsetInRow: 0,
      screenOffset: 0,
    })),
  };
}

function mountAnchor(): LegendListReaderAnchor | undefined {
  switch (new URLSearchParams(window.location.search).get("anchor")) {
    case "missing":
      return keyAnchor(1, ["absent"]);
    case "refused":
      return { ...keyAnchor(1, ["g0-30"]), canHold: () => false };
    default:
      return undefined;
  }
}

const MVCP: MaintainVisibleContentPositionConfig<Row> = {
  data: true,
  size: true,
};
const LOREM =
  "The reader is somewhere in the middle of this paragraph and expects it to stay where it is while the list lays out rows above and around it. ";

const blockHeights = new Map<string, { media: number; tail: number }>(
  Array.from({ length: ROW_COUNT }, (_, index) => [
    `c${String(index)}`,
    { media: index % 3 === 0 ? 80 : 0, tail: 200 },
  ]),
);

function rowsFor(generation: number): Row[] {
  return Array.from({ length: ROW_COUNT }, (_, index) => ({
    key: `g${String(generation)}-${String(index)}`,
    contentId: `c${String(index)}`,
    text: LOREM.repeat(1 + ((index * 7) % 5)),
    placeholder: null,
  }));
}

function blockHeight(contentId: string, block: Block): number {
  const heights = blockHeights.get(contentId);
  if (heights === undefined) throw new Error(`no content ${contentId}`);
  return heights[block];
}

function readingElement(contentId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-reading="${contentId}"]`);
}

// The list keeps its internal state in a ref one of the scroll node's
// ancestors holds.
function findListState(node: HTMLElement): Record<string, unknown> {
  const fiberKey = Object.keys(node).find((key) =>
    key.startsWith("__reactFiber$"),
  );
  let fiber: unknown =
    fiberKey === undefined ? null : Reflect.get(node, fiberKey);
  while (isRecord(fiber)) {
    let hook: unknown = fiber.memoizedState;
    while (isRecord(hook)) {
      const ref: unknown = hook.memoizedState;
      const current: unknown = isRecord(ref) ? ref.current : undefined;
      if (isRecord(current) && "scrollAdjustHandler" in current) {
        return current;
      }
      hook = hook.next;
    }
    fiber = fiber.return;
  }
  throw new Error("no list state");
}

function framePending(node: HTMLElement): boolean {
  const work: unknown = findListState(node).scheduledWork;
  return (
    isRecord(work) &&
    typeof work.has === "function" &&
    Reflect.apply(work.has, work, ["mvcpRecalculate"]) === true
  );
}

function readHeld(detail: unknown): HeldDetail | null {
  if (!isRecord(detail)) return null;
  const { generation, candidate, key, remainder, pending, refused } = detail;
  if (
    typeof generation !== "number" ||
    typeof candidate !== "number" ||
    (typeof key !== "string" && key !== null) ||
    typeof remainder !== "number" ||
    typeof pending !== "boolean" ||
    (typeof refused !== "boolean" && refused !== undefined)
  ) {
    return null;
  }
  return { generation, candidate, key, remainder, pending, refused };
}

function TranscriptRow({ row }: { readonly row: Row }) {
  if (row.placeholder !== null) {
    return (
      <div
        key="placeholder"
        data-row={row.key}
        data-content={row.contentId}
        style={{ height: row.placeholder, background: "#ddd" }}
      />
    );
  }
  return (
    <div
      key="content"
      data-row={row.key}
      data-content={row.contentId}
      style={{
        boxSizing: "border-box",
        borderBottom: "1px solid #ccc",
        padding: 8,
      }}
    >
      <div
        data-media={row.contentId}
        style={{
          height: blockHeight(row.contentId, "media"),
          background: "#eef",
        }}
      />
      <p data-reading={row.contentId} style={{ margin: 0 }}>
        {row.contentId}: {row.text}
      </p>
      <div
        data-tail={row.contentId}
        style={{ height: blockHeight(row.contentId, "tail") }}
      />
    </div>
  );
}

export function Harness() {
  const [{ rows, anchor, header, dataKey }, setView] = useState<{
    rows: readonly Row[];
    anchor: LegendListReaderAnchor | undefined;
    header: boolean;
    dataKey: number;
  }>({ rows: rowsFor(0), anchor: mountAnchor(), header: true, dataKey: 0 });
  const listRef = useRef<LegendListRef>(null);
  const keyGeneration = useRef(0);
  const anchorGeneration = useRef(0);
  const retireOnRead = useRef(false);
  const scrollToEndOnRead = useRef(false);
  const retireOnViewable = useRef(false);
  const underLock = useRef<UnderLockPlan | null>(null);
  const afterMeasure = useRef<((plan: UnderLockPlan) => void) | null>(null);
  const commandShrinkTarget = useRef<CommandShrinkTarget | null>(null);
  const viewableLog = useRef<ViewableEntry[]>([]);

  // A layout effect, so that it listens before the rows are first measured.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (jumpOffset === null) return undefined;
    if (list === null) throw new Error("no list");
    const scroller = list.getScrollableNode();
    if (!scroller) throw new Error("no list scroller");
    const stop = list.getState().listen("totalSize", () => {
      const end = scroller.scrollHeight - scroller.clientHeight;
      if (scroller.scrollTop === 0 || scroller.scrollTop < end - 1) return;
      stop();
      window.__jumpedFrom = scroller.scrollTop;
      list
        .scrollToOffset({ offset: jumpOffset, animated: false })
        .catch(() => undefined);
    });
    return stop;
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (list === null) throw new Error("no list");
    const scroller = list.getScrollableNode();
    if (!scroller) throw new Error("no list scroller");
    const log: LogEntry[] = [];
    window.__log = log;
    window.__viewableLog = viewableLog.current;
    window.__bufferedRange = () => {
      const current = listRef.current?.getState();
      if (current === undefined) throw new Error("no list state");
      return {
        startBuffered: current.startBuffered,
        endBuffered: current.endBuffered,
      };
    };
    window.__frame = 0;
    let frameHandle = requestAnimationFrame(function tick() {
      window.__frame = (window.__frame ?? 0) + 1;
      frameHandle = requestAnimationFrame(tick);
    });
    const frame = (): number => window.__frame ?? 0;
    const resizeBlock = ({ contentId, block, height }: BlockResize): void => {
      const heights = blockHeights.get(contentId);
      if (heights === undefined) throw new Error(`no content ${contentId}`);
      heights[block] = height;
      const element = document.querySelector<HTMLElement>(
        `[data-${block}="${contentId}"]`,
      );
      if (element !== null) element.style.height = `${String(height)}px`;
    };
    const onHeld = (event: Event): void => {
      const detail =
        event instanceof CustomEvent ? readHeld(event.detail) : null;
      if (detail === null) throw new Error("unreadable held report");
      log.push({
        kind: "held",
        frame: frame(),
        scrollTop: scroller.scrollTop,
        detail,
      });
    };
    const onMoved = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      if (!isRecord(detail)) return;
      const { from, to, cause } = detail;
      if (
        typeof from !== "number" ||
        typeof to !== "number" ||
        typeof cause !== "string"
      ) {
        return;
      }
      log.push({
        kind: "moved",
        frame: frame(),
        scrollTop: scroller.scrollTop,
        from,
        to,
        cause,
      });
    };
    let resizeOnScroll: BlockResize | null = null;
    const onScroll = (): void => {
      log.push({
        kind: "scroll",
        frame: frame(),
        scrollTop: scroller.scrollTop,
      });
      if (resizeOnScroll !== null) {
        resizeBlock(resizeOnScroll);
        resizeOnScroll = null;
      }
    };
    // Not passive: the wheel reaches this handler before the scroller moves,
    // as an app's own wheel listener does.
    const onWheel = (): void => {
      log.push({
        kind: "wheel",
        frame: frame(),
        scrollTop: scroller.scrollTop,
      });
      const plan = window.__wheelPlan;
      if (plan === undefined || plan === null) return;
      window.__wheelPlan = null;
      if (plan.retire)
        listRef.current?.retireReaderAnchor(anchorGeneration.current);
      resizeOnScroll = plan.resize;
    };
    scroller.addEventListener("legend-list-reader-anchor-held", onHeld);
    scroller.addEventListener("legend-list-scroller-moved", onMoved);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", onWheel, { passive: false });

    window.__capture = ({ generation, contentIds, withNode }) => {
      const top = scroller.getBoundingClientRect().top;
      const candidates: LegendListReaderAnchorCandidate[] = [];
      for (const contentId of contentIds) {
        const row = document.querySelector<HTMLElement>(
          `[data-content="${contentId}"]`,
        );
        // A placeholder has no reading element: its row is what is read.
        const reading = readingElement(contentId) ?? row;
        const key = row?.dataset.row;
        if (reading === null || row === null || key === undefined) {
          throw new Error(`${contentId} is not mounted`);
        }
        const readingTop = reading.getBoundingClientRect().top;
        candidates.push({
          key,
          ...{ captureKey: contentId },
          node:
            withNode && reading !== row
              ? () => {
                  if (retireOnRead.current) {
                    retireOnRead.current = false;
                    listRef.current?.retireReaderAnchor(
                      anchorGeneration.current,
                    );
                  }
                  if (scrollToEndOnRead.current) {
                    scrollToEndOnRead.current = false;
                    listRef.current
                      ?.scrollToEnd({ animated: false })
                      .catch(() => undefined);
                  }
                  return readingElement(contentId);
                }
              : null,
          offsetInRow: readingTop - row.getBoundingClientRect().top,
          screenOffset: readingTop - top,
        });
      }
      const captured: LegendListReaderAnchor = { generation, candidates };
      anchorGeneration.current = generation;
      flushSync(() => {
        setView((current) => ({ ...current, anchor: captured }));
      });
      return captured;
    };
    window.__setAnchorKeys = (generation, keys) => {
      anchorGeneration.current = generation;
      const anchor = keyAnchor(generation, keys);
      flushSync(() => {
        setView((current) => ({ ...current, anchor }));
      });
    };
    window.__clearAnchor = () => {
      flushSync(() => {
        setView((current) => ({ ...current, anchor: undefined }));
      });
    };
    window.__retire = () =>
      listRef.current?.retireReaderAnchor(anchorGeneration.current) ?? false;
    window.__retireGeneration = (generation) =>
      listRef.current?.retireReaderAnchor(generation) ?? false;
    window.__resizeBlock = resizeBlock;
    window.__measureRow = (contentId) => {
      const row = document.querySelector<HTMLElement>(
        `[data-content="${contentId}"]`,
      );
      const key = row?.dataset.row;
      const size = row?.parentElement?.getBoundingClientRect();
      if (key === undefined || size === undefined)
        throw new Error("no mounted row");
      listRef.current?.setItemSize(key, {
        height: size.height,
        width: size.width,
      });
    };
    const setPlaceholder = (
      contentId: string,
      placeholder: number | null,
    ): void => {
      flushSync(() => {
        setView((current) => ({
          ...current,
          rows: current.rows.map((row) =>
            row.contentId === contentId ? { ...row, placeholder } : row,
          ),
        }));
      });
    };
    window.__makePlaceholder = setPlaceholder;
    window.__loadRow = (contentId) => {
      setPlaceholder(contentId, null);
    };
    window.__rowTop = (contentId) => {
      const row = document.querySelector(`[data-content="${contentId}"]`);
      return row === null
        ? null
        : row.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top;
    };
    window.__refuseHold = () => {
      flushSync(() => {
        setView((current) =>
          current.anchor === undefined
            ? current
            : {
                ...current,
                anchor: { ...current.anchor, canHold: () => false },
              },
        );
      });
    };
    window.__armUnderLock = (plan) => {
      window.__readerAnchorArmed = null;
      underLock.current = plan;
      flushSync(() => {
        setView((current) => ({
          ...current,
          rows: [
            ...current.rows,
            {
              key: "appended",
              contentId: "c59",
              text: LOREM,
              placeholder: null,
            },
          ],
        }));
      });
      resizeBlock(plan.resize);
    };
    afterMeasure.current = (plan) => {
      window.__readerAnchorArmed = {
        frame: frame(),
        framePending: framePending(scroller),
      };
      if (plan.anchor !== null) window.__capture?.(plan.anchor);
      if (plan.step === "recheck") {
        window.__recheck?.();
        return;
      }
      window.__retire?.();
      scroller.scrollTop -= 150;
    };
    const reindex = (
      withHeader: boolean,
      freshData: boolean,
      commandIndex: number | undefined,
    ): void => {
      let queuedCommand = false;
      keyGeneration.current += 1;
      const next = rowsFor(keyGeneration.current);
      flushSync(() => {
        setView((current) => {
          const remapped =
            current.anchor === undefined
              ? undefined
              : {
                  ...current.anchor,
                  ...(commandIndex === undefined
                    ? {}
                    : {
                        canHold: () => {
                          if (!queuedCommand) {
                            queuedCommand = true;
                            listRef.current
                              ?.scrollToIndex({
                                index: commandIndex,
                                animated: false,
                              })
                              .catch(() => undefined);
                          }
                          return false;
                        },
                      }),
                  candidates: current.anchor.candidates.map((candidate) => {
                    const index = current.rows.findIndex(
                      (row) => row.key === candidate.key,
                    );
                    // A key in no row names none after the re-key either.
                    return index === -1
                      ? candidate
                      : { ...candidate, key: next[index].key };
                  }),
                };
          return {
            rows: next,
            anchor: remapped,
            header: withHeader,
            dataKey: freshData ? current.dataKey + 1 : current.dataKey,
          };
        });
      });
    };
    const prependRows = (change: (rows: readonly Row[]) => Row[]): void => {
      flushSync(() => {
        setView((current) => ({
          ...current,
          rows: [...rowsFor(1).slice(0, 35), ...change(current.rows)],
        }));
      });
    };
    window.__prependRows = () => {
      prependRows((rows) => [...rows]);
    };
    window.__prependRowsAndLoad = (contentId, last) => {
      prependRows((rows) => {
        const end = rows.findIndex((row) => row.contentId === last);
        return rows
          .slice(0, end === -1 ? rows.length : end + 1)
          .map((row) =>
            row.contentId === contentId ? { ...row, placeholder: null } : row,
          );
      });
    };
    window.__reindex = () => {
      reindex(true, false, undefined);
    };
    window.__reindexWithoutHeader = () => {
      reindex(false, false, undefined);
    };
    window.__refill = () => {
      reindex(true, true, undefined);
    };
    window.__refillWithCommand = (index) => reindex(true, true, index);
    let overflow: HTMLElement | null = null;
    window.__setPaneWidth = (width) => {
      const pane = document.querySelector<HTMLElement>('[data-testid="pane"]');
      if (pane === null) throw new Error("no pane");
      pane.style.width = `${String(width)}px`;
    };
    window.__setPaneHeight = (height) => {
      const pane = document.querySelector<HTMLElement>('[data-testid="pane"]');
      if (pane === null) throw new Error("no pane");
      pane.style.height = `${String(height)}px`;
    };
    window.__setHeaderHeight = (height) => {
      const header = document.querySelector<HTMLElement>(
        '[data-testid="header"]',
      );
      if (header === null) throw new Error("no header");
      header.style.height = `${String(height)}px`;
    };
    window.__scrollToEnd = () => {
      listRef.current?.scrollToEnd().catch(() => undefined);
    };
    window.__retireOnRead = () => {
      retireOnRead.current = true;
    };
    window.__scrollToEndOnRead = () => {
      scrollToEndOnRead.current = true;
    };
    window.__retireOnViewable = () => {
      retireOnViewable.current = true;
    };
    window.__scrollToOffset = (offset) => {
      listRef.current
        ?.scrollToOffset({ offset, animated: false })
        .catch(() => undefined);
    };
    window.__scrollToOffsetAsync = async (
      offset,
      observedContentId,
      minDrop,
    ) => {
      if (listRef.current === null) {
        throw new Error("no list");
      }
      const lock = findListState(scroller).mvcpAnchorLock;
      const lockBeforePosition =
        isRecord(lock) && typeof lock.position === "number"
          ? lock.position
          : null;
      const done = listRef.current.scrollToOffset({ offset, animated: false });
      const command = findListState(scroller).scrollingTo;
      const target: CommandShrinkTarget = {
        contentId: observedContentId,
        minDrop,
        command,
        shrinks: [],
      };
      commandShrinkTarget.current = target;
      try {
        await done;
      } finally {
        if (commandShrinkTarget.current === target) {
          commandShrinkTarget.current = null;
        }
      }
      return {
        lockBeforePosition,
        commandIssued: isRecord(command),
        shrinks: target.shrinks,
      };
    };
    window.__recheck = () =>
      listRef.current?.recheckReaderAnchor(anchorGeneration.current) ?? false;
    window.__setOverflow = (extent) => {
      overflow?.remove();
      overflow = null;
      if (extent <= 0) return;
      overflow = document.createElement("div");
      overflow.dataset.testid = "overflow";
      // Taller than the content by `extent`: only the scroller's overflow
      // grows, not the box of the list or its content.
      overflow.style.cssText = `position:absolute;left:0;width:1px;top:${String(
        scroller.scrollHeight,
      )}px;height:${String(extent)}px`;
      scroller.append(overflow);
    };
    window.__reading = (contentId) => {
      const reading = readingElement(contentId);
      return reading === null
        ? null
        : reading.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top;
    };
    window.__metrics = () => ({
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
    });
    window.__wheelPlan = null;
    return () => {
      cancelAnimationFrame(frameHandle);
      scroller.removeEventListener("legend-list-reader-anchor-held", onHeld);
      scroller.removeEventListener("legend-list-scroller-moved", onMoved);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onWheel);
    };
  }, []);

  return (
    <div data-testid="pane" style={{ width: 600, height: 700 }}>
      <LegendList<Row>
        ref={listRef}
        data={rows}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) => <TranscriptRow row={item} />}
        getItemType={(row) =>
          row.placeholder === null ? "content" : "placeholder"
        }
        estimatedItemSize={estimatedRowHeight}
        drawDistance={500}
        maintainVisibleContentPosition={MVCP}
        readerAnchor={anchor}
        dataKey={String(dataKey)}
        initialScrollAtEnd={startsAtEnd}
        ListHeaderComponent={
          header ? (
            <div
              data-testid="header"
              style={{ height: 40, background: "#fee" }}
            />
          ) : null
        }
        onItemSizeChanged={(info) => {
          const plan = underLock.current;
          const row = rows.find((entry) => entry.key === info.itemKey);
          if (plan !== null && row?.contentId === plan.resize.contentId) {
            underLock.current = null;
            queueMicrotask(() => afterMeasure.current?.(plan));
          }
          const target = commandShrinkTarget.current;
          if (
            target !== null &&
            info.itemData.contentId === target.contentId &&
            info.previous - info.size >= target.minDrop
          ) {
            const scroller = listRef.current?.getScrollableNode();
            const scrollingTo = !scroller
              ? undefined
              : findListState(scroller).scrollingTo;
            target.shrinks.push({
              previous: info.previous,
              size: info.size,
              inCommand:
                isRecord(target.command) && scrollingTo === target.command,
            });
          }
        }}
        onViewableItemsChanged={(info) => {
          viewableLog.current.push({
            start: info.start,
            end: info.end,
            startBuffered: info.startBuffered,
            endBuffered: info.endBuffered,
          });
          if (retireOnViewable.current) {
            retireOnViewable.current = false;
            listRef.current?.retireReaderAnchor(anchorGeneration.current);
          }
        }}
        style={{ height: "100%", position: "relative" }}
        data-testid="list"
      />
    </div>
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(<Harness />);
}
