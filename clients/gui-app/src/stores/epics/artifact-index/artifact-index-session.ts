/**
 * One open task's index lane on the main thread: the lane adapter, the sparse
 * store it fills, and the coverage the app's readers ask for.
 *
 * Readers never talk to the lane. They hold what they show:
 *
 * - **Levels** ({@link ArtifactIndexSession.holdLevel}): a level key and the
 *   window of offsets the reader draws. The session turns every holder's
 *   window, and the rows it will move through while a read is answered
 *   (`lib/windowing/read-ahead.ts`), into a few pages on one grid, so a range
 *   read for one window can be declared again, whole, for the next, and keeps
 *   the lane's budgets: at most {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL} pages
 *   a level, and when the
 *   levels held exceed the lane's aggregate budgets, the ones shown least
 *   recently stop being covered and keep their rows as a stale cache. Rows
 *   neither covered, drawn nor anchored ({@link IndexLevelHold.setAnchors})
 *   are a cache of at most {@link CACHED_INDEX_ROWS} rows (`boundIndexCache`),
 *   fewer once the memory plane the task is charged to is over its limit
 *   ({@link ArtifactIndexSession.shedCache}). A page that is mostly anchors,
 *   which evicting would not make smaller, is kept whole and is not cache.
 * - **Pins** ({@link ArtifactIndexSession.acquirePin}): an id at a grade, while
 *   a component is mounted. Reference-counted; the wire holds each id once at
 *   the grade that covers every holder. Past the pin budget, holders wait:
 *   content-grade pins are admitted ahead of row-grade ones, then first come
 *   first served, and a pin on the wire is never dropped to make room.
 *
 * Coverage changes are gathered and sent once per scheduled flush, so a
 * render that mounts many rows sends one frame, not one per row.
 *
 * The lane says when a level moved (`levelsChanged`); the session reads the
 * held pages again under the new revision, coalesced to the latest one. What
 * a subscription answered is current only while it lasts: when it ends, rows
 * stay to draw and to declare again, and nothing is current until the next
 * one answers. A new authority epoch voids everything.
 */
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexLevelKey,
  type EpicIndexLocatedAnswer,
  type EpicIndexPinGrade,
  type EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  createEpicIndexLaneAdapter,
  type EpicIndexLaneAdapter,
  type EpicIndexLaneEvent,
  type EpicIndexLevelCoverage,
  type EpicIndexPinCoverage,
  type EpicIndexRange,
  type EpicIndexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import { TASK_STATE_SELECTION_SUPPORTED } from "@traycer-clients/shared/host-transport/served-stream-majors";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  applyIndexLevelChanged,
  applyIndexPinAnswer,
  applyIndexRange,
  applyIndexRangeUnchanged,
  boundIndexCache,
  canonicalIndexLevelKey,
  clearIndexPinAnswer,
  ensureIndexLevel,
  heldRangeRevision,
  indexLevelCachedRows,
  indexLevelOf,
  currentIndexPinAnswer,
  indexPinOf,
  releaseIndexLevel,
  removeIndexPin,
  setIndexLevelCoverage,
  setIndexPinGrade,
  beginIndexPin,
  unconfirmIndex,
  unconfirmIndexLevel,
  voidIndexForEpoch,
  type ArtifactIndexState,
  type DrawnPinAnswer,
  type IndexCacheProtection,
  type IndexCacheTarget,
  type IndexLevelCoverage,
  type IndexLevelProtection,
  type IndexRangeRead,
  type IndexSpan,
} from "./artifact-index-store";
import {
  createIndexMemorySizer,
  type ArtifactIndexMemory,
  type IndexMemoryMeasure,
} from "./artifact-index-memory";
import {
  readAheadPageRows,
  readerMovement,
  withReplyTime,
  type ReaderPosition,
  type ReplyTime,
} from "@/lib/windowing/read-ahead";
import { artifactPinView, type ArtifactPinView } from "./use-artifact-pin";

/**
 * The page a level is read in before this connection has answered a read,
 * carried over from the fixed pages the session read with before read-ahead
 * was measured; not itself measured. It is also the grid: a page is always a
 * whole number of these rows from offset 0, so a grown page still starts on a
 * starting page's boundary.
 */
const STARTING_PAGE_ROWS = 100;
/**
 * Rows read beyond both edges of a window before this connection has answered
 * a read, carried over the same way. From the first reply on, the lead is
 * measured (`readerMovement`).
 */
const STARTING_LEAD_ROWS = 40;
/**
 * Rows the store keeps beyond what the lane covers and readers draw: room for
 * one full coverage at the starting page, the most the lane can cover at once
 * before read-ahead grows the page, for what leaves the screen to be drawn
 * again without a read while it fits.
 */
const CACHED_INDEX_ROWS = EPIC_INDEX_MAX_RANGES * STARTING_PAGE_ROWS;
/** Released pins whose last answer is kept to draw a re-pinned id at once. */
const RECENT_PIN_ANSWERS = 512;
/**
 * Times a level the lane refused for a budget is covered again at once. The
 * plan keeps the budgets, so a refusal is the two sides counting differently
 * for a moment; past this the level waits for the next change to cover it.
 */
const LEVEL_REFUSAL_RETRIES = 1;

const COVERED: IndexLevelCoverage = { state: "covered" };
const ACQUIRING: IndexLevelCoverage = { state: "uncovered", acquiring: true };
const UNCOVERED: IndexLevelCoverage = { state: "uncovered" };

/** Offsets a reader draws in a level, end exclusive. */
export interface IndexLevelWindow {
  readonly start: number;
  readonly end: number;
}

/** A reader's hold on one level. */
export interface IndexLevelHold {
  readonly canonicalKey: string;
  /**
   * The offsets this reader draws, or `null` when it draws none of the
   * level's rows and needs only its total (an expanded level scrolled out of
   * view).
   */
  setWindow(window: IndexLevelWindow | null): void;
  /**
   * The offsets of the rows this reader places other levels under (an
   * expanded row whose level it splices in there). The store keeps those rows
   * while the level is held, though the lane need not cover them: losing one
   * would take its level out of the reader's layout. It keeps the rows alone,
   * not the pages around them, so a reader's expansions cost a row each,
   * unless a page is mostly anchors: evicting it would not make it smaller,
   * so it is kept whole.
   */
  setAnchors(offsets: readonly number[]): void;
  release(): void;
}

/** How {@link ArtifactIndexSession.awaitPinAnswer} ended. */
export type ArtifactPinOutcome =
  | Exclude<ArtifactPinView, { readonly state: "pending" }>
  | { readonly state: "cancelled" };

export type IndexLocateOutcome =
  | { readonly kind: "answer"; readonly answer: EpicIndexLocatedAnswer }
  | { readonly kind: "cancelled" };

export interface ArtifactIndexSessionOptions {
  readonly epicId: string;
  readonly streamClientFactory: EpicIndexStreamClientFactory;
  /**
   * Runs coverage work after the current task, never during it. Production
   * passes `queueMicrotask`.
   */
  readonly schedule: (task: () => void) => void;
  /** A monotonic clock for cache recency. */
  readonly now: () => number;
}

export interface ArtifactIndexSession {
  /** A held task can draw cached rows, but their index proof is withdrawn. */
  setTaskSelectionHeld(held: boolean): void;
  readonly epicId: string;
  readonly store: StoreApi<ArtifactIndexState>;
  holdLevel(key: EpicIndexLevelKey): IndexLevelHold;
  /** Pin `artifactId` at `grade` until the returned release runs. */
  acquirePin(artifactId: string, grade: EpicIndexPinGrade): () => void;
  /**
   * Observe denial of this pin's coverage, including while standing is held.
   * Observation takes no pin hold and ends at denial, close or an epoch change.
   */
  observePinCoverageLoss(
    artifactId: string,
    onUncovered: () => void,
  ): () => void;
  /**
   * Whether the answer `artifactId`'s pin holds arrived while the index was
   * confirmed, and the index has stayed confirmed since. A `standing` that
   * drops confirmation leaves answers in place, and the one that restores it
   * is not ordered before the answers of pins that moved meanwhile. A held
   * answer needs a fresh response after the index confirms again.
   */
  pinAnswerConfirmed(artifactId: string): boolean;
  /**
   * Asks the lane, on the next flush, to answer `artifactId`'s pin again at
   * the grade it holds on the wire then, as re-pinning a pinned id does.
   * Nothing for an id not on the wire.
   */
  reanswerPin(artifactId: string): void;
  /**
   * The first answer a holder at `grade` may act on, pinning `artifactId`
   * until it arrives: for an action on an artifact nothing on screen holds (a
   * click on a search hit, a chip, a reference). Ends only on that answer,
   * on `signal` aborting or on the session closing (`cancelled`); a pin that
   * is only unanswered keeps it waiting.
   */
  awaitPinAnswer(
    artifactId: string,
    grade: EpicIndexPinGrade,
    signal: AbortSignal | null,
  ): Promise<ArtifactPinOutcome>;
  /**
   * Where an artifact is under a sort. A newer `locate` with the same
   * `purpose` cancels the older one. A held session waits to send it.
   */
  locate(
    purpose: string,
    artifactId: string,
    sort: EpicIndexSort,
  ): Promise<IndexLocateOutcome>;
  /** Drops a locate the reader no longer wants, even if it has not been sent. */
  cancelLocate(purpose: string): void;
  /** Send the coverage gathered since the last flush now. */
  flush(): void;
  /**
   * What the store holds in memory, with the released answers kept to draw a
   * re-pinned id at once.
   */
  memory(): ArtifactIndexMemory;
  /**
   * Calls `listener` whenever {@link memory} may answer otherwise: the store
   * moved, or what the cache bound protects did.
   */
  subscribeMemory(listener: () => void): () => void;
  /**
   * Give back about `bytes` of cache for memory pressure, and say how much
   * went: the ranges no covered range and no reader's window overlaps, then
   * released answers. Covered and drawn rows and pins stay, and the lane is
   * asked for nothing.
   */
  shedCache(bytes: number): number;
  dispose(): void;
}

/** One holder's window, where it has been, for its lead, and its anchors. */
interface HolderWindow {
  readonly window: IndexLevelWindow | null;
  /** Kept over one reply time (`readerMovement`); none while it draws nothing. */
  readonly positions: readonly ReaderPosition[];
  /** {@link IndexLevelHold.setAnchors}. */
  readonly anchors: readonly number[];
}

const NO_HOLDER_WINDOW: HolderWindow = {
  window: null,
  positions: [],
  anchors: [],
};

/** A window and the rows to read beyond each of its edges. */
interface LeadWindow {
  readonly window: IndexLevelWindow;
  readonly before: number;
  readonly after: number;
}

/** A page asked for and not answered yet, to time its reply. */
interface AwaitedPage {
  /** When the watch its answer will answer went out; `null` until it does. */
  sentAt: number | null;
  /** The level was covered already: the read extends what it holds. */
  readonly extension: boolean;
}

/** An awaited page's key: a reply times only the exact range it was asked as. */
function pageKey(range: EpicIndexRange): string {
  return `${String(range.start)}:${String(range.count)}`;
}

interface LevelHolds {
  readonly key: EpicIndexLevelKey;
  /**
   * Each holder's window. Empty once the last holder released, until the
   * next flush drops the entry: a holder that takes the level again before
   * then takes its coverage over.
   */
  readonly windows: Map<symbol, HolderWindow>;
  /** The handle the lane covers this level under while it is covered. */
  levelId: string | null;
  /** The pages the lane covers now, as last sent. */
  sentRanges: readonly EpicIndexRange[];
  /** A re-read is due: the level moved, or the lane must cover it again. */
  dirty: boolean;
  /** Order of the last drawn window, or the first hold for totals alone. */
  shownOrder: number;
  /** Budget refusals since the lane last answered it. */
  refusals: number;
}

/** A held level and the pages one flush plans for it. */
interface LevelPlan {
  readonly canonicalKey: string;
  readonly level: LevelHolds;
  readonly pages: readonly EpicIndexRange[];
}

interface PinHolders {
  row: number;
  content: number;
  /** Order of first acquisition, for admission within a grade. */
  readonly order: number;
}

type PinReanswer = "confirmation" | "requested";

function sameRanges(
  a: readonly EpicIndexRange[],
  b: readonly EpicIndexRange[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (range, index) =>
        range.start === b[index].start && range.count === b[index].count,
    )
  );
}

/**
 * The pages covering the holders' windows and their leads, `pageRows` long
 * from offset 0. Pages on one grid make a range's identity stable across
 * scrolls, which is what lets the lane answer a range declared again
 * `rangeUnchanged`. At most {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL}, nearest
 * the windows first.
 */
function planIndexLevelPages(
  windows: readonly LeadWindow[],
  total: number | null,
  pageRows: number,
): readonly EpicIndexRange[] {
  const lastPage =
    total === null
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.ceil(total / pageRows) - 1);
  const pages = new Map<number, number>();
  for (const { window, before, after } of windows) {
    if (window.end <= window.start) continue;
    const first = Math.floor(Math.max(0, window.start - before) / pageRows);
    const last = Math.min(
      lastPage,
      Math.floor((window.end - 1 + after) / pageRows),
    );
    const center = (window.start + window.end) / 2;
    // Only pages within the per-level budget of the candidate nearest the
    // centre can be among the nearest kept, so a long lead adds no more
    // candidates. The centre can lie past a level that shrank.
    const nearest = Math.min(
      Math.max(Math.floor(center / pageRows), first),
      last,
    );
    const from = Math.max(first, nearest - EPIC_INDEX_MAX_RANGES_PER_LEVEL);
    const to = Math.min(last, nearest + EPIC_INDEX_MAX_RANGES_PER_LEVEL);
    for (let page = from; page <= to; page += 1) {
      const distance = Math.abs(page * pageRows + pageRows / 2 - center);
      pages.set(page, Math.min(pages.get(page) ?? distance, distance));
    }
  }
  if (pages.size === 0) pages.set(Math.min(0, lastPage), 0);
  return [...pages]
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, EPIC_INDEX_MAX_RANGES_PER_LEVEL)
    .map(([page]) => page)
    .sort((a, b) => a - b)
    .map((page) => ({ start: page * pageRows, count: pageRows }));
}

export function createArtifactIndexSession(
  options: ArtifactIndexSessionOptions,
): ArtifactIndexSession {
  const { epicId, schedule, now } = options;
  const store = createStore<ArtifactIndexState>(
    () => INITIAL_ARTIFACT_INDEX_STATE,
  );
  const holds = new Map<string, LevelHolds>();
  const levelKeyById = new Map<string, string>();
  let nextLevelId = 0;
  const pinHolders = new Map<string, PinHolders>();
  let pinOrder = 0;
  /** The grade each id is held at on the wire. */
  const wirePins = new Map<string, EpicIndexPinGrade>();
  /** Ids on the wire to be pinned again at their grade on the next flush. */
  const reanswers = new Map<string, PinReanswer>();
  const recentAnswers = new Map<string, DrawnPinAnswer>();
  const sizer = createIndexMemorySizer();
  const rowBound: IndexCacheTarget = {
    maxCachedRows: CACHED_INDEX_ROWS,
    shedBytes: 0,
    evictedBytes: (range, anchors) => sizer.evictedBytes(range, anchors),
  };
  const memoryListeners = new Set<() => void>();
  const locates = new Map<
    string,
    {
      readonly requestId: string;
      readonly resolve: (outcome: IndexLocateOutcome) => void;
    }
  >();
  const purposeByRequest = new Map<string, string>();
  /** Ends outstanding pin waits on disposal. */
  const pinWaits = new Set<() => void>();
  const pinCoverageObservers = new Map<string, Set<() => void>>();
  let nextRequestId = 0;
  let nextShownOrder = 0;
  let flushScheduled = false;
  let disposed = false;
  let taskSelectionHeld = false;
  let laneConfirmed = false;
  let confirmedInSubscription = false;
  /** This connection's reply time, for read-ahead; `null` before any reply. */
  let replyTime: ReplyTime | null = null;
  /**
   * The page every level is read in on this connection: the starting page
   * until a lead needs a longer one. It grows and never shrinks within a
   * connection, since a page of another length is another range, read again
   * whole.
   */
  let pageRows = STARTING_PAGE_ROWS;
  /** Pages asked for and not answered yet, by level, by {@link pageKey}. */
  const awaitedPages = new Map<string, Map<string, AwaitedPage>>();
  /** {@link cacheProtection}'s map, `null` once a hold, window or coverage changed. */
  let protection: IndexCacheProtection | null = null;
  /** Rows the store holds outside the protection, `null` until counted again. */
  let cachedRows: number | null = null;
  function update(
    transition: (state: ArtifactIndexState) => ArtifactIndexState,
  ): void {
    const current = store.getState();
    let next = transition(current);
    if (next === current) return;
    // A hold, window or coverage moved since the cache was last counted: trim
    // before publishing, so no subscriber sees the cache over its bound.
    if (cachedRows === null) next = boundCache(next);
    store.setState(next, true);
  }

  const adapter: EpicIndexLaneAdapter = createEpicIndexLaneAdapter({
    epicId,
    streamClientFactory: options.streamClientFactory,
    heldRevision: (key, range) => {
      const level = indexLevelOf(store.getState(), canonicalIndexLevelKey(key));
      return level === null ? null : heldRangeRevision(level, range);
    },
  });

  function scheduleFlush(): void {
    if (flushScheduled || disposed) return;
    flushScheduled = true;
    schedule(() => {
      flushScheduled = false;
      flush();
    });
  }

  // ─── Levels ─────────────────────────────────────────────────────────────

  /**
   * The levels to cover, most recently shown first, within the aggregate
   * budgets. A level left out keeps its rows as a stale cache.
   */
  function admittedLevels(plans: readonly LevelPlan[]): ReadonlySet<string> {
    const ordered = plans
      .filter(({ level }) => level.windows.size > 0)
      .sort((a, b) => b.level.shownOrder - a.level.shownOrder);
    const admitted = new Set<string>();
    let ranges = 0;
    for (const { canonicalKey, pages } of ordered) {
      if (admitted.size >= EPIC_INDEX_MAX_LEVELS) break;
      if (ranges + pages.length > EPIC_INDEX_MAX_RANGES) continue;
      ranges += pages.length;
      admitted.add(canonicalKey);
    }
    return admitted;
  }

  /**
   * Each drawn window with the rows to read beyond its edges: the starting
   * lead on both sides until this connection has answered a read, then the
   * rows the holder moved through during the last reply time, on the side it
   * moves toward.
   */
  function leadWindows(level: LevelHolds, at: number): readonly LeadWindow[] {
    const leads: LeadWindow[] = [];
    for (const { window, positions } of level.windows.values()) {
      if (window === null) continue;
      if (replyTime === null) {
        leads.push({
          window,
          before: STARTING_LEAD_ROWS,
          after: STARTING_LEAD_ROWS,
        });
        continue;
      }
      const lead = readerMovement(positions, at, replyTime.ms).rows;
      leads.push({
        window,
        before: Math.max(0, -lead),
        after: Math.max(0, lead),
      });
    }
    return leads;
  }

  /** Grow the page to hold the longest lead any holder needs at `at`. */
  function growPage(at: number): void {
    if (replyTime === null) return;
    for (const level of holds.values()) {
      for (const { before, after } of leadWindows(level, at)) {
        pageRows = Math.max(
          pageRows,
          readAheadPageRows(
            Math.max(before, after),
            STARTING_PAGE_ROWS,
            EPIC_INDEX_MAX_ROWS_PER_RANGE,
          ),
        );
      }
    }
  }

  /**
   * A level no holder draws is read for its total alone: one starting page,
   * however far the page has grown, since there is no lead for it to hold.
   */
  function plannedPages(
    canonicalKey: string,
    level: LevelHolds,
    at: number,
  ): readonly EpicIndexRange[] {
    const total = indexLevelOf(store.getState(), canonicalKey)?.total ?? null;
    const windows = leadWindows(level, at);
    return planIndexLevelPages(
      windows,
      total,
      windows.length === 0 ? STARTING_PAGE_ROWS : pageRows,
    );
  }

  /**
   * Every held level's pages at `at`, after growing the page: one plan that
   * admission and the watch both read, since a lead read twice can differ.
   */
  function planLevels(at: number): readonly LevelPlan[] {
    growPage(at);
    return [...holds].map(([canonicalKey, level]) => ({
      canonicalKey,
      level,
      pages: plannedPages(canonicalKey, level, at),
    }));
  }

  /**
   * Await the pages a watch of `level` asks for that it did not ask for
   * before, and stop awaiting the ones it no longer asks for. An extension
   * when the level is covered already. A re-read of a level that moved is not
   * timed: it says nothing about reading further. The clock starts when the
   * watch goes out ({@link watchSent}).
   */
  function awaitPages(
    canonicalKey: string,
    level: LevelHolds,
    pages: readonly EpicIndexRange[],
  ): void {
    if (level.dirty) {
      awaitedPages.delete(canonicalKey);
      return;
    }
    const awaited =
      awaitedPages.get(canonicalKey) ?? new Map<string, AwaitedPage>();
    // A page left out of the plan is never answered (the lane drops the
    // replies to a watch this one replaces), so nothing waits for it.
    const planned = new Set(pages.map(pageKey));
    for (const key of [...awaited.keys()]) {
      if (!planned.has(key)) awaited.delete(key);
    }
    const asked = new Set(level.sentRanges.map(pageKey));
    const extension = level.levelId !== null;
    for (const page of pages) {
      if (!asked.has(pageKey(page))) {
        awaited.set(pageKey(page), { sentAt: null, extension });
      }
    }
    awaitedPages.set(canonicalKey, awaited);
  }

  /**
   * A watch of these levels went out. Every page awaited on them is timed
   * from now, since the next answer the lane lets through answers this frame.
   * Coverage sent again to a new subscription is that subscription's first
   * read of each page, never an extension.
   */
  function watchSent(levelIds: readonly string[], redeclared: boolean): void {
    const sentAt = now();
    for (const levelId of levelIds) {
      const canonicalKey = levelKeyById.get(levelId);
      const level =
        canonicalKey === undefined ? undefined : holds.get(canonicalKey);
      if (canonicalKey === undefined || level === undefined) continue;
      if (redeclared) {
        awaitedPages.set(
          canonicalKey,
          new Map(
            level.sentRanges.map((range) => [
              pageKey(range),
              { sentAt, extension: false },
            ]),
          ),
        );
        continue;
      }
      for (const page of awaitedPages.get(canonicalKey)?.values() ?? []) {
        page.sentAt = sentAt;
      }
    }
  }

  /**
   * A page answered: an awaited page read with its rows counts its reply
   * time. One answered unchanged is not awaited any more, and counts nothing:
   * no rows were read.
   */
  function answerPage(
    canonicalKey: string,
    range: EpicIndexRange,
    read: boolean,
  ): void {
    const awaited = awaitedPages.get(canonicalKey);
    const page = awaited?.get(pageKey(range));
    if (awaited === undefined || page === undefined) return;
    awaited.delete(pageKey(range));
    if (!read || page.sentAt === null) return;
    replyTime = withReplyTime(replyTime, now() - page.sentAt, page.extension);
  }

  /**
   * Per level a reader holds, what the cache bound keeps: the pages the lane
   * covers now and the windows its holders draw, whole, and the rows they
   * anchor, alone. Built once and kept until a hold, a window, an anchor or a
   * coverage changes.
   */
  function cacheProtection(): IndexCacheProtection {
    if (protection !== null) return protection;
    const kept = new Map<string, IndexLevelProtection>();
    for (const [canonicalKey, level] of holds) {
      const spans: IndexSpan[] = level.sentRanges.map((range) => ({
        start: range.start,
        end: range.start + range.count,
      }));
      const anchors = new Set<number>();
      for (const holder of level.windows.values()) {
        const { window } = holder;
        if (window !== null && window.end > window.start) spans.push(window);
        for (const offset of holder.anchors) anchors.add(offset);
      }
      kept.set(canonicalKey, {
        spans,
        anchors: [...anchors].sort((a, b) => a - b),
      });
    }
    protection = kept;
    return kept;
  }

  /**
   * A hold, a window or a coverage changed: what the bound protects moved,
   * and with it what of the store is cache, whether or not the store does.
   */
  function protectionChanged(): void {
    protection = null;
    cachedRows = null;
    memoryMayHaveChanged();
  }

  function memoryMayHaveChanged(): void {
    for (const listener of [...memoryListeners]) listener();
  }

  function boundCache(state: ArtifactIndexState): ArtifactIndexState {
    return trimCache(state, rowBound);
  }

  /** The store's one trim, to `target`. */
  function trimCache(
    state: ArtifactIndexState,
    target: IndexCacheTarget,
  ): ArtifactIndexState {
    const bounded = boundIndexCache(state, cacheProtection(), target);
    cachedRows = bounded.cachedRows;
    return bounded.state;
  }

  function measureMemory(): IndexMemoryMeasure {
    return sizer.measure(store.getState(), recentAnswers, cacheProtection());
  }

  /**
   * Give back about `bytes` of cache: rows first, by the store's own trim
   * counting each range it evicts at its measured size, then released
   * answers, oldest first, once no cached row is left. Nothing a reader
   * holds goes, and nothing here asks the lane for anything.
   */
  function shedCache(bytes: number): number {
    if (bytes <= 0) return 0;
    const before = measureMemory();
    if (before.cacheRows > 0) {
      update((state) => trimCache(state, { ...rowBound, shedBytes: bytes }));
    }
    const after = measureMemory();
    let freed = before.heapBytes - after.heapBytes;
    if (after.cacheRows > 0) return freed;
    for (const [artifactId, answer] of recentAnswers) {
      if (freed >= bytes) break;
      freed += sizer.releasedAnswerBytes(store.getState(), artifactId, answer);
      recentAnswers.delete(artifactId);
    }
    return freed;
  }

  /**
   * A range read, with the cache bound in the same update. While the cached
   * row count is known and the read keeps it within the bound, only the read
   * level is counted again.
   */
  function applyRange(canonicalKey: string, read: IndexRangeRead): void {
    update((state) => {
      const next = applyIndexRange(state, canonicalKey, read);
      if (next === state) return state;
      if (cachedRows !== null && read.rows.length > 0) {
        const kept = cacheProtection().get(canonicalKey);
        const counted =
          cachedRows -
          indexLevelCachedRows(
            indexLevelOf(state, canonicalKey),
            kept,
            rowBound.evictedBytes,
          ) +
          indexLevelCachedRows(
            indexLevelOf(next, canonicalKey),
            kept,
            rowBound.evictedBytes,
          );
        if (counted <= CACHED_INDEX_ROWS) {
          cachedRows = counted;
          return next;
        }
      }
      return boundCache(next);
    });
  }

  /**
   * The levels the lane no longer covers and the levels no reader holds now,
   * with the cache bound in the same update. Also trims for coverage that
   * moved, so nothing published after it counts rows the new coverage left.
   */
  function uncoverLevels(
    uncovered: readonly string[],
    released: readonly string[],
  ): void {
    if (uncovered.length > 0 || released.length > 0) protectionChanged();
    if (cachedRows !== null) return;
    const releasedAt = now();
    update((state) => {
      let next = state;
      for (const canonicalKey of uncovered) {
        next = setIndexLevelCoverage(next, canonicalKey, UNCOVERED);
      }
      for (const canonicalKey of released) {
        next = releaseIndexLevel(next, canonicalKey, releasedAt);
      }
      return boundCache(next);
    });
  }

  function flushLevels(): void {
    const plans = planLevels(now());
    const admitted = admittedLevels(plans);
    const unwatch: string[] = [];
    const watch: EpicIndexLevelCoverage[] = [];
    const watchedKeys: string[] = [];
    const uncovered: string[] = [];
    const released: string[] = [];
    for (const { canonicalKey, level, pages } of plans) {
      if (!admitted.has(canonicalKey)) {
        if (level.levelId !== null) {
          unwatch.push(level.levelId);
          levelKeyById.delete(level.levelId);
          level.levelId = null;
          level.sentRanges = [];
          awaitedPages.delete(canonicalKey);
        }
        uncovered.push(canonicalKey);
        if (level.windows.size === 0) {
          holds.delete(canonicalKey);
          released.push(canonicalKey);
        }
        continue;
      }
      if (
        level.levelId !== null &&
        !level.dirty &&
        sameRanges(pages, level.sentRanges)
      ) {
        continue;
      }
      awaitPages(canonicalKey, level, pages);
      if (level.levelId === null) {
        nextLevelId += 1;
        level.levelId = `L${nextLevelId}`;
        levelKeyById.set(level.levelId, canonicalKey);
        // A new coverage of the level: what it held may have moved while it
        // was not covered, so nothing is current until the lane answers.
        update((state) =>
          unconfirmIndexLevel(
            ensureIndexLevel(state, level.key, now()),
            canonicalKey,
          ),
        );
      }
      level.sentRanges = pages;
      level.dirty = false;
      watch.push({ levelId: level.levelId, key: level.key, ranges: pages });
      watchedKeys.push(canonicalKey);
    }
    if (watch.length > 0) protectionChanged();
    uncoverLevels(uncovered, released);
    if (unwatch.length > 0) adapter.unwatch(unwatch);
    if (watch.length === 0) return;
    // Covered before the watch goes: a refusal can arrive while it is being
    // sent, and must be the last word on the level.
    for (const canonicalKey of watchedKeys) {
      update((state) => setIndexLevelCoverage(state, canonicalKey, COVERED));
    }
    if (adapter.watch(watch).kind === "accepted") return;
    // The plan keeps the budgets, so a refusal here is a defect in it; leave
    // the levels uncovered rather than guess which to keep.
    for (const [index, canonicalKey] of watchedKeys.entries()) {
      levelKeyById.delete(watch[index].levelId);
      awaitedPages.delete(canonicalKey);
      const held = holds.get(canonicalKey);
      if (held !== undefined) {
        held.levelId = null;
        held.sentRanges = [];
      }
    }
    uncoverLevels(watchedKeys, []);
  }

  function holdLevel(key: EpicIndexLevelKey): IndexLevelHold {
    const canonicalKey = canonicalIndexLevelKey(key);
    const token = Symbol(canonicalKey);
    let level = holds.get(canonicalKey);
    if (level === undefined) {
      level = {
        key,
        windows: new Map(),
        levelId: null,
        sentRanges: [],
        dirty: false,
        shownOrder: ++nextShownOrder,
        refusals: 0,
      };
      holds.set(canonicalKey, level);
    }
    level.windows.set(token, NO_HOLDER_WINDOW);
    protectionChanged();
    const acquiring = level.levelId === null;
    update((state) => {
      const next = ensureIndexLevel(state, key, now());
      return acquiring
        ? setIndexLevelCoverage(next, canonicalKey, ACQUIRING)
        : next;
    });
    scheduleFlush();
    let released = false;
    return {
      canonicalKey,
      setWindow(window) {
        if (released) return;
        const held = holds.get(canonicalKey);
        if (held === undefined) return;
        const previous = held.windows.get(token) ?? NO_HOLDER_WINDOW;
        if (
          previous.window === window ||
          (previous.window !== null &&
            window !== null &&
            previous.window.start === window.start &&
            previous.window.end === window.end)
        ) {
          return;
        }
        const at = now();
        held.windows.set(
          token,
          window === null
            ? { ...NO_HOLDER_WINDOW, anchors: previous.anchors }
            : {
                window,
                anchors: previous.anchors,
                positions: [
                  ...readerMovement(
                    previous.positions,
                    at,
                    replyTime === null ? null : replyTime.ms,
                  ).kept,
                  { at, start: window.start, end: window.end },
                ],
              },
        );
        if (window !== null) held.shownOrder = ++nextShownOrder;
        protectionChanged();
        scheduleFlush();
      },
      setAnchors(offsets) {
        if (released) return;
        const held = holds.get(canonicalKey);
        const previous = held?.windows.get(token);
        if (held === undefined || previous === undefined) return;
        if (
          previous.anchors.length === offsets.length &&
          previous.anchors.every((offset, index) => offset === offsets[index])
        ) {
          return;
        }
        held.windows.set(token, { ...previous, anchors: [...offsets] });
        protectionChanged();
        scheduleFlush();
      },
      release() {
        if (released) return;
        released = true;
        holds.get(canonicalKey)?.windows.delete(token);
        protectionChanged();
        scheduleFlush();
      },
    };
  }

  // ─── Pins ───────────────────────────────────────────────────────────────

  function gradeOf(holders: PinHolders): EpicIndexPinGrade {
    return holders.content > 0 ? "content" : "row";
  }

  /** Unpin ids no holder wants, keeping their last answer to draw a re-pin. */
  function unpinReleased(): void {
    const unpin = [...wirePins.keys()].filter(
      (artifactId) => !pinHolders.has(artifactId),
    );
    for (const artifactId of unpin) {
      wirePins.delete(artifactId);
      reanswers.delete(artifactId);
      const pin = indexPinOf(store.getState(), artifactId);
      const last = pin?.previous ?? null;
      if (last !== null) rememberAnswer(artifactId, last);
      update((state) => removeIndexPin(state, artifactId));
    }
    if (unpin.length > 0) adapter.unpin(unpin);
    for (const artifactId of Object.keys(store.getState().pins)) {
      if (pinHolders.has(artifactId) || wirePins.has(artifactId)) continue;
      update((state) => removeIndexPin(state, artifactId));
    }
  }

  /** Pins on the wire whose holders now want another grade. */
  function regradedPins(): { artifactId: string; grade: EpicIndexPinGrade }[] {
    const pin: { artifactId: string; grade: EpicIndexPinGrade }[] = [];
    for (const [artifactId, grade] of wirePins) {
      const holders = pinHolders.get(artifactId);
      if (holders === undefined || gradeOf(holders) === grade) continue;
      wirePins.set(artifactId, gradeOf(holders));
      pin.push({ artifactId, grade: gradeOf(holders) });
    }
    return pin;
  }

  /**
   * Waiting pins admitted while the budget has room: content grade before row
   * grade, then in order of acquisition. The rest keep waiting.
   */
  function admittedPins(): { artifactId: string; grade: EpicIndexPinGrade }[] {
    // Until this subscription's coverage is declared nothing is on the wire,
    // and the declaration would send what was admitted in admission order:
    // pins wait, and are admitted by grade once it is.
    if (!adapter.isDeclared()) return [];
    const pin: { artifactId: string; grade: EpicIndexPinGrade }[] = [];
    const rank = (holders: PinHolders): number =>
      gradeOf(holders) === "content" ? 0 : 1;
    const waiting = [...pinHolders.entries()]
      .filter(([artifactId]) => !wirePins.has(artifactId))
      .sort(([, a], [, b]) => rank(a) - rank(b) || a.order - b.order);
    for (const [artifactId, holders] of waiting) {
      if (wirePins.size >= EPIC_INDEX_MAX_PINS) {
        notifyPinCoverageLoss(artifactId);
        update((state) =>
          setIndexPinGrade(state, artifactId, null, recentAnswer(artifactId)),
        );
        continue;
      }
      wirePins.set(artifactId, gradeOf(holders));
      pin.push({ artifactId, grade: gradeOf(holders) });
    }
    return pin;
  }

  function flushPins(): void {
    unpinReleased();
    const changed = [...regradedPins(), ...admittedPins()];
    for (const entry of changed) {
      // A change of grade already asks for a new answer.
      reanswers.delete(entry.artifactId);
      update((state) =>
        setIndexPinGrade(
          state,
          entry.artifactId,
          entry.grade,
          recentAnswer(entry.artifactId),
        ),
      );
    }
    const pin = [...changed, ...takeReanswers()];
    if (pin.length === 0) return;
    if (adapter.pin(pin).kind === "accepted") return;
    for (const entry of changed) {
      wirePins.delete(entry.artifactId);
      notifyPinCoverageLoss(entry.artifactId);
      update((state) => clearIndexPinAnswer(state, entry.artifactId));
    }
  }

  function rememberAnswer(artifactId: string, answer: DrawnPinAnswer): void {
    recentAnswers.delete(artifactId);
    recentAnswers.set(artifactId, answer);
    if (recentAnswers.size <= RECENT_PIN_ANSWERS) return;
    const oldest = recentAnswers.keys().next();
    if (oldest.done !== true) recentAnswers.delete(oldest.value);
  }

  function recentAnswer(artifactId: string): DrawnPinAnswer | null {
    return recentAnswers.get(artifactId) ?? null;
  }

  function acquirePin(
    artifactId: string,
    grade: EpicIndexPinGrade,
  ): () => void {
    let holders = pinHolders.get(artifactId);
    if (holders === undefined) {
      pinOrder += 1;
      holders = { row: 0, content: 0, order: pinOrder };
      pinHolders.set(artifactId, holders);
    }
    if (grade === "content") holders.content += 1;
    else holders.row += 1;
    update((state) =>
      beginIndexPin(state, artifactId, recentAnswer(artifactId)),
    );
    scheduleFlush();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = pinHolders.get(artifactId);
      if (current === undefined) return;
      if (grade === "content") current.content -= 1;
      else current.row -= 1;
      if (current.content + current.row === 0) pinHolders.delete(artifactId);
      scheduleFlush();
    };
  }

  function observePinCoverageLoss(
    artifactId: string,
    onUncovered: () => void,
  ): () => void {
    if (disposed || store.getState().connection === "closed") {
      onUncovered();
      return () => undefined;
    }
    const observers =
      pinCoverageObservers.get(artifactId) ?? new Set<() => void>();
    observers.add(onUncovered);
    pinCoverageObservers.set(artifactId, observers);
    return () => {
      observers.delete(onUncovered);
      if (
        observers.size === 0 &&
        pinCoverageObservers.get(artifactId) === observers
      )
        pinCoverageObservers.delete(artifactId);
    };
  }

  function notifyPinCoverageLoss(artifactId: string): void {
    const observers = pinCoverageObservers.get(artifactId);
    pinCoverageObservers.delete(artifactId);
    for (const onUncovered of observers ?? []) onUncovered();
  }

  function pinAnswerConfirmed(artifactId: string): boolean {
    const state = store.getState();
    const answer = currentIndexPinAnswer(state, indexPinOf(state, artifactId));
    return answer !== null && answer.state !== "held";
  }

  function awaitPinAnswer(
    artifactId: string,
    grade: EpicIndexPinGrade,
    signal: AbortSignal | null,
  ): Promise<ArtifactPinOutcome> {
    if (disposed || signal?.aborted === true) {
      return Promise.resolve<ArtifactPinOutcome>({ state: "cancelled" });
    }
    return new Promise<ArtifactPinOutcome>((resolve) => {
      const release = acquirePin(artifactId, grade);
      let unsubscribe: () => void = () => undefined;
      const settle = (outcome: ArtifactPinOutcome): void => {
        if (!pinWaits.delete(cancel)) return;
        unsubscribe();
        signal?.removeEventListener("abort", cancel);
        release();
        resolve(outcome);
      };
      function cancel(): void {
        settle({ state: "cancelled" });
      }
      const check = (): void => {
        const view = artifactPinView(
          indexPinOf(store.getState(), artifactId),
          grade,
        );
        if (view.state === "pending") return;
        if (TASK_STATE_SELECTION_SUPPORTED && !pinAnswerConfirmed(artifactId))
          return;
        settle(view);
      };
      pinWaits.add(cancel);
      signal?.addEventListener("abort", cancel);
      unsubscribe = store.subscribe(check);
      check();
    });
  }

  // ─── Lane events ────────────────────────────────────────────────────────

  function publishWithPlanStanding(
    confirmed: boolean,
    publish: () => void,
  ): void {
    if (confirmed) confirmedInSubscription = true;
    const hold = confirmedInSubscription && !confirmed;
    // A subscriber may plan work as soon as it sees the new standing.
    if (hold) adapter.setPlanHeld(true);
    publish();
    // Publishing can synchronously give the task another reason to hold.
    adapter.setPlanHeld(
      confirmedInSubscription && !store.getState().indexConfirmed,
    );
  }

  function onStanding(
    event: Extract<EpicIndexLaneEvent, { readonly kind: "standing" }>,
  ): void {
    // The wire standing decides whether the host owes an answer. A task
    // selection hold can still keep that receipt from use.
    const refreshPins =
      event.indexConfirmed && !laneConfirmed && adapter.isDeclared();
    laneConfirmed = event.indexConfirmed;
    const confirmed = laneConfirmed && !taskSelectionHeld;
    const before = store.getState();
    const newEpoch =
      before.authorityEpoch !== null &&
      before.authorityEpoch !== event.authorityEpoch;
    const confirmedAgain = confirmed && !before.indexConfirmed;
    if (newEpoch) {
      pinCoverageObservers.clear();
      recentAnswers.clear();
      confirmedInSubscription = false;
    }
    publishWithPlanStanding(confirmed, () =>
      update((state) => {
        const next = {
          ...(newEpoch
            ? voidIndexForEpoch(state, event.authorityEpoch)
            : { ...state, authorityEpoch: event.authorityEpoch }),
          indexConfirmed: confirmed,
          indexConfirmations:
            state.indexConfirmations + (confirmedAgain ? 1 : 0),
        };
        // The new epoch voided every row: the levels left with none go now.
        return newEpoch ? boundCache(next) : next;
      }),
    );
    if (TASK_STATE_SELECTION_SUPPORTED && refreshPins)
      refreshPinAnswers("confirmation");
    if (newEpoch || confirmedAgain || (confirmed && reanswers.size > 0))
      scheduleFlush();
  }

  /** A declaration before wire confirmation did not promise a pin answer. */
  function refreshPinAnswers(reason: PinReanswer): void {
    const state = store.getState();
    for (const artifactId of wirePins.keys()) {
      if (
        reanswers.get(artifactId) !== "confirmation" &&
        currentIndexPinAnswer(state, indexPinOf(state, artifactId)) === null
      )
        reanswers.set(artifactId, reason);
    }
  }

  function onStatus(connection: StreamConnectionStatus): void {
    if (connection === "closed") {
      for (const id of pinCoverageObservers.keys()) notifyPinCoverageLoss(id);
    }
    update((state) =>
      state.connection === connection ? state : { ...state, connection },
    );
  }

  /** What the ended subscription answered or was told is not in force any more. */
  function onSubscriptionEnded(): void {
    laneConfirmed = false;
    confirmedInSubscription = false;
    adapter.setPlanHeld(false);
    // The next subscription answers every level it declares afresh, so a
    // re-read the ended one asked for is owed by nobody.
    for (const level of holds.values()) level.dirty = false;
    reanswers.clear();
    // Reply time is the connection's: the next one measures its own.
    replyTime = null;
    pageRows = STARTING_PAGE_ROWS;
    awaitedPages.clear();
    update(unconfirmIndex);
    // Plan against the current holders before declaring coverage to the next
    // subscription. The old connection cannot send.
    if (!disposed) {
      flushLevels();
      flushPins();
    }
  }

  function onLevelUncovered(canonicalKey: string, levelId: string): void {
    levelKeyById.delete(levelId);
    const level = holds.get(canonicalKey);
    if (level?.levelId === levelId) {
      level.levelId = null;
      level.sentRanges = [];
      awaitedPages.delete(canonicalKey);
    }
    if (level === undefined || level.refusals >= LEVEL_REFUSAL_RETRIES) {
      uncoverLevels([canonicalKey], []);
      return;
    }
    level.refusals += 1;
    protectionChanged();
    update((state) => setIndexLevelCoverage(state, canonicalKey, ACQUIRING));
    scheduleFlush();
  }

  function handleLevelEvent(
    event: Extract<
      EpicIndexLaneEvent,
      {
        readonly kind:
          | "range"
          | "range-unchanged"
          | "level-changed"
          | "level-uncovered";
      }
    >,
  ): void {
    const canonicalKey = canonicalIndexLevelKey(event.key);
    // Only the handle the level is covered under now speaks for it.
    if (levelKeyById.get(event.levelId) !== canonicalKey) return;
    const level = holds.get(canonicalKey);
    switch (event.kind) {
      case "range":
        if (level !== undefined) level.refusals = 0;
        answerPage(canonicalKey, event.range, true);
        applyRange(canonicalKey, {
          start: event.range.start,
          count: event.range.count,
          revision: event.revision,
          total: event.total,
          folders: event.folders,
          rows: event.rows,
          readAt: now(),
        });
        // A total learned for the first time can move the pages a window needs.
        scheduleFlush();
        return;
      case "range-unchanged":
        if (level !== undefined) level.refusals = 0;
        answerPage(canonicalKey, event.range, false);
        update((state) =>
          applyIndexRangeUnchanged(state, canonicalKey, {
            start: event.range.start,
            count: event.range.count,
            revision: event.revision,
            readAt: now(),
          }),
        );
        return;
      case "level-changed":
        update((state) =>
          applyIndexLevelChanged(state, canonicalKey, event.revision, {
            total: event.total,
            folders: event.folders,
          }),
        );
        if (level === undefined) return;
        level.dirty = true;
        scheduleFlush();
        return;
      case "level-uncovered":
        onLevelUncovered(canonicalKey, event.levelId);
        return;
    }
  }

  function handleEvent(event: EpicIndexLaneEvent): void {
    if (disposed) return;
    switch (event.kind) {
      case "status":
        onStatus(event.status.connection);
        return;
      case "standing":
        onStanding(event);
        return;
      case "declared":
        scheduleFlush();
        return;
      case "subscription-ended":
        onSubscriptionEnded();
        return;
      case "watch-sent":
        watchSent(event.levelIds, event.redeclared);
        return;
      case "deletions-changed":
        update((state) => ({ ...state, deletionsCue: state.deletionsCue + 1 }));
        return;
      case "range":
      case "range-unchanged":
      case "level-changed":
      case "level-uncovered":
        handleLevelEvent(event);
        return;
      case "located":
        settleLocate(event.requestId, { kind: "answer", answer: event.answer });
        return;
      default:
        handlePinEvent(event);
        return;
    }
  }

  function handlePinEvent(
    event: Extract<
      EpicIndexLaneEvent,
      { readonly kind: "pin-answer" | "pin-cancelled" | "pin-uncovered" }
    >,
  ): void {
    switch (event.kind) {
      case "pin-answer":
        onPinAnswer(event);
        return;
      case "pin-cancelled":
        notifyPinCoverageLoss(event.artifactId);
        return;
      case "pin-uncovered":
        wirePins.delete(event.artifactId);
        reanswers.delete(event.artifactId);
        notifyPinCoverageLoss(event.artifactId);
        update((state) => clearIndexPinAnswer(state, event.artifactId));
        scheduleFlush();
        return;
    }
  }

  function waitsForPinStanding(): boolean {
    return (
      taskSelectionHeld ||
      (TASK_STATE_SELECTION_SUPPORTED && !store.getState().indexConfirmed)
    );
  }

  function onPinAnswer(
    event: Extract<EpicIndexLaneEvent, { readonly kind: "pin-answer" }>,
  ): void {
    const { artifactId, grade, answer } = event;
    if (
      (answer.state === "deleted" || answer.state === "unknownId") &&
      waitsForPinStanding()
    ) {
      // Keep the drawable answer until the pin is read under fresh standing.
      return;
    }
    if (store.getState().indexConfirmed) reanswers.delete(artifactId);
    update((state) => applyIndexPinAnswer(state, artifactId, grade, answer));
  }

  function settleLocate(requestId: string, outcome: IndexLocateOutcome): void {
    const purpose = purposeByRequest.get(requestId);
    purposeByRequest.delete(requestId);
    if (purpose === undefined) return;
    const pending = locates.get(purpose);
    if (pending === undefined || pending.requestId !== requestId) return;
    locates.delete(purpose);
    pending.resolve(outcome);
  }

  function cancelLocate(purpose: string): void {
    const pending = locates.get(purpose);
    if (pending === undefined) return;
    adapter.cancelLocate(pending.requestId);
    settleLocate(pending.requestId, { kind: "cancelled" });
  }

  // ─── Session ────────────────────────────────────────────────────────────

  /** Fresh answers owed for unchanged pins, included in the next plan. */
  function takeReanswers(): EpicIndexPinCoverage[] {
    if (waitsForPinStanding()) return [];
    const pin = [...reanswers].flatMap(([artifactId, reason]) => {
      const grade = wirePins.get(artifactId);
      return grade === undefined ||
        (reason === "requested" && adapter.isPinAnswerPending(artifactId))
        ? []
        : [{ artifactId, grade }];
    });
    reanswers.clear();
    return pin;
  }

  function flush(): void {
    if (disposed || adapter.isPlanHeld()) return;
    flushLevels();
    flushPins();
    // A window that moved or a holder that let go leaves rows to count.
    if (cachedRows === null) update(boundCache);
  }

  store.subscribe(memoryMayHaveChanged);
  adapter.attach({ emit: handleEvent });

  return {
    epicId,
    store,
    setTaskSelectionHeld(held) {
      if (taskSelectionHeld === held) return;
      taskSelectionHeld = held;
      if (held) {
        publishWithPlanStanding(false, () =>
          update((state) =>
            state.indexConfirmed ? { ...state, indexConfirmed: false } : state,
          ),
        );
      } else if (laneConfirmed) {
        const refreshPins = adapter.isDeclared();
        publishWithPlanStanding(true, () =>
          update((state) => ({
            ...state,
            indexConfirmed: true,
            indexConfirmations: state.indexConfirmations + 1,
          })),
        );
        if (refreshPins) refreshPinAnswers("requested");
        scheduleFlush();
      }
    },
    holdLevel,
    acquirePin,
    observePinCoverageLoss,
    pinAnswerConfirmed,
    reanswerPin(artifactId) {
      if (
        reanswers.has(artifactId) ||
        !wirePins.has(artifactId) ||
        adapter.isPinAnswerPending(artifactId)
      )
        return;
      reanswers.set(artifactId, "requested");
      scheduleFlush();
    },
    awaitPinAnswer,

    locate(purpose, artifactId, sort) {
      cancelLocate(purpose);
      if (disposed) {
        return Promise.resolve<IndexLocateOutcome>({ kind: "cancelled" });
      }
      nextRequestId += 1;
      const requestId = `locate-${nextRequestId}`;
      return new Promise<IndexLocateOutcome>((resolve) => {
        locates.set(purpose, { requestId, resolve });
        purposeByRequest.set(requestId, purpose);
        adapter.locate({ requestId, artifactId, sort });
      });
    },

    cancelLocate,
    flush,
    memory: measureMemory,
    subscribeMemory(listener) {
      memoryListeners.add(listener);
      return () => {
        memoryListeners.delete(listener);
      };
    },
    shedCache,

    dispose() {
      if (disposed) return;
      disposed = true;
      adapter.detach();
      // Nothing a disposed session holds is confirmed any more: a reader
      // that still holds it asks nothing of the computer.
      update(unconfirmIndex);
      for (const purpose of locates.keys()) cancelLocate(purpose);
      for (const cancel of [...pinWaits]) cancel();
      for (const id of pinCoverageObservers.keys()) notifyPinCoverageLoss(id);
    },
  };
}
