/**
 * One open task's index lane on the main thread: the lane adapter, the sparse
 * store it fills, and the coverage the app's readers ask for.
 *
 * Readers never talk to the lane. They hold what they show:
 *
 * - **Levels** ({@link ArtifactIndexSession.holdLevel}): a level key and the
 *   window of offsets the reader draws. The session turns every holder's
 *   window into a few fixed pages, so a range read for one window can be
 *   declared again, whole, for the next, and keeps the lane's budgets: at
 *   most {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL} pages a level, and when the
 *   levels held exceed the lane's aggregate budgets, the ones shown least
 *   recently stop being covered and keep their rows as a stale cache.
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
 * held pages again under the new revision, coalesced to the latest one.
 */
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  type EpicIndexActivity,
  type EpicIndexFilter,
  type EpicIndexLevelKey,
  type EpicIndexLocatedAnswer,
  type EpicIndexPinGrade,
  type EpicIndexReadMarks,
  type EpicIndexReadStanding,
  type EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  createEpicIndexLaneAdapter,
  type EpicIndexLaneAdapter,
  type EpicIndexLaneEvent,
  type EpicIndexRange,
  type EpicIndexRefusalReason,
  type EpicIndexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  applyIndexLevelChanged,
  applyIndexPinAnswer,
  applyIndexRange,
  applyIndexRangeUnchanged,
  canonicalIndexLevelKey,
  clearIndexPinAnswer,
  ensureIndexLevel,
  evictIndexLevels,
  heldRangeRevision,
  indexLevelOf,
  indexPinOf,
  removeIndexPin,
  setIndexLevelCoverage,
  setIndexPinGrade,
  voidIndexForEpoch,
  type ArtifactIndexState,
  type ArtifactPinAnswer,
} from "./artifact-index-store";

/** Rows in one page of a level: the unit a window is covered in. */
export const INDEX_LEVEL_PAGE_SIZE = 100;
/** Rows beyond a window's edges that are read ahead of a scroll. */
const INDEX_LEVEL_OVERSCAN = 40;
/** Released pins whose last answer is kept to draw a re-pinned id at once. */
const RECENT_PIN_ANSWERS = 512;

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

/** The device's read marks for this task, as the session reads and records them. */
export interface ArtifactIndexReadMarksPort {
  /** The marks the open request carries, or `null` when the device holds none. */
  readonly forOpen: () => EpicIndexReadMarks | null;
  /** Take what a `standing` says about the device's marks. */
  readonly applyStanding: (standing: EpicIndexReadStanding) => void;
  /** Record a read; `true` when the device's marks changed. */
  readonly record: (
    history: string,
    artifactId: string,
    activity: EpicIndexActivity,
  ) => boolean;
}

export type IndexLocateOutcome =
  | { readonly kind: "answer"; readonly answer: EpicIndexLocatedAnswer }
  | { readonly kind: "refused"; readonly reason: EpicIndexRefusalReason }
  | { readonly kind: "cancelled" };

export interface ArtifactIndexSessionOptions {
  readonly epicId: string;
  readonly streamClientFactory: EpicIndexStreamClientFactory;
  readonly readMarks: ArtifactIndexReadMarksPort;
  /**
   * Runs coverage work after the current task. Production passes
   * `queueMicrotask`; a test may run it at once.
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
   * Where an artifact is under a sort and filter. A newer `locate` with the
   * same `purpose` cancels the older one.
   */
  locate(
    purpose: string,
    artifactId: string,
    sort: EpicIndexSort,
    filter: EpicIndexFilter,
  ): Promise<IndexLocateOutcome>;
  /** This device read `artifactId` at `activity`. */
  markRead(artifactId: string, activity: EpicIndexActivity | null): void;
  /** Everything is read; the lane answers with a new watermark. */
  markAllRead(): void;
  /** Send the coverage gathered since the last flush now. */
  flush(): void;
  dispose(): void;
}

interface LevelHolds {
  readonly key: EpicIndexLevelKey;
  readonly windows: Map<symbol, IndexLevelWindow | null>;
  /** The handle the lane covers this level under while it is covered. */
  levelId: string | null;
  /** The pages the lane covers now, as last sent. */
  sentRanges: readonly EpicIndexRange[];
  /** A re-read is due: the level moved, or the lane must cover it again. */
  dirty: boolean;
  /** When a holder last drew rows of it. */
  shownAt: number;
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
 * The pages covering the holders' windows. Fixed pages make a range's
 * identity stable across scrolls, which is what lets the lane answer a range
 * declared again `rangeUnchanged`. At most
 * {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL}, nearest the windows first.
 */
export function planIndexLevelPages(
  windows: readonly (IndexLevelWindow | null)[],
  total: number | null,
): readonly EpicIndexRange[] {
  const lastPage =
    total === null
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.ceil(total / INDEX_LEVEL_PAGE_SIZE) - 1);
  const pages = new Map<number, number>();
  for (const window of windows) {
    if (window === null || window.end <= window.start) continue;
    const first = Math.floor(
      Math.max(0, window.start - INDEX_LEVEL_OVERSCAN) / INDEX_LEVEL_PAGE_SIZE,
    );
    const last = Math.floor(
      (window.end - 1 + INDEX_LEVEL_OVERSCAN) / INDEX_LEVEL_PAGE_SIZE,
    );
    const center = (window.start + window.end) / 2;
    for (let page = first; page <= Math.min(last, lastPage); page += 1) {
      const distance = Math.abs(
        page * INDEX_LEVEL_PAGE_SIZE + INDEX_LEVEL_PAGE_SIZE / 2 - center,
      );
      pages.set(page, Math.min(pages.get(page) ?? distance, distance));
    }
  }
  if (pages.size === 0) pages.set(Math.min(0, lastPage), 0);
  return [...pages]
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, EPIC_INDEX_MAX_RANGES_PER_LEVEL)
    .map(([page]) => page)
    .sort((a, b) => a - b)
    .map((page) => ({
      start: page * INDEX_LEVEL_PAGE_SIZE,
      count: INDEX_LEVEL_PAGE_SIZE,
    }));
}

export function createArtifactIndexSession(
  options: ArtifactIndexSessionOptions,
): ArtifactIndexSession {
  const { epicId, readMarks, schedule, now } = options;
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
  const locates = new Map<
    string,
    {
      readonly requestId: string;
      readonly resolve: (outcome: IndexLocateOutcome) => void;
    }
  >();
  const purposeByRequest = new Map<string, string>();
  let nextRequestId = 0;
  let flushScheduled = false;
  let disposed = false;

  function update(
    transition: (state: ArtifactIndexState) => ArtifactIndexState,
  ): void {
    const current = store.getState();
    const next = transition(current);
    if (next !== current) store.setState(next, true);
  }

  const adapter: EpicIndexLaneAdapter = createEpicIndexLaneAdapter({
    epicId,
    streamClientFactory: options.streamClientFactory,
    readMarks: readMarks.forOpen,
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
      .filter(
        ([canonicalKey]) =>
          indexLevelOf(store.getState(), canonicalKey)?.coverage.state !==
          "refused",
      )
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

  function plannedPages(
    canonicalKey: string,
    level: LevelHolds,
  ): readonly EpicIndexRange[] {
    const total = indexLevelOf(store.getState(), canonicalKey)?.total ?? null;
    return planIndexLevelPages([...level.windows.values()], total);
  }

  /** Not covered any more; a refusal for read state stays stated. */
  function markUncovered(canonicalKey: string): void {
    update((state) =>
      indexLevelOf(state, canonicalKey)?.coverage.state === "refused"
        ? state
        : setIndexLevelCoverage(state, canonicalKey, { state: "uncovered" }),
    );
  }

  function flushLevels(): void {
    const admitted = admittedLevels();
    const unwatch: string[] = [];
    const watch: {
      levelId: string;
      key: EpicIndexLevelKey;
      ranges: readonly EpicIndexRange[];
    }[] = [];
    for (const [canonicalKey, level] of holds) {
      if (!admitted.has(canonicalKey)) {
        if (level.levelId !== null) {
          unwatch.push(level.levelId);
          levelKeyById.delete(level.levelId);
          level.levelId = null;
          level.sentRanges = [];
          markUncovered(canonicalKey);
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
      if (level.levelId === null) {
        nextLevelId += 1;
        level.levelId = `L${nextLevelId}`;
        levelKeyById.set(level.levelId, canonicalKey);
      }
      level.sentRanges = pages;
      level.dirty = false;
      watch.push({ levelId: level.levelId, key: level.key, ranges: pages });
    }
    for (const [levelId, canonicalKey] of [...levelKeyById]) {
      if (holds.has(canonicalKey)) continue;
      unwatch.push(levelId);
      levelKeyById.delete(levelId);
      markUncovered(canonicalKey);
    }
    if (unwatch.length > 0) adapter.unwatch(unwatch);
    if (watch.length === 0) return;
    for (const level of watch) {
      const canonicalKey = canonicalIndexLevelKey(level.key);
      update((state) =>
        setIndexLevelCoverage(
          ensureIndexLevel(state, level.key, now()),
          canonicalKey,
          { state: "covered" },
        ),
      );
    }
    const result = adapter.watch(watch);
    if (result.kind === "refused") {
      // The plan keeps the budgets, so a refusal here is a defect in it;
      // leave the levels uncovered rather than guess which to keep.
      for (const level of watch) {
        const canonicalKey = canonicalIndexLevelKey(level.key);
        const held = holds.get(canonicalKey);
        if (held !== undefined) {
          levelKeyById.delete(level.levelId);
          held.levelId = null;
          held.sentRanges = [];
        }
        update((state) =>
          setIndexLevelCoverage(state, canonicalKey, { state: "uncovered" }),
        );
      }
    }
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
      };
      holds.set(canonicalKey, level);
    }
    level.windows.set(token, null);
    update((state) => ensureIndexLevel(state, key, now()));
    scheduleFlush();
    let released = false;
    return {
      canonicalKey,
      setWindow(window) {
        if (released) return;
        const held = holds.get(canonicalKey);
        if (held === undefined) return;
        const previous = held.windows.get(token) ?? null;
        if (
          previous === window ||
          (previous !== null &&
            window !== null &&
            previous.start === window.start &&
            previous.end === window.end)
        ) {
          return;
        }
        held.windows.set(token, window);
        if (window !== null) held.shownAt = now();
        scheduleFlush();
      },
      release() {
        if (released) return;
        released = true;
        const held = holds.get(canonicalKey);
        if (held === undefined) return;
        held.windows.delete(token);
        if (held.windows.size === 0) holds.delete(canonicalKey);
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

  // ─── Lane events ────────────────────────────────────────────────────────

  function coveredRanges(canonicalKey: string): readonly EpicIndexRange[] {
    return holds.get(canonicalKey)?.sentRanges ?? [];
  }

  function onStanding(
    event: Extract<EpicIndexLaneEvent, { readonly kind: "standing" }>,
  ): void {
    const previous = store.getState();
    const wasWithheld = previous.standing?.state === "withheld";
    update((state) => {
      const voided =
        state.authorityEpoch !== null &&
        state.authorityEpoch !== event.authorityEpoch
          ? voidIndexForEpoch(state, event.authorityEpoch)
          : { ...state, authorityEpoch: event.authorityEpoch };
      return { ...voided, standing: event.readMarks };
    });
    readMarks.applyStanding(event.readMarks);
    if (wasWithheld && event.readMarks.state !== "withheld") {
      // Read state is back: cover the read-filtered levels still held.
      for (const [canonicalKey, level] of holds) {
        if (level.key.filter.read === "all") continue;
        update((state) =>
          setIndexLevelCoverage(state, canonicalKey, { state: "uncovered" }),
        );
        level.dirty = true;
      }
      scheduleFlush();
    }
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
    switch (event.kind) {
      case "range":
        update((state) =>
          applyIndexRange(
            state,
            canonicalKey,
            {
              start: event.range.start,
              count: event.range.count,
              revision: event.revision,
              total: event.total,
              rows: event.rows,
              readAt: now(),
            },
            coveredRanges(canonicalKey),
          ),
        );
        // A total learned for the first time can move the pages a window needs.
        scheduleFlush();
        return;
      case "range-unchanged":
        update((state) =>
          applyIndexRangeUnchanged(state, canonicalKey, {
            start: event.range.start,
            count: event.range.count,
            revision: event.revision,
            readAt: now(),
          }),
        );
        return;
      case "level-changed": {
        update((state) =>
          applyIndexLevelChanged(
            state,
            canonicalKey,
            event.revision,
            event.total,
          ),
        );
        const level = holds.get(canonicalKey);
        if (level === undefined) return;
        level.dirty = true;
        scheduleFlush();
        return;
      }
      case "level-uncovered": {
        const level = holds.get(canonicalKey);
        if (level !== undefined && level.levelId === event.levelId) {
          levelKeyById.delete(event.levelId);
          level.levelId = null;
          level.sentRanges = [];
        }
        update((state) =>
          setIndexLevelCoverage(
            state,
            canonicalKey,
            event.reason.reason === "readStateUnavailable"
              ? { state: "refused", reason: event.reason }
              : { state: "uncovered" },
          ),
        );
        return;
      }
    }
  }

  function handleEvent(event: EpicIndexLaneEvent): void {
    if (disposed) return;
    switch (event.kind) {
      case "status":
        update((state) =>
          state.connection === event.status.connection
            ? state
            : { ...state, connection: event.status.connection },
        );
        return;
      case "standing":
        onStanding(event);
        return;
      case "deletions-changed":
        update((state) => ({ ...state, deletionsRevision: event.revision }));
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
      case "locate-refused":
        settleLocate(event.requestId, {
          kind: "refused",
          reason: event.reason,
        });
        return;
      case "mark-refused":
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
    update((state) => evictIndexLevels(state, new Set(holds.keys())));
  }

  adapter.attach({ emit: handleEvent });

  return {
    epicId,
    store,
    holdLevel,
    acquirePin,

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

    markRead(artifactId, activity) {
      if (activity === null || disposed) return;
      const standing = adapter.readStanding();
      if (standing === null || standing.state === "withheld") return;
      if (!readMarks.record(standing.history, artifactId, activity)) return;
      adapter.markRead(artifactId, activity);
    },

    markAllRead() {
      if (disposed) return;
      adapter.markAllRead();
    },

    flush,

    dispose() {
      if (disposed) return;
      disposed = true;
      adapter.detach();
      for (const pending of locates.values()) {
        pending.resolve({ kind: "cancelled" });
      }
      locates.clear();
      purposeByRequest.clear();
    },
  };
}
