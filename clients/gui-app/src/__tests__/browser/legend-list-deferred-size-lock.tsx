import {
  LegendList,
  type LegendListRef,
  type MaintainVisibleContentPositionConfig,
} from "@legendapp/list/react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import { isRecord } from "@/lib/editor/prosemirror-json";

/**
 * The chat transcript's list (`LegendList`) holding sixty rows of 100px, with
 * the transcript's `maintainVisibleContentPosition` choice: the data channel
 * is on for a commit that changes the row keys and off for a content-only
 * commit. A structural commit arms the list's anchor lock; while it is held, a
 * row's size change is left for an animation frame.
 *
 * The scroller is `[data-testid=list]`, each row `[data-row=row-<n>]`. Each
 * `window.__*` function is the page's handle on one step; the spec
 * (`browser-tests/legend-list-deferred-size-lock.spec.ts`) composes them.
 *
 * `__resizeRow` changes a row's height on its element with no React commit,
 * so the list's ResizeObserver is the only one to hear of it. The observer
 * runs after a frame's animation-frame callbacks, so the frame the list defers
 * to is the next one, and scroll events are dispatched before that frame's
 * callbacks. `__arm` uses both to put a reader's scroll and a release between
 * the deferral and its frame without a timer: the measured row's
 * `onItemSizeChanged` queues a microtask, which runs once the measure has
 * deferred its pass and before the frame.
 *
 * Two releases put the reader's scroll later than that microtask:
 * `after-deferred-frame` scrolls in a frame callback registered after the
 * list's own, so the list's write for the size change and the reader's scroll
 * reach the list as one scroll report, and `two-reports` scrolls twice and
 * sends a scroll event after each, as two reports ahead of the deferred
 * frame (the browser sends one scroll event per frame), and `own-write-first`
 * sends a report with no reader move first, then the reader's. `__structuralPrepend`
 * is a structural commit that appends no row, for a list whose last row must
 * stay last. `__scrollToIndex` is a non-animated `scrollToIndex` on the list,
 * and `__commandInFlight` says whether the list still holds that command.
 *
 * `structural-first` runs a structural commit in that microtask, before the
 * reader's scroll, so an anchored pass compensates the size change ahead of
 * the deferred frame. `layout-pass-first` runs the list's own plain layout
 * pass there instead, the one its render-range settle timer runs, and then
 * the reader's scroll as `none` does; `layout-pass-queued-report` runs the
 * same pass and then releases as `queued-zero-report` does. `layout-pass-cancel`
 * runs that pass before cancelling the pending scroll. `__lateResize` is
 * a row resized in the frame callback of an `after-deferred-frame` release,
 * once the reader has scrolled.
 * `__scrollLocks` is the anchor lock, and whether the deferred size pass
 * still waits, sampled at every scroll event's delivery, in the capture phase,
 * before the list has taken the report; `__sizeLog` is every size change the
 * list reported;
 * `__afterReports` is the lock and the deferred frame once it has.
 * `?height=` and `?draw=` set the scroller's height and the list's
 * `drawDistance`. The list types each row by its kind (`getItemType`):
 * `__makePlaceholders` swaps rows to a placeholder, and `__loadRows` swaps
 * rows from a placeholder to their content, each in one content commit with a
 * new height. The list counts a row's type when it measures it, so a row is
 * made a placeholder and measured before it loads. A row given height 0 is
 * truly 0px tall: no padding, no border. `__hydrate` is one structural commit
 * that loads a placeholder and inserts rows after it, as a long assistant turn
 * splits into parts when it loads.
 */

/** What an armed run does once the measure has deferred its pass. */
type Release =
  | "none"
  | "content-commit"
  | "expire-lock"
  | "cancel-pending-scroll"
  | "unmount"
  | "replace-all"
  | "remove-anchor-row"
  | "after-deferred-frame"
  | "two-reports"
  | "own-write-first"
  | "queued-zero-report"
  | "layout-pass-first"
  | "layout-pass-cancel"
  | "layout-pass-queued-report"
  | "structural-first";

interface ArmPlan {
  /** The row whose size change starts the sequence. */
  readonly rowIndex: number;
  /** How far the reader scrolls up after the release (down when negative);
   *  0 for no scroll. */
  readonly readerDelta: number;
  readonly release: Release;
}

/** The list's anchor lock and deferred frame, read from its internal state. */
interface ListView {
  readonly lock: { readonly id: string } | null;
  /** Whether the deferred size pass ("mvcpRecalculate") waits for its frame. */
  readonly framePending: boolean;
}

declare global {
  interface Window {
    /** One structural commit: a row appended below the view. Arms the lock. */
    __structural?: () => void;
    /** One structural commit: a row added above every other. Arms the lock
     *  and appends nothing. */
    __structuralPrepend?: () => void;
    /** One content-only commit: the last row's label changes, keys unchanged. */
    __contentCommit?: () => void;
    __cancelRangeProjection?: () => void;
    /** The element held at the view edge, for observing hydration. */
    __edgeNode?: () => Element | null;
    __abandonedWidthWasUnlocked?: boolean;
    __releaseLockedWiden?: () => void;
    __armLockedWiden?: (layoutFirst: boolean, discardLock: boolean) => void;
    __lockedWidenObserved?: { id: string; live: boolean };
    /** Records every size report the list takes for a row from now on,
     *  equal sizes included, at the point it stores the size. */
    __watchRowReports?: (key: string) => void;
    /** Each report `__watchRowReports` saw: the size the list stored, with
     *  the row's container width and the scroller width at that moment. */
    __rowReports?: RowReport[];
    /** Sets one row container's width to `width` px, or back to its own
     *  width when null, so its observer reports an unchanged height. */
    __setContainerWidth?: (index: number, width: number | null) => void;
    /** The reading row's stored extent/width pair, or null without one. */
    __edgePair?: () => EdgePair | null;
    __lastListLabel?: () => string | null;
    /** Sets one row's height on its element, with no React commit. */
    __resizeRow?: (index: number, height: number) => void;
    __plainListLayout?: () => void;
    __expireListLock?: () => void;
    __publicOffsets?: number[];
    __cancelListCommand?: () => void;
    __measureRowNow?: (index: number, height: number) => void;
    __endMeasuredFrameInHeader?: () => Promise<{
      waiting: ListView | null;
      afterReport: ListView | null;
      afterFrame: ListView | null;
      cached: boolean;
    }>;
    __handoffAfterInnerShift?: () => {
      waiting: ListView | null;
      afterReport: ListView | null;
      adjustment: number;
    };
    __listAdjustLanding?: () => number | null;
    __firstVisibleIndex?: () => number | null;
    __scrollToOffset?: (offset: number) => void;
    __scrollVisibleIndexIntoView?: () => void;
    __setVisibleAnchorOffset?: (offset: number) => void;
    __applyOrdinarySizeDelta?: (delta: number) => void;
    /** One-shot: runs `plan` when `plan.rowIndex`'s size change is measured. */
    __arm?: (plan: ArmPlan) => void;
    __zeroReportTrusted?: boolean;
    /** Scrolls the scroller up by `delta`; resolves on its next scroll event. */
    __readerScroll?: (delta: number) => Promise<void>;
    /** The lock and the deferred frame now; null when the list is gone. */
    __listView?: () => ListView | null;
    /** Non-animated `scrollToIndex` on the list. */
    __scrollToIndex?: (
      target:
        | number
        | { index: number; viewPosition: number; viewOffset: number },
    ) => Promise<void>;
    /** Whether the list still holds a scroll command (`scrollingTo`). */
    __commandInFlight?: () => boolean;
    /** `__listView()` when the armed sequence started, after the deferral. */
    __armed?: ListView | null;
    /** `__listView()` just before the reader's scroll of an
     *  `after-deferred-frame` release. */
    __lockAtReader?: ListView | null;
    /** One content commit: the rows swap to a placeholder, at a new height. */
    __makePlaceholders?: (changes: readonly RowChange[]) => void;
    /** One content commit: the rows swap from a placeholder to their content,
     *  at a new height. */
    __loadRows?: (changes: readonly RowChange[]) => void;
    /** One structural commit: the row swaps from a placeholder to its content
     *  and rows that were never measured are inserted after it. */
    __hydrate?: (hydration: Hydration) => void;
    /** One-shot: a row resized in the frame callback of an
     *  `after-deferred-frame` release, after the reader's scroll. */
    __lateResize?: LateResize | null;
    /** The anchor lock at each scroll event's delivery, before the list has
     *  taken the report: its row and the time it has left. */
    __scrollLocks?: LockSample[];
    /** The lock and the deferred frame at each scroll event, after the list
     *  has taken the report. */
    __afterReports?: ListView[];
    /** Every size change the list reported through `onItemSizeChanged`. */
    __sizeLog?: SizeChange[];
    /** True once the armed sequence has run its release. */
    __released?: boolean;
  }
}

interface RowReport {
  readonly size: number;
  readonly containerWidth: number;
  readonly listWidth: number;
}

interface EdgePair {
  readonly key: string;
  readonly extent: number | null;
  readonly cross: number | null;
  readonly unverified: boolean;
}

interface LateResize {
  readonly index: number;
  readonly height: number;
}

interface LockSample {
  readonly id: string | null;
  /** Milliseconds until the lock's lifetime ends; null with no lock. */
  readonly ttl: number | null;
  /** Whether the deferred size pass waits for its frame. */
  readonly framePending: boolean;
}

interface SizeChange {
  readonly key: string;
  readonly size: number;
}

/** What a row shows: a placeholder, or the content that replaces it. The list
 *  types each row by it (`getItemType`). */
type RowKind = "placeholder" | "row";

interface RowChange {
  /** The number in the row's id (`row-<index>`), whatever its place in the
   *  data: a commit that adds a row above shifts every place. */
  readonly index: number;
  readonly height: number;
}

/** A hydration: one placeholder row loads, and rows that were never in the
 *  data are inserted right after it. */
interface Hydration {
  /** The number in the loading row's id (`row-<index>`). */
  readonly index: number;
  /** The loaded row's height. */
  readonly height: number;
  /** The heights of the inserted rows, in order; their ids are
   *  `row-<index>#cut<n>`. */
  readonly parts: readonly number[];
}

interface Row {
  readonly id: string;
  readonly kind: RowKind;
  readonly height: number;
  readonly label: string;
}

interface Rows {
  readonly rows: readonly Row[];
  /** Whether the commit that produced `rows` changed the row keys. */
  readonly structural: boolean;
}

const INITIAL_ROWS: readonly Row[] = Array.from({ length: 60 }, (_, index) => ({
  id: `row-${String(index)}`,
  kind: "row",
  height: 100,
  label: `row ${String(index)}`,
}));

const searchParams = new URLSearchParams(window.location.search);
/** `?height=` and `?draw=` set the scroller's height and the list's
 *  `drawDistance` (400 and 500 by default). */
const SCROLLER_HEIGHT = Number(searchParams.get("height") ?? "400");
const DRAW_DISTANCE = Number(searchParams.get("draw") ?? "500");
const HEADER = Number(searchParams.get("header") ?? "0");
// A placeholder and its loaded content can have the same height while their
// elements differ; their text reflows when the view width changes.
const WRAP_HYDRATION = searchParams.has("wrapHydration");
const SHRINK_HYDRATION = searchParams.has("shrinkHydration");
const WRAP_TEXT = "A paragraph for a long reading row. ".repeat(90);

const MVCP_WITH_DATA: MaintainVisibleContentPositionConfig<Row> = {
  data: true,
  size: true,
};
const MVCP_SIZE_ONLY: MaintainVisibleContentPositionConfig<Row> = {
  data: false,
  size: true,
};

function scrollerNode(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="list"]');
}

// The list keeps its internal state in a ref one of the scroll node's
// ancestors holds.
function observeUnlockedWidth(
  armed: boolean,
  measurement: { itemKey: string; previous: number | undefined; size: number },
): void {
  if (
    !armed ||
    measurement.itemKey !== "row-30" ||
    measurement.previous !== 240 ||
    measurement.size !== 380
  )
    return;
  const node = scrollerNode();
  const state = node === null ? null : listState(node);
  window.__abandonedWidthWasUnlocked =
    state !== null && state.mvcpAnchorLock === undefined;
}

function calculateWithoutAnchorCompensation(
  state: Record<string, unknown>,
  layoutFirst: boolean,
  discardLock: boolean,
): void {
  if (!layoutFirst) return;
  const calculate = state.triggerCalculateItemsInView;
  if (typeof calculate !== "function")
    throw new Error("missing layout recalculation");
  const run = calculate as (params: {
    doMVCP: boolean;
    forceFullItemPositions: boolean;
  }) => void;
  run({ doMVCP: false, forceFullItemPositions: true });
  if (!discardLock) return;
  const lock = state.mvcpAnchorLock;
  const retained = isRecord(lock) ? lock.retainedReflows : undefined;
  const hasTransition =
    Array.isArray(retained) &&
    retained.some(
      (batch: unknown) =>
        isRecord(batch) &&
        typeof batch.oldExtent === "number" &&
        Number.isFinite(batch.oldExtent) &&
        typeof batch.oldPosition === "number" &&
        Number.isFinite(batch.oldPosition) &&
        Array.isArray(batch.candidates) &&
        batch.candidates.some(
          (candidate: unknown) =>
            isRecord(candidate) &&
            typeof candidate.basisCross === "number" &&
            typeof candidate.targetCross === "number",
        ),
    );
  if (!hasTransition) {
    throw new Error("missing unconsumed width transition before dropping lock");
  }
  state.mvcpAnchorLock = undefined;
}

function listState(node: HTMLElement): Record<string, unknown> | null {
  const fiberKey = Object.keys(node).find((key) =>
    key.startsWith("__reactFiber$"),
  );
  if (fiberKey === undefined) return null;
  let fiber: unknown = Reflect.get(node, fiberKey);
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
  return null;
}

function readListView(): ListView | null {
  const node = scrollerNode();
  const state = node === null ? null : listState(node);
  if (state === null) return null;
  const lock: unknown = state.mvcpAnchorLock;
  const work: unknown = state.scheduledWork;
  return {
    lock:
      isRecord(lock) && typeof lock.id === "string" ? { id: lock.id } : null,
    framePending:
      isRecord(work) &&
      typeof work.has === "function" &&
      Reflect.apply(work.has, work, ["mvcpRecalculate"]) === true,
  };
}

/** The lock's row and what is left of its lifetime, now. */
function readLockSample(): LockSample {
  const node = scrollerNode();
  const state = node === null ? null : listState(node);
  const lock: unknown = state?.mvcpAnchorLock;
  const framePending = readListView()?.framePending ?? false;
  if (
    !isRecord(lock) ||
    typeof lock.id !== "string" ||
    typeof lock.expiresAt !== "number"
  ) {
    return { id: null, ttl: null, framePending };
  }
  return { id: lock.id, ttl: lock.expiresAt - Date.now(), framePending };
}

/** Ends the lock's lifetime now, as if it had not been refreshed for 300 ms. */
function expireLock(node: HTMLElement): void {
  const lock: unknown = listState(node)?.mvcpAnchorLock;
  if (!isRecord(lock)) throw new Error("no anchor lock to expire");
  Reflect.set(lock, "expiresAt", 0);
}

/** Scrolls in a frame callback registered after the list's own deferred
 *  frame, so the list's write for the size change and the reader's scroll
 *  reach the list as one scroll report. */
function scrollAfterDeferredFrame(node: HTMLElement, delta: number): void {
  requestAnimationFrame(() => {
    window.__lockAtReader = readListView();
    node.scrollTop -= delta;
    const late = window.__lateResize;
    window.__lateResize = null;
    if (late !== undefined && late !== null) {
      window.__resizeRow?.(late.index, late.height);
    }
    window.__released = true;
  });
}

/** Scrolls twice and sends a scroll event after each: the reports the browser
 *  would send one per frame, as two ahead of the deferred frame. */
function scrollInTwoReports(node: HTMLElement, delta: number): void {
  node.scrollTop -= delta / 2;
  node.dispatchEvent(new Event("scroll"));
  node.scrollTop -= delta / 2;
  node.dispatchEvent(new Event("scroll"));
  window.__released = true;
}

/** A report of where the view stands, as the list's own write left it, and
 *  then the reader's scroll and its report: two reports ahead of the deferred
 *  frame, the first of them no move of the reader's. */
function scrollAfterOwnReport(node: HTMLElement, delta: number): void {
  node.dispatchEvent(new Event("scroll"));
  node.scrollTop -= delta;
  node.dispatchEvent(new Event("scroll"));
  window.__released = true;
}

/** Queues a browser scroll report whose final offset is unchanged, and
 *  delivers the reader's movement after the list has taken that report. */
function queueZeroReport(node: HTMLElement, armed: ArmPlan): void {
  node.addEventListener(
    "scroll",
    (event) => {
      window.__zeroReportTrusted = event.isTrusted;
      node.scrollTop -= armed.readerDelta;
      node.dispatchEvent(new Event("scroll"));
      window.__released = true;
    },
    { once: true },
  );
  node.scrollTop += 1;
  node.scrollTop -= 1;
}

/** The list's own layout pass between the measure and the reader's report:
 *  what its render-range settle timer runs, a recalculation with no
 *  arguments, which anchors nothing. */
function runPlainLayoutPass(node: HTMLElement): void {
  const state = listState(node);
  const run = state?.triggerCalculateItemsInView;
  if (state === null || typeof run !== "function") {
    throw new Error("missing layout recalculation");
  }
  Reflect.apply(run, state, []);
}

function releaseAfterLayout(node: HTMLElement, release: Release): Release {
  if (release !== "layout-pass-first" && release !== "layout-pass-cancel")
    return release;
  runPlainLayoutPass(node);
  return release === "layout-pass-cancel" ? "cancel-pending-scroll" : "none";
}

/** The releases that scroll the reader themselves, later than the measure's
 *  microtask. Whether `armed` is one of them. */
function runLateRelease(node: HTMLElement, armed: ArmPlan): boolean {
  switch (armed.release) {
    case "after-deferred-frame":
      scrollAfterDeferredFrame(node, armed.readerDelta);
      return true;
    case "two-reports":
      scrollInTwoReports(node, armed.readerDelta);
      return true;
    case "own-write-first":
      scrollAfterOwnReport(node, armed.readerDelta);
      return true;
    case "queued-zero-report":
      queueZeroReport(node, armed);
      return true;
    case "layout-pass-queued-report":
      runPlainLayoutPass(node);
      queueZeroReport(node, armed);
      return true;
    default:
      return false;
  }
}

/** What every release but the late-scrolling ones ends with: the reader's
 *  scroll, and the release marked done unless a commit still owes it. */
function finishArmed(node: HTMLElement, armed: ArmPlan): void {
  if (armed.readerDelta !== 0) node.scrollTop -= armed.readerDelta;
  if (armed.release !== "content-commit") window.__released = true;
}

let root: Root | null = null;

export function Harness() {
  const [{ rows, structural }, setRows] = useState<Rows>({
    rows: INITIAL_ROWS,
    structural: false,
  });
  const armLockedWiden = useRef(false);
  const layoutBeforeLockedWiden = useRef(false);
  const discardWidthLock = useRef(false);
  const listRef = useRef<LegendListRef>(null);
  const nextId = useRef(INITIAL_ROWS.length);
  const plan = useRef<ArmPlan | null>(null);
  const afterMeasure = useRef<((armed: ArmPlan) => void) | null>(null);

  useEffect(() => {
    const contentCommit = (): void => {
      flushSync(() => {
        setRows((current) => ({
          rows: current.rows.map((row, index) =>
            index === current.rows.length - 1
              ? { ...row, label: `${row.label}!` }
              : row,
          ),
          structural: false,
        }));
      });
    };
    const replaceRows = (
      next: (current: readonly Row[]) => readonly Row[],
    ): void => {
      flushSync(() => {
        setRows((current) => ({ rows: next(current.rows), structural: true }));
      });
    };
    const appendRow = (): void => {
      replaceRows((current) => {
        const id = `row-${String(nextId.current)}`;
        nextId.current += 1;
        return [...current, { id, kind: "row", height: 100, label: id }];
      });
    };
    const scroller = scrollerNode();
    window.__scrollLocks = [];
    // Capture phase: the list's own listener has not yet taken the report.
    scroller?.addEventListener(
      "scroll",
      () => {
        window.__scrollLocks?.push(readLockSample());
      },
      { capture: true },
    );
    window.__sizeLog = [];
    window.__afterReports = [];
    // Registered after the list's own listener: the report has been taken.
    scroller?.addEventListener("scroll", () => {
      const view = readListView();
      if (view !== null) window.__afterReports?.push(view);
    });
    afterMeasure.current = (armed) => {
      const node = scrollerNode();
      if (node === null) throw new Error("no scroller");
      const view = readListView();
      window.__armed = view;
      if (runLateRelease(node, armed)) return;
      switch (releaseAfterLayout(node, armed.release)) {
        case "structural-first":
          appendRow();
          break;
        case "content-commit":
          // Registered after the list's own scroll listener, so the commit
          // follows the list's re-layout for the reader's scroll.
          node.addEventListener(
            "scroll",
            () => {
              queueMicrotask(() => {
                contentCommit();
                window.__released = true;
              });
            },
            { once: true },
          );
          break;
        case "expire-lock":
          expireLock(node);
          break;
        case "cancel-pending-scroll":
          listRef.current?.cancelPendingScroll();
          break;
        case "replace-all":
          replaceRows(() =>
            INITIAL_ROWS.map((row) => ({ ...row, id: `fresh-${row.id}` })),
          );
          break;
        case "remove-anchor-row": {
          const anchorId = view?.lock?.id;
          if (anchorId === undefined) throw new Error("no anchor lock");
          replaceRows((current) =>
            current.filter((row) => row.id !== anchorId),
          );
          break;
        }
        case "unmount":
          root?.unmount();
          root = null;
          break;
      }
      finishArmed(node, armed);
    };
    window.__structural = appendRow;
    const setKinds = (kind: RowKind, changes: readonly RowChange[]): void => {
      flushSync(() => {
        setRows((current) => ({
          rows: current.rows.map((row) => {
            const change = changes.find(
              (entry) => `row-${String(entry.index)}` === row.id,
            );
            return change === undefined
              ? row
              : { ...row, kind, height: change.height };
          }),
          // The list's configuration stays as the commit before this left
          // it: a lock the data channel took is not this commit's to drop.
          structural: current.structural,
        }));
      });
    };
    window.__makePlaceholders = (changes) => {
      setKinds("placeholder", changes);
    };
    window.__loadRows = (changes) => {
      setKinds("row", changes);
    };
    window.__hydrate = (hydration) => {
      const loadingId = `row-${String(hydration.index)}`;
      replaceRows((current) =>
        current.flatMap((row) =>
          row.id !== loadingId
            ? [row]
            : [
                { ...row, kind: "row", height: hydration.height },
                ...hydration.parts.map((height, part): Row => ({
                  id: `${loadingId}#cut${String(part + 1)}`,
                  kind: "row",
                  height,
                  label: `${loadingId} part ${String(part + 1)}`,
                })),
              ],
        ),
      );
    };
    window.__structuralPrepend = () => {
      replaceRows((current) => {
        const id = `row-${String(nextId.current)}`;
        nextId.current += 1;
        return [{ id, kind: "row", height: 100, label: id }, ...current];
      });
    };
    window.__scrollToIndex = (target) => {
      const list = listRef.current;
      if (list === null) throw new Error("missing list");
      const position = typeof target === "number" ? { index: target } : target;
      return list.scrollToIndex({ ...position, animated: false });
    };
    window.__commandInFlight = () => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      return (
        state !== null &&
        state.scrollingTo !== undefined &&
        state.scrollingTo !== null
      );
    };
    window.__contentCommit = contentCommit;
    window.__lastListLabel = () => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      const props = state?.props;
      if (!isRecord(props) || !Array.isArray(props.data)) return null;
      const last: unknown = props.data.at(-1);
      return isRecord(last) && typeof last.label === "string"
        ? last.label
        : null;
    };
    window.__armLockedWiden = (layoutFirst, discardLock) => {
      discardWidthLock.current = discardLock;
      layoutBeforeLockedWiden.current = layoutFirst;
      armLockedWiden.current = true;
      delete window.__lockedWidenObserved;
    };
    window.__watchRowReports = (key) => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      const sizes = state?.sizesKnown;
      if (node === null || !(sizes instanceof Map))
        throw new Error("missing list sizes while watching reports");
      window.__rowReports = [];
      const store = sizes.set.bind(sizes);
      // The list stores every measurement it takes here, before comparing it
      // with the size it knew, so an unchanged height still leaves a record.
      sizes.set = (itemKey: unknown, size: unknown) => {
        if (itemKey === key && typeof size === "number") {
          const row = document.querySelector<HTMLElement>(
            `[data-row="${key}"]`,
          );
          window.__rowReports?.push({
            size,
            containerWidth: row?.parentElement?.offsetWidth ?? 0,
            listWidth: node.offsetWidth,
          });
        }
        return store(itemKey, size);
      };
    };
    window.__setContainerWidth = (index, width) => {
      const container = document.querySelector<HTMLElement>(
        `[data-row="row-${String(index)}"]`,
      )?.parentElement;
      if (container === null || container === undefined)
        throw new Error(`row ${String(index)} has no container`);
      container.style.width = width === null ? "" : `${String(width)}px`;
    };
    window.__edgePair = () => {
      const node = scrollerNode();
      const anchor = node === null ? undefined : listState(node)?.edgeAnchor;
      if (!isRecord(anchor) || typeof anchor.key !== "string") return null;
      return {
        key: anchor.key,
        extent:
          typeof anchor.measuredExtent === "number"
            ? anchor.measuredExtent
            : null,
        cross:
          typeof anchor.measuredCross === "number"
            ? anchor.measuredCross
            : null,
        unverified: anchor.measuredCrossUnverified === true,
      };
    };
    window.__releaseLockedWiden = () => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      if (state === null)
        throw new Error("missing list while releasing width lock");
      state.mvcpAnchorLock = undefined;
    };
    window.__edgeNode = () => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      const anchor = state?.edgeAnchor;
      return isRecord(anchor) && anchor.node instanceof Element
        ? anchor.node
        : null;
    };
    window.__resizeRow = (index, height) => {
      const row = document.querySelector<HTMLElement>(
        `[data-row="row-${String(index)}"]`,
      );
      if (row === null) throw new Error(`row ${String(index)} is not mounted`);
      row.style.height = `${String(height)}px`;
    };
    window.__cancelRangeProjection = () => {
      const node = scrollerNode();
      const work = node && listState(node)?.scheduledWork;
      if (!isRecord(work) || typeof work.cancel !== "function")
        throw new Error("missing list scheduler");
      Reflect.apply(work.cancel, work, ["renderRangeProjection"]);
    };
    window.__expireListLock = () => {
      const node = scrollerNode();
      if (node === null) throw new Error("no scroller");
      expireLock(node);
    };
    window.__plainListLayout = () => {
      const node = scrollerNode();
      if (node === null) throw new Error("no scroller");
      runPlainLayoutPass(node);
    };
    window.__cancelListCommand = () => listRef.current?.cancelPendingScroll();
    window.__measureRowNow = (index, height) => {
      const key = `row-${String(index)}`;
      const row = document.querySelector<HTMLElement>(`[data-row="${key}"]`);
      const list = listRef.current;
      if (row === null || list === null) throw new Error("missing list row");
      row.style.height = `${String(height)}px`;
      list.setItemSize(key, {
        height,
        width: row.getBoundingClientRect().width,
      });
    };
    window.__endMeasuredFrameInHeader = async () => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      const measure = window.__measureRowNow;
      if (node === null || state === null || measure === undefined) {
        throw new Error("missing measurement fixture");
      }
      appendRow();
      node.dispatchEvent(new Event("scroll"));
      measure(0, 580);
      const waiting = readListView();
      runPlainLayoutPass(node);
      node.scrollTop = 0;
      node.dispatchEvent(new Event("scroll"));
      const afterReport = readListView();
      const visible = state.idsInView;
      const hasRange = isRecord(state.scrollForNextCalculateItemsInView);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      return {
        waiting,
        afterReport,
        afterFrame: readListView(),
        cached:
          hasRange &&
          !state.dataChangeNeedsScrollUpdate &&
          visible === state.idsInView,
      };
    };
    window.__handoffAfterInnerShift = () => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      const measure = window.__measureRowNow;
      const move = window.__applyOrdinarySizeDelta;
      const gap = document.querySelector<HTMLElement>(
        '[data-row="row-0"] [data-block="gap"]',
      );
      if (
        node === null ||
        state === null ||
        measure === undefined ||
        move === undefined ||
        gap === null ||
        !Array.isArray(state.positions)
      ) {
        throw new Error("missing second handoff fixture");
      }
      const position: unknown = state.positions[1];
      if (typeof position !== "number")
        throw new Error("missing successor row");
      // Data preparation would clear a stale size record before the fresh
      // handoff could see it. Take a lock and defer a different row's measure,
      // then use the list's own write to return without releasing that lock.
      state.mvcpAnchorLock = {
        id: "row-1",
        position,
        expiresAt: Date.now() + 300,
        quietPasses: 0,
      };
      measure(1, 140);
      move(350 - node.scrollTop);
      node.dispatchEvent(new Event("scroll"));
      const waiting = readListView();
      const anchor = state.edgeAnchor;
      if (!isRecord(anchor) || anchor.key !== "row-0") {
        throw new Error("missing reading edge for the second handoff");
      }
      gap.style.height = "100px";
      const target = node.scrollTop + 20;
      node.scrollTop = target;
      node.dispatchEvent(new Event("scroll"));
      return {
        waiting,
        afterReport: readListView(),
        adjustment: node.scrollTop - target,
      };
    };
    window.__applyOrdinarySizeDelta = (delta) => {
      const node = scrollerNode();
      const state = node === null ? null : listState(node);
      const handler = state?.scrollAdjustHandler;
      if (
        !state ||
        typeof state.scroll !== "number" ||
        !isRecord(handler) ||
        typeof handler.requestAdjust !== "function"
      )
        throw new Error("missing list adjust handler");
      // requestAdjust has advanced the model when it signals the writer.
      state.scroll += delta;
      Reflect.apply(handler.requestAdjust, handler, [delta, true]);
    };
    window.__firstVisibleIndex = () => {
      const node = scrollerNode();
      const index = node === null ? undefined : listState(node)?.startNoBuffer;
      return typeof index === "number" ? index : null;
    };
    window.__scrollVisibleIndexIntoView = () => {
      const index = window.__firstVisibleIndex?.();
      if (typeof index !== "number") throw new Error("no visible list row");
      void listRef.current?.scrollIndexIntoView({ index, animated: false });
    };
    window.__setVisibleAnchorOffset = (offset) => {
      listRef.current?.setVisibleContentAnchorOffset(offset);
    };
    window.__scrollToOffset = (offset) => {
      void listRef.current?.scrollToOffset({ offset, animated: false });
    };
    window.__listAdjustLanding = () => {
      const node = scrollerNode();
      const landing = node === null ? undefined : listState(node)?.listMoveTo;
      return typeof landing === "number" ? landing : null;
    };
    window.__arm = (armed) => {
      window.__armed = null;
      window.__released = false;
      plan.current = armed;
    };
    window.__readerScroll = (delta) =>
      new Promise((resolve) => {
        const node = scrollerNode();
        if (node === null) throw new Error("no scroller");
        node.addEventListener("scroll", () => resolve(), { once: true });
        node.scrollTop -= delta;
      });
    window.__listView = readListView;
    return () => {
      afterMeasure.current = null;
    };
  }, []);

  return (
    <LegendList<Row>
      ref={listRef}
      onScroll={(event) => {
        window.__publicOffsets?.push(event.nativeEvent.contentOffset.y);
      }}
      data={rows}
      keyExtractor={(row) => row.id}
      renderItem={({ item }) => (
        <div
          data-row={item.id}
          data-kind={item.kind}
          style={{
            height:
              WRAP_HYDRATION && item.id === "row-30" ? "auto" : item.height,
            boxSizing: "border-box",
            // A row of no height has no padding and no border either, or it
            // would still measure 17px.
            borderBottom: item.height === 0 ? "none" : "1px solid #ccc",
            padding: item.height === 0 ? 0 : 8,
            overflow: item.height === 0 ? "hidden" : "visible",
          }}
        >
          {WRAP_HYDRATION && item.id === "row-30" ? (
            <div key={item.kind} data-wrap-kind={item.kind}>
              {WRAP_TEXT}
            </div>
          ) : null}
          {SHRINK_HYDRATION && item.id === "row-30" ? (
            <div
              key={item.kind}
              data-shrink-kind={item.kind}
              style={{ height: "100%" }}
            >
              {item.kind === "placeholder" ? "Loading" : item.label}
            </div>
          ) : null}
          {!((WRAP_HYDRATION || SHRINK_HYDRATION) && item.id === "row-30") &&
            (item.kind === "placeholder" ? (
              <span data-placeholder="" />
            ) : (
              item.label
            ))}
        </div>
      )}
      getItemType={(item) => item.kind}
      estimatedItemSize={100}
      drawDistance={DRAW_DISTANCE}
      ListHeaderComponent={
        HEADER > 0 ? <div style={{ height: HEADER }} /> : null
      }
      maintainVisibleContentPosition={
        structural ? MVCP_WITH_DATA : MVCP_SIZE_ONLY
      }
      onItemSizeChanged={(info) => {
        window.__sizeLog?.push({ key: info.itemKey, size: info.size });
        observeUnlockedWidth(discardWidthLock.current, info);
        if (
          armLockedWiden.current &&
          info.itemKey === "row-30" &&
          info.previous === 380 &&
          info.size === 240
        ) {
          // Model the neighboring hydration lock at the measurement boundary,
          // before the installed list runs its compensation pass.
          const node = scrollerNode();
          const state = node === null ? null : listState(node);
          const anchor = state?.edgeAnchor;
          if (
            state === null ||
            !Array.isArray(state.positions) ||
            !isRecord(anchor) ||
            anchor.key !== "row-30" ||
            !(anchor.node instanceof Element)
          ) {
            throw new Error("missing reading row at the width measurement");
          }
          const position: unknown = state.positions[31];
          if (typeof position !== "number")
            throw new Error("missing successor");
          const expiresAt = Date.now() + 1000;
          state.mvcpAnchorLock = {
            get id() {
              if (new Error().stack?.includes("resolveAnchorLock")) {
                window.__lockedWidenObserved = {
                  id: "row-31",
                  live: Date.now() <= expiresAt,
                };
              }
              return "row-31";
            },
            position,
            expiresAt,
            quietPasses: 0,
          };
          // A cold replacement can retire the old child element while the
          // measured row itself still spans the viewport edge.
          state.edgeAnchor = { ...anchor, node: anchor.node.cloneNode(true) };
          armLockedWiden.current = false;
          calculateWithoutAnchorCompensation(
            state,
            layoutBeforeLockedWiden.current,
            discardWidthLock.current,
          );
        }
        const armed = plan.current;
        if (
          armed === null ||
          info.itemKey !== `row-${String(armed.rowIndex)}`
        ) {
          return;
        }
        plan.current = null;
        queueMicrotask(() => afterMeasure.current?.(armed));
      }}
      style={{ height: SCROLLER_HEIGHT }}
      data-testid="list"
    />
  );
}

const container = document.getElementById("root");
if (container !== null) {
  root = createRoot(container);
  root.render(<Harness />);
}
