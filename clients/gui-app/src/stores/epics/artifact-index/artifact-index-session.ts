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
 *   neither covered nor drawn are a cache of at most
 *   {@link CACHED_INDEX_ROWS} rows (`boundIndexCache`), fewer once the
 *   memory plane the task is charged to is over its limit
 *   ({@link ArtifactIndexSession.shedCache}).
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
  type EpicIndexFilter,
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
  type EpicIndexRange,
  type EpicIndexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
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
  indexPinOf,
  releaseIndexLevel,
  removeIndexPin,
  setIndexLevelCoverage,
  setIndexPinGrade,
  unconfirmIndex,
  unconfirmIndexLevel,
  voidIndexForEpoch,
  type ArtifactIndexState,
  type ArtifactPinAnswer,
  type IndexCacheProtection,
  type IndexCacheTarget,
  type IndexLevelCoverage,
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
  readonly epicId: string;
  readonly store: StoreApi<ArtifactIndexState>;
  holdLevel(key: EpicIndexLevelKey): IndexLevelHold;
  /** Pin `artifactId` at `grade` until the returned release runs. */
  acquirePin(artifactId: string, grade: EpicIndexPinGrade): () => void;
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
   * Where an artifact is under a sort and filter. A newer `locate` with the
   * same `purpose` cancels the older one.
   */
  locate(
    purpose: string,
    artifactId: string,
    sort: EpicIndexSort,
    filter: EpicIndexFilter,
  ): Promise<IndexLocateOutcome>;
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

/** One holder's window, and where it has been, for its lead. */
interface HolderWindow {
  readonly window: IndexLevelWindow | null;
  /** Kept over one reply time (`readerMovement`); none while it draws nothing. */
  readonly positions: readonly ReaderPosition[];
}

const NO_HOLDER_WINDOW: HolderWindow = { window: null, positions: [] };

/** A window and the rows to read beyond each of its edges. */
interface LeadWindow {
  readonly window: IndexLevelWindow;
  readonly before: number;
  readonly after: number;
}

/** A page asked for and not answered yet, to time its reply. */
interface AwaitedPage {
  readonly sentAt: number;
  /** The level was covered already: the read extends what it holds. */
  readonly extension: boolean;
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
  /** When a holder last drew rows of it. */
  shownAt: number;
  /** Budget refusals since the lane last answered it. */
  refusals: number;
}

interface PinHolders {
  row: number;
  content: number;
  /** Order of first acquisition, for admission within a grade. */
  readonly order: number;
}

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
    const last = Math.floor((window.end - 1 + after) / pageRows);
    const center = (window.start + window.end) / 2;
    for (let page = first; page <= Math.min(last, lastPage); page += 1) {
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
  const recentAnswers = new Map<string, ArtifactPinAnswer>();
  const sizer = createIndexMemorySizer();
  const rowBound: IndexCacheTarget = {
    maxCachedRows: CACHED_INDEX_ROWS,
    shedBytes: 0,
    rangeBytes: (range) => sizer.rangeBytes(range),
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
  /** Ends every {@link ArtifactIndexSession.awaitPinAnswer} still waiting. */
  const pinWaits = new Set<() => void>();
  let nextRequestId = 0;
  let flushScheduled = false;
  let disposed = false;
  /** This connection's reply time, for read-ahead; `null` before any reply. */
  let replyTime: ReplyTime | null = null;
  /**
   * The page every level is read in on this connection: the starting page
   * until a lead needs a longer one. It grows and never shrinks within a
   * connection, since a page of another length is another range, read again
   * whole.
   */
  let pageRows = STARTING_PAGE_ROWS;
  /** Pages asked for and not answered yet, by level, by start. */
  const awaitedPages = new Map<string, Map<number, AwaitedPage>>();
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
  function admittedLevels(): ReadonlySet<string> {
    const ordered = [...holds.entries()]
      .filter(([, level]) => level.windows.size > 0)
      .sort(([, a], [, b]) => b.shownAt - a.shownAt);
    const admitted = new Set<string>();
    let ranges = 0;
    for (const [canonicalKey, level] of ordered) {
      if (admitted.size >= EPIC_INDEX_MAX_LEVELS) break;
      const pages = plannedPages(canonicalKey, level).length;
      if (ranges + pages > EPIC_INDEX_MAX_RANGES) continue;
      ranges += pages;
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
  function leadWindows(level: LevelHolds): readonly LeadWindow[] {
    const at = now();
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

  /** Grow the page to hold the longest lead any holder needs now. */
  function growPage(): void {
    if (replyTime === null) return;
    for (const level of holds.values()) {
      for (const { before, after } of leadWindows(level)) {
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
  ): readonly EpicIndexRange[] {
    const total = indexLevelOf(store.getState(), canonicalKey)?.total ?? null;
    const windows = leadWindows(level);
    return planIndexLevelPages(
      windows,
      total,
      windows.length === 0 ? STARTING_PAGE_ROWS : pageRows,
    );
  }

  /**
   * Time the replies to the pages a watch of `level` asks for that it did not
   * ask for before, and stop waiting for the ones it no longer asks for. An
   * extension when the level is covered already. A re-read of a level that
   * moved is not timed: it says nothing about reading further.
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
      awaitedPages.get(canonicalKey) ?? new Map<number, AwaitedPage>();
    // A page left out of the plan is never answered (the lane drops the
    // replies to a watch this one replaces), so nothing waits for it.
    for (const start of [...awaited.keys()]) {
      if (!pages.some((page) => page.start === start)) awaited.delete(start);
    }
    const sentAt = now();
    const extension = level.levelId !== null;
    for (const page of pages) {
      const asked = level.sentRanges.some(
        (range) => range.start === page.start && range.count === page.count,
      );
      if (!asked) awaited.set(page.start, { sentAt, extension });
    }
    awaitedPages.set(canonicalKey, awaited);
  }

  /**
   * A page answered: an awaited page read with its rows counts its reply
   * time. One answered unchanged is not waited for any more, and counts
   * nothing: no rows were read.
   */
  function answerPage(
    canonicalKey: string,
    start: number,
    read: boolean,
  ): void {
    const awaited = awaitedPages.get(canonicalKey);
    const page = awaited?.get(start);
    if (awaited === undefined || page === undefined) return;
    awaited.delete(start);
    if (!read) return;
    replyTime = withReplyTime(replyTime, now() - page.sentAt, page.extension);
  }

  /**
   * Per level a reader holds, the spans the cache bound never evicts: the
   * pages the lane covers now and the windows its holders draw. Built once
   * and kept until a hold, a window or a coverage changes.
   */
  function cacheProtection(): IndexCacheProtection {
    if (protection !== null) return protection;
    const spans = new Map<string, readonly IndexSpan[]>();
    for (const [canonicalKey, level] of holds) {
      const levelSpans: IndexSpan[] = level.sentRanges.map((range) => ({
        start: range.start,
        end: range.start + range.count,
      }));
      for (const { window } of level.windows.values()) {
        if (window !== null && window.end > window.start) {
          levelSpans.push(window);
        }
      }
      spans.set(canonicalKey, levelSpans);
    }
    protection = spans;
    return spans;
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
        const spans = cacheProtection().get(canonicalKey);
        const counted =
          cachedRows -
          indexLevelCachedRows(indexLevelOf(state, canonicalKey), spans) +
          indexLevelCachedRows(indexLevelOf(next, canonicalKey), spans);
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
    growPage();
    const admitted = admittedLevels();
    const unwatch: string[] = [];
    const watch: EpicIndexLevelCoverage[] = [];
    const watchedKeys: string[] = [];
    const uncovered: string[] = [];
    const released: string[] = [];
    for (const [canonicalKey, level] of [...holds]) {
      if (!admitted.has(canonicalKey)) {
        if (level.levelId !== null) {
          unwatch.push(level.levelId);
          levelKeyById.delete(level.levelId);
          level.levelId = null;
          level.sentRanges = [];
          awaitedPages.delete(canonicalKey);
          uncovered.push(canonicalKey);
        }
        if (level.windows.size === 0) {
          holds.delete(canonicalKey);
          released.push(canonicalKey);
        }
        continue;
      }
      const pages = plannedPages(canonicalKey, level);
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
        shownAt: now(),
        refusals: 0,
      };
      holds.set(canonicalKey, level);
    }
    level.windows.set(token, NO_HOLDER_WINDOW);
    protectionChanged();
    update((state) => ensureIndexLevel(state, key, now()));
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
            ? NO_HOLDER_WINDOW
            : {
                window,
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
        if (window !== null) held.shownAt = at;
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
      const pin = indexPinOf(store.getState(), artifactId);
      const last = pin?.answer ?? pin?.previous ?? null;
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
    const pin = [...regradedPins(), ...admittedPins()];
    if (pin.length === 0) return;
    for (const entry of pin) {
      update((state) =>
        setIndexPinGrade(
          state,
          entry.artifactId,
          entry.grade,
          recentAnswer(entry.artifactId),
        ),
      );
    }
    if (adapter.pin(pin).kind === "accepted") return;
    for (const entry of pin) {
      wirePins.delete(entry.artifactId);
      update((state) => clearIndexPinAnswer(state, entry.artifactId));
    }
  }

  function rememberAnswer(artifactId: string, answer: ArtifactPinAnswer): void {
    recentAnswers.delete(artifactId);
    recentAnswers.set(artifactId, answer);
    if (recentAnswers.size <= RECENT_PIN_ANSWERS) return;
    const oldest = recentAnswers.keys().next();
    if (oldest.done !== true) recentAnswers.delete(oldest.value);
  }

  function recentAnswer(artifactId: string): ArtifactPinAnswer | null {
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
      indexPinOf(state, artifactId) !== null
        ? state
        : setIndexPinGrade(state, artifactId, null, recentAnswer(artifactId)),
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
        if (view.state !== "pending") settle(view);
      };
      pinWaits.add(cancel);
      signal?.addEventListener("abort", cancel);
      unsubscribe = store.subscribe(check);
      check();
    });
  }

  // ─── Lane events ────────────────────────────────────────────────────────

  function onStanding(
    event: Extract<EpicIndexLaneEvent, { readonly kind: "standing" }>,
  ): void {
    const before = store.getState();
    const newEpoch =
      before.authorityEpoch !== null &&
      before.authorityEpoch !== event.authorityEpoch;
    if (newEpoch) recentAnswers.clear();
    update((state) => {
      const next = {
        ...(newEpoch
          ? voidIndexForEpoch(state, event.authorityEpoch)
          : { ...state, authorityEpoch: event.authorityEpoch }),
        indexConfirmed: event.indexConfirmed,
        indexConfirmations:
          state.indexConfirmations +
          (event.indexConfirmed && !state.indexConfirmed ? 1 : 0),
      };
      // The new epoch voided every row: the levels left with none go now.
      return newEpoch ? boundCache(next) : next;
    });
  }

  function onStatus(connection: StreamConnectionStatus): void {
    update((state) =>
      state.connection === connection ? state : { ...state, connection },
    );
  }

  /** What the ended subscription answered or was told is not in force any more. */
  function onSubscriptionEnded(): void {
    // The next subscription answers every level it declares afresh, so a
    // re-read the ended one asked for is owed by nobody.
    for (const level of holds.values()) level.dirty = false;
    // Reply time is the connection's: the next one measures its own.
    replyTime = null;
    pageRows = STARTING_PAGE_ROWS;
    awaitedPages.clear();
    update(unconfirmIndex);
  }

  function onLevelUncovered(canonicalKey: string, levelId: string): void {
    levelKeyById.delete(levelId);
    const level = holds.get(canonicalKey);
    if (level?.levelId === levelId) {
      level.levelId = null;
      level.sentRanges = [];
      awaitedPages.delete(canonicalKey);
    }
    uncoverLevels([canonicalKey], []);
    if (level === undefined) return;
    if (level.refusals >= LEVEL_REFUSAL_RETRIES) return;
    level.refusals += 1;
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
        answerPage(canonicalKey, event.range.start, true);
        applyRange(canonicalKey, {
          start: event.range.start,
          count: event.range.count,
          revision: event.revision,
          total: event.total,
          rows: event.rows,
          readAt: now(),
        });
        // A total learned for the first time can move the pages a window needs.
        scheduleFlush();
        return;
      case "range-unchanged":
        if (level !== undefined) level.refusals = 0;
        answerPage(canonicalKey, event.range.start, false);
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
          applyIndexLevelChanged(
            state,
            canonicalKey,
            event.revision,
            event.total,
          ),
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
      case "deletions-changed":
        update((state) => ({ ...state, deletionsCue: state.deletionsCue + 1 }));
        return;
      case "range":
      case "range-unchanged":
      case "level-changed":
      case "level-uncovered":
        handleLevelEvent(event);
        return;
      case "pin-answer":
        update((state) =>
          applyIndexPinAnswer(
            state,
            event.artifactId,
            event.grade,
            event.answer,
          ),
        );
        return;
      case "pin-uncovered":
        wirePins.delete(event.artifactId);
        update((state) => clearIndexPinAnswer(state, event.artifactId));
        scheduleFlush();
        return;
      case "located":
        settleLocate(event.requestId, { kind: "answer", answer: event.answer });
        return;
    }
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

  // ─── Session ────────────────────────────────────────────────────────────

  function flush(): void {
    if (disposed) return;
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
    holdLevel,
    acquirePin,
    awaitPinAnswer,

    locate(purpose, artifactId, sort, filter) {
      const previous = locates.get(purpose);
      if (previous !== undefined) {
        adapter.cancelLocate(previous.requestId);
        purposeByRequest.delete(previous.requestId);
        locates.delete(purpose);
        previous.resolve({ kind: "cancelled" });
      }
      if (disposed) {
        return Promise.resolve<IndexLocateOutcome>({ kind: "cancelled" });
      }
      nextRequestId += 1;
      const requestId = `locate-${nextRequestId}`;
      return new Promise<IndexLocateOutcome>((resolve) => {
        locates.set(purpose, { requestId, resolve });
        purposeByRequest.set(requestId, purpose);
        adapter.locate({ requestId, artifactId, sort, filter });
      });
    },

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
      for (const pending of locates.values()) {
        pending.resolve({ kind: "cancelled" });
      }
      locates.clear();
      purposeByRequest.clear();
      for (const cancel of [...pinWaits]) cancel();
    },
  };
}
