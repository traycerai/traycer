/**
 * The app's sparse view of one task's artifact index, as the index lane
 * (`epic.index.subscribe`) served it: the levels it has read, by level key,
 * with the ranges it holds and their revisions, and the artifacts it has
 * pinned, each with its answer.
 *
 * Nothing here is the whole index, and nothing may be read as if it were. A
 * row missing from a held range, a level not held, or a pin not answered yet
 * says nothing about whether an artifact exists: only a pin's `deleted` or
 * `unknownId` answer does. There is deliberately no selector that returns
 * "every artifact loaded".
 *
 * This module holds the state and the pure transitions; the session
 * (`artifact-index-session.ts`) decides what to cover and applies the lane's
 * events through these transitions.
 */
import type {
  EpicIndexContent,
  EpicIndexDeletedArtifact,
  EpicIndexLevelKey,
  EpicIndexLevelRow,
  EpicIndexPinAnswer,
  EpicIndexPinGrade,
  EpicIndexPinnedRow,
  EpicIndexReadStanding,
  EpicIndexRevision,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { EpicIndexRefusalReason } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";

/** Rows read for one range of a level. */
export interface HeldIndexRange {
  readonly start: number;
  readonly count: number;
  /**
   * The revision these rows were read at, or `null` once a new authority
   * epoch voided them: still drawn while fresh rows are on their way, never
   * declared as held.
   */
  readonly revision: EpicIndexRevision | null;
  readonly rows: readonly EpicIndexLevelRow[];
  /** When this range was last read, for evicting cached ranges. */
  readonly readAt: number;
}

/**
 * Whether the lane covers a level now. A level that is not covered keeps the
 * rows it held, as a cache: they are drawn as stale and may be declared again.
 */
export type IndexLevelCoverage =
  | { readonly state: "covered" }
  | { readonly state: "uncovered" }
  | { readonly state: "refused"; readonly reason: EpicIndexRefusalReason };

export interface IndexLevel {
  readonly key: EpicIndexLevelKey;
  /** The latest revision the lane stated for the level, `null` before any. */
  readonly revision: EpicIndexRevision | null;
  /** The latest total the lane stated, `null` before any. */
  readonly total: number | null;
  /** Held ranges, ascending by `start`, disjoint. */
  readonly ranges: readonly HeldIndexRange[];
  readonly coverage: IndexLevelCoverage;
  /** When the level was last read or shown, for evicting cached levels. */
  readonly usedAt: number;
}

/** A pin's answer, as the lane gave it. */
export type ArtifactPinAnswer =
  | {
      readonly state: "live";
      readonly row: EpicIndexPinnedRow;
      /** Present only on an answer at the `content` grade. */
      readonly content: EpicIndexContent | null;
    }
  | { readonly state: "deleted"; readonly marker: EpicIndexDeletedArtifact }
  | { readonly state: "unknownId" };

export interface IndexPin {
  /** The grade held on the wire, `null` while the pin waits for budget. */
  readonly grade: EpicIndexPinGrade | null;
  /** The answer at the current grade, `null` until the lane answers it. */
  readonly answer: ArtifactPinAnswer | null;
  /** The grade `answer` was given at. */
  readonly answeredGrade: EpicIndexPinGrade | null;
  /** The last answer this device heard for the id, for drawing while it waits. */
  readonly previous: ArtifactPinAnswer | null;
}

export interface ArtifactIndexState {
  readonly connection: StreamConnectionStatus;
  readonly authorityEpoch: string | null;
  readonly standing: EpicIndexReadStanding | null;
  /** The latest `deletionsChanged` revision: the Deleted list's refetch cue. */
  readonly deletionsRevision: string | null;
  /** By canonical level key ({@link canonicalIndexLevelKey}). */
  readonly levels: Readonly<Record<string, IndexLevel>>;
  /** By artifact id. */
  readonly pins: Readonly<Record<string, IndexPin>>;
}

export const INITIAL_ARTIFACT_INDEX_STATE: ArtifactIndexState = {
  connection: "connecting",
  authorityEpoch: null,
  standing: null,
  deletionsRevision: null,
  levels: {},
  pins: {},
};

/** Cached ranges a level keeps beside the ones it covers. */
const MAX_CACHED_RANGES_PER_LEVEL = 4;
/** Levels the store keeps, covered or cached. */
const MAX_HELD_LEVELS = 160;

/**
 * One spelling per level key. The contract sends sets strictly ascending, so
 * a key built by the app already has one spelling; this only orders the
 * object's members.
 */
export function canonicalIndexLevelKey(key: EpicIndexLevelKey): string {
  const { position, sort, filter } = key;
  let where: string;
  switch (position.kind) {
    case "root":
      where = "root";
      break;
    case "artifact":
      where = `artifact:${position.artifactId}`;
      break;
    case "folder":
      where = `folder:${
        position.parent.kind === "root"
          ? "root"
          : `artifact:${position.parent.artifactId}`
      }:${position.path}`;
      break;
  }
  return JSON.stringify([
    where,
    sort.field,
    sort.direction,
    filter.statuses,
    filter.kinds,
    filter.read,
  ]);
}

/** The level the store holds for a canonical key, if any. */
export function indexLevelOf(
  state: ArtifactIndexState,
  canonicalKey: string,
): IndexLevel | null {
  return Object.hasOwn(state.levels, canonicalKey)
    ? state.levels[canonicalKey]
    : null;
}

function withLevel(
  state: ArtifactIndexState,
  canonicalKey: string,
  level: IndexLevel,
): ArtifactIndexState {
  return { ...state, levels: { ...state.levels, [canonicalKey]: level } };
}

/** The pin the store holds for an artifact, if any. */
export function indexPinOf(
  state: ArtifactIndexState,
  artifactId: string,
): IndexPin | null {
  return Object.hasOwn(state.pins, artifactId) ? state.pins[artifactId] : null;
}

/** A level the store holds, created uncovered and empty when it holds none. */
export function ensureIndexLevel(
  state: ArtifactIndexState,
  key: EpicIndexLevelKey,
  now: number,
): ArtifactIndexState {
  const canonicalKey = canonicalIndexLevelKey(key);
  const existing = indexLevelOf(state, canonicalKey);
  if (existing !== null) {
    return withLevel(state, canonicalKey, { ...existing, usedAt: now });
  }
  return withLevel(state, canonicalKey, {
    key,
    revision: null,
    total: null,
    ranges: [],
    coverage: { state: "uncovered" },
    usedAt: now,
  });
}

export function setIndexLevelCoverage(
  state: ArtifactIndexState,
  canonicalKey: string,
  coverage: IndexLevelCoverage,
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  return withLevel(state, canonicalKey, { ...level, coverage });
}

/**
 * Keep the ranges the lane covers, and at most
 * {@link MAX_CACHED_RANGES_PER_LEVEL} others, the most recently read.
 */
function boundRanges(
  ranges: readonly HeldIndexRange[],
  covered: readonly { readonly start: number; readonly count: number }[],
): readonly HeldIndexRange[] {
  const isCovered = (range: HeldIndexRange): boolean =>
    covered.some(
      (held) => held.start === range.start && held.count === range.count,
    );
  const cached = ranges.filter((range) => !isCovered(range));
  if (cached.length <= MAX_CACHED_RANGES_PER_LEVEL) return ranges;
  const keep = new Set(
    cached
      .toSorted((a, b) => b.readAt - a.readAt)
      .slice(0, MAX_CACHED_RANGES_PER_LEVEL),
  );
  return ranges.filter((range) => isCovered(range) || keep.has(range));
}

/**
 * A range read: its rows replace whatever the level held over the same
 * offsets, and the level takes the revision and total it was read at.
 */
export function applyIndexRange(
  state: ArtifactIndexState,
  canonicalKey: string,
  read: {
    readonly start: number;
    readonly count: number;
    readonly revision: EpicIndexRevision;
    readonly total: number;
    readonly rows: readonly EpicIndexLevelRow[];
    readonly readAt: number;
  },
  covered: readonly { readonly start: number; readonly count: number }[],
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  const end = read.start + read.count;
  const kept = level.ranges.filter(
    (range) => range.start + range.count <= read.start || range.start >= end,
  );
  const ranges = [
    ...kept,
    {
      start: read.start,
      count: read.count,
      revision: read.revision,
      rows: read.rows,
      readAt: read.readAt,
    },
  ].sort((a, b) => a.start - b.start);
  return withLevel(state, canonicalKey, {
    ...level,
    revision: read.revision,
    total: read.total,
    ranges: boundRanges(ranges, covered),
    usedAt: read.readAt,
  });
}

/** The lane confirmed the rows held for a range are current at `revision`. */
export function applyIndexRangeUnchanged(
  state: ArtifactIndexState,
  canonicalKey: string,
  confirmed: {
    readonly start: number;
    readonly count: number;
    readonly revision: EpicIndexRevision;
    readonly readAt: number;
  },
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  const { revision, readAt } = confirmed;
  return withLevel(state, canonicalKey, {
    ...level,
    revision,
    ranges: level.ranges.map((held) =>
      held.start === confirmed.start && held.count === confirmed.count
        ? { ...held, revision, readAt }
        : held,
    ),
    usedAt: readAt,
  });
}

/**
 * The level moved to a new revision. Every range held at another revision is
 * stale from here; the session reads them again.
 */
export function applyIndexLevelChanged(
  state: ArtifactIndexState,
  canonicalKey: string,
  revision: EpicIndexRevision,
  total: number,
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  return withLevel(state, canonicalKey, { ...level, revision, total });
}

/** The rows of a held range, if it is current at the level's revision. */
export function heldRangeRevision(
  level: IndexLevel,
  range: { readonly start: number; readonly count: number },
): EpicIndexRevision | null {
  const held = level.ranges.find(
    (candidate) =>
      candidate.start === range.start && candidate.count === range.count,
  );
  return held?.revision ?? null;
}

/** Whether a held range is read at the level's latest revision. */
export function isHeldRangeCurrent(
  level: IndexLevel,
  range: HeldIndexRange,
): boolean {
  return range.revision !== null && range.revision === level.revision;
}

/** One row of a level by offset, from whichever held range has it. */
export interface IndexLevelRowAt {
  readonly row: EpicIndexLevelRow;
  /** Read at the level's latest revision; `false` while a re-read is due. */
  readonly current: boolean;
}

export function indexLevelRowAt(
  level: IndexLevel,
  offset: number,
): IndexLevelRowAt | null {
  for (const range of level.ranges) {
    if (offset < range.start) return null;
    const index = offset - range.start;
    if (index < range.rows.length) {
      return {
        row: range.rows[index],
        current: isHeldRangeCurrent(level, range),
      };
    }
  }
  return null;
}

/**
 * A new authority epoch voids everything held from the lane: rows stay drawn
 * as stale until fresh ones arrive but are never declared as held again, and
 * every pin waits for its fresh answer.
 */
export function voidIndexForEpoch(
  state: ArtifactIndexState,
  authorityEpoch: string,
): ArtifactIndexState {
  const levels: Record<string, IndexLevel> = {};
  for (const [canonicalKey, level] of Object.entries(state.levels)) {
    levels[canonicalKey] = {
      ...level,
      revision: null,
      ranges: level.ranges.map((range) => ({ ...range, revision: null })),
    };
  }
  const pins: Record<string, IndexPin> = {};
  for (const [artifactId, pin] of Object.entries(state.pins)) {
    pins[artifactId] = {
      ...pin,
      answer: null,
      answeredGrade: null,
      previous: pin.answer ?? pin.previous,
    };
  }
  return { ...state, authorityEpoch, levels, pins };
}

/** Evict cached levels the session no longer holds, least recently used first. */
export function evictIndexLevels(
  state: ArtifactIndexState,
  held: ReadonlySet<string>,
): ArtifactIndexState {
  const entries = Object.entries(state.levels);
  if (entries.length <= MAX_HELD_LEVELS) return state;
  const evictable = entries
    .filter(([canonicalKey]) => !held.has(canonicalKey))
    .sort(([, a], [, b]) => a.usedAt - b.usedAt);
  const drop = new Set(
    evictable
      .slice(0, entries.length - MAX_HELD_LEVELS)
      .map(([canonicalKey]) => canonicalKey),
  );
  if (drop.size === 0) return state;
  return {
    ...state,
    levels: Object.fromEntries(
      entries.filter(([canonicalKey]) => !drop.has(canonicalKey)),
    ),
  };
}

function answerOf(
  answer: EpicIndexPinAnswer,
  grade: EpicIndexPinGrade,
): ArtifactPinAnswer {
  switch (answer.state) {
    case "live":
      return {
        state: "live",
        row: answer.row,
        content: grade === "content" ? (answer.content ?? null) : null,
      };
    case "deleted":
      return { state: "deleted", marker: answer.marker };
    case "unknownId":
      return { state: "unknownId" };
  }
}

/** A pin the session holds, at `grade` on the wire or waiting for budget. */
export function setIndexPinGrade(
  state: ArtifactIndexState,
  artifactId: string,
  grade: EpicIndexPinGrade | null,
  previous: ArtifactPinAnswer | null,
): ArtifactIndexState {
  const pin = indexPinOf(state, artifactId);
  if (pin !== null && pin.grade === grade) return state;
  const next: IndexPin =
    pin === null
      ? { grade, answer: null, answeredGrade: null, previous }
      : { ...pin, grade };
  return { ...state, pins: { ...state.pins, [artifactId]: next } };
}

export function applyIndexPinAnswer(
  state: ArtifactIndexState,
  artifactId: string,
  grade: EpicIndexPinGrade,
  answer: EpicIndexPinAnswer,
): ArtifactIndexState {
  const pin = indexPinOf(state, artifactId);
  if (pin === null) return state;
  const mapped = answerOf(answer, grade);
  return {
    ...state,
    pins: {
      ...state.pins,
      [artifactId]: {
        grade: pin.grade,
        answer: mapped,
        answeredGrade: grade,
        previous: mapped,
      },
    },
  };
}

/** The pin left the wire with no answer pending: a refusal or a re-plan. */
export function clearIndexPinAnswer(
  state: ArtifactIndexState,
  artifactId: string,
): ArtifactIndexState {
  const pin = indexPinOf(state, artifactId);
  if (pin === null) return state;
  return {
    ...state,
    pins: {
      ...state.pins,
      [artifactId]: {
        ...pin,
        grade: null,
        answer: null,
        answeredGrade: null,
        previous: pin.answer ?? pin.previous,
      },
    },
  };
}

export function removeIndexPin(
  state: ArtifactIndexState,
  artifactId: string,
): ArtifactIndexState {
  if (indexPinOf(state, artifactId) === null) return state;
  const pins = { ...state.pins };
  delete pins[artifactId];
  return { ...state, pins };
}
