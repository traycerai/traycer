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
  EpicIndexArtifact,
  EpicIndexContent,
  EpicIndexDeletedArtifact,
  EpicIndexLevelKey,
  EpicIndexLevelRow,
  EpicIndexPinAnswer,
  EpicIndexPinGrade,
  EpicIndexPinnedRow,
  EpicIndexRevision,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";

/** Rows read for one range of a level. */
export interface HeldIndexRange {
  readonly start: number;
  readonly count: number;
  /** The revision these rows were read at. */
  readonly revision: EpicIndexRevision;
  /** The page request generation that answered this range. */
  readonly pageGeneration?: number;
  /** Total and leading folders read at this range's revision. */
  readonly total: number;
  readonly folders: number;
  readonly rows: readonly EpicIndexLevelRow[];
  /**
   * Whether these are the rows read for exactly this `start` and `count`,
   * kept whole since. Only such a range's revision is declared when it is
   * covered again; a range cut from another, by a read or an eviction, is
   * drawn but claims no revision on the wire.
   */
  readonly readWhole: boolean;
  /** When this range was last read, for evicting cached ranges. */
  readonly readAt: number;
  /**
   * The `indexConfirmations` the lane last answered these rows under, `null`
   * when the index was not confirmed then. A hold and its return can leave the
   * level's revision as it was, before the lane says what moved meanwhile.
   */
  readonly answeredUnder: number | null;
}

/**
 * Whether the lane covers a level now. A level that is not covered keeps the
 * rows it held, as a cache: they are drawn as stale and may be declared again.
 */
export type IndexLevelCoverage =
  | { readonly state: "covered" }
  | { readonly state: "uncovered"; readonly acquiring?: true };

export interface IndexLevel {
  readonly key: EpicIndexLevelKey;
  /**
   * The latest revision the lane stated for the level on this coverage of
   * it, `null` until it states one. Rows read at another revision are not
   * current: a level covered again, or a subscription that ended, confirms
   * nothing until the lane answers.
   */
  readonly revision: EpicIndexRevision | null;
  /** Revision whose coordinates account for this paged level's total. */
  readonly totalRevision?: string;
  readonly published?: number;
  /** Whether a cached total answers the latest requested view. */
  readonly totalsCurrent?: boolean;
  /** The latest total the lane stated, `null` before any. */
  readonly total: number | null;
  /** The number of leading folder rows at the latest stated total. */
  readonly folders: number | null;
  /** Held ranges, ascending by `start`, disjoint. */
  readonly ranges: readonly HeldIndexRange[];
  readonly coverage: IndexLevelCoverage;
  /**
   * When the level was last read, shown or released, for evicting cached
   * ranges.
   */
  readonly usedAt: number;
}

/** A received answer that can describe the artifact rather than say it is held. */
export type DrawnPinAnswer =
  | {
      readonly state: "live";
      readonly row: EpicIndexPinnedRow;
      /** Present only on an answer at the `content` grade. */
      readonly content: EpicIndexContent | null;
    }
  | {
      readonly state: "deleted";
      readonly marker: EpicIndexDeletedArtifact | null;
    }
  | { readonly state: "unknownId" };

/** A pin's receipt, including one that gives no evidence about the artifact. */
export type ArtifactPinAnswer = DrawnPinAnswer | { readonly state: "held" };

/** Content that carries references: `confirmed` or `local`. */
export type IndexPinContentWithRefs = Exclude<
  EpicIndexContent,
  { readonly coverage: "unavailable" }
>;

export interface IndexPin {
  /** Its first admission has not run yet, including before declaration. */
  readonly acquiring?: boolean;
  /** The grade held on the wire, `null` while the pin waits for budget. */
  readonly grade: EpicIndexPinGrade | null;
  /**
   * The answer this subscription gave, `null` until it answers. Content in
   * it is kept current only while `answeredGrade` is `content`.
   */
  readonly answer: ArtifactPinAnswer | null;
  /** The grade `answer` was given at. */
  readonly answeredGrade: EpicIndexPinGrade | null;
  /** The confirmation in which the lane gave `answer`, if it stood then. */
  readonly answeredUnder: number | null;
  /** The last drawable answer, kept while the pin waits or answers held. */
  readonly previous: DrawnPinAnswer | null;
  /** Deletion evidence survives a later live answer on this pin. */
  readonly lastDeletedAt?: number;
  /** The publication of the most recent named page deletion for this pin. */
  readonly lastDeletionPublication?: number;
  /**
   * The latest content with references the pin was answered at the
   * `content` grade, kept across a later `unavailable` until an answer with
   * references takes its place. A `deleted` or `unknownId` answer, an answer
   * for another incarnation of the id (another kind or creation time), a
   * drop to the `row` grade and a new authority epoch clear it.
   */
  readonly retainedContent: IndexPinContentWithRefs | null;
}

export interface ArtifactIndexState {
  readonly connection: StreamConnectionStatus;
  /** A page read was refused and will not retry without a new request. */
  readonly pageReadUnavailable?: boolean;
  readonly landingReadExhausted?: boolean;
  readonly authorityEpoch: string | null;
  /**
   * Whether the serving computer holds the task's index as confirmed, as the
   * live subscription's latest `standing` says; `false` between
   * subscriptions. While it is `false`, every `epic.index.*` question answers
   * `unavailable` `loading`, to be asked again once it is `true`, and a pin
   * not answered yet is waiting on the index, not on the lane.
   */
  readonly indexConfirmed: boolean;
  /**
   * Counts the times `indexConfirmed` turned true. An `epic.index.*` answer
   * belongs to one of them, under one authority epoch: a question is asked
   * afresh under each, and an `unavailable` answer is not asked again under
   * the one it came in.
   */
  readonly indexConfirmations: number;
  /**
   * Counts `deletionsChanged` frames: the Deleted list reads its pages again,
   * and drops any page still in flight, each time it moves. A count, not the
   * frame's token: a new subscription may lead with the same token, and the
   * list must still be read again.
   */
  readonly deletionsCue: number;
  /** By canonical level key ({@link canonicalIndexLevelKey}). */
  readonly levels: Readonly<Record<string, IndexLevel>>;
  /** By artifact id. */
  readonly pins: Readonly<Record<string, IndexPin>>;
}

export const INITIAL_ARTIFACT_INDEX_STATE: ArtifactIndexState = {
  connection: "connecting",
  authorityEpoch: null,
  indexConfirmed: false,
  indexConfirmations: 0,
  deletionsCue: 0,
  levels: {},
  pins: {},
};

/** Whether this connection can take or answer a landing read. */
export function indexCanAnswerLanding(state: ArtifactIndexState): boolean {
  return state.connection === "open" || state.connection === "connecting";
}

/**
 * One spelling per level key: a level is its position and its sort. Each
 * identifier stays its own JSON value, so no two keys share a spelling
 * whatever their ids and paths contain.
 */
export function canonicalIndexLevelKey(key: EpicIndexLevelKey): string {
  const { position, sort } = key;
  let where: readonly (string | null)[];
  switch (position.kind) {
    case "root":
      where = ["root"];
      break;
    case "artifact":
      where = ["artifact", position.artifactId];
      break;
    case "folder":
      where = [
        "folder",
        position.parent.kind === "root" ? null : position.parent.artifactId,
        position.path,
      ];
      break;
  }
  return JSON.stringify([where, sort.field, sort.direction]);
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

/** The receipt given under the index confirmation in force. */
export function currentIndexPinAnswer(
  state: ArtifactIndexState,
  pin: IndexPin | null,
): ArtifactPinAnswer | null {
  return state.indexConfirmed && pin?.answeredUnder === state.indexConfirmations
    ? pin.answer
    : null;
}

function withLevel(
  state: ArtifactIndexState,
  canonicalKey: string,
  level: IndexLevel,
): ArtifactIndexState {
  return { ...state, levels: { ...state.levels, [canonicalKey]: level } };
}

/** The rows the store holds: each held range's rows, and one per pin. */
export function indexHeldRowCount(state: ArtifactIndexState): number {
  let rows = Object.keys(state.pins).length;
  for (const level of Object.values(state.levels)) {
    for (const range of level.ranges) rows += range.rows.length;
  }
  return rows;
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
    folders: null,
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
  if (
    level.coverage.state === coverage.state &&
    (coverage.state === "covered" ||
      (level.coverage.state === "uncovered" &&
        level.coverage.acquiring === coverage.acquiring))
  )
    return state;
  // A level the lane stops covering is no longer kept current: its rows stay
  // to draw as stale and to declare again.
  return withLevel(state, canonicalKey, {
    ...level,
    coverage,
    revision: coverage.state === "covered" ? level.revision : null,
  });
}

/**
 * The lane covers the level afresh: the rows held stay to be drawn and
 * declared, and none is current until the lane states a revision.
 */
export function unconfirmIndexLevel(
  state: ArtifactIndexState,
  canonicalKey: string,
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null || level.revision === null) return state;
  return withLevel(state, canonicalKey, { ...level, revision: null });
}

/** One range as the lane read it. */
export interface IndexRangeRead {
  readonly start: number;
  readonly count: number;
  readonly revision: EpicIndexRevision;
  readonly total: number;
  readonly folders: number;
  readonly rows: readonly EpicIndexLevelRow[];
  readonly readAt: number;
}

/** The confirmation an answer arriving now belongs to. */
function presentConfirmation(state: ArtifactIndexState): number | null {
  return state.indexConfirmed ? state.indexConfirmations : null;
}

/** What of a held range lies outside `[start, end)`: none, one or two ranges at its revision. */
function heldOutside(
  range: HeldIndexRange,
  start: number,
  end: number,
): HeldIndexRange[] {
  const rangeEnd = range.start + range.count;
  if (rangeEnd <= start || range.start >= end) return [range];
  const part = (from: number, to: number): HeldIndexRange[] => {
    const rows = range.rows.slice(from - range.start, to - range.start);
    return rows.length === 0
      ? []
      : [{ ...range, start: from, count: to - from, rows, readWhole: false }];
  };
  return [
    ...(range.start < start ? part(range.start, start) : []),
    ...(rangeEnd > end ? part(end, rangeEnd) : []),
  ];
}

/**
 * A range read: its rows replace whatever the level held over the same
 * offsets, and the level takes the revision and total it was read at. Rows a
 * held range has outside the read stay, at their own revision.
 */
export function applyIndexRange(
  state: ArtifactIndexState,
  canonicalKey: string,
  read: IndexRangeRead,
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  const end = read.start + read.count;
  const kept = level.ranges.flatMap((range) =>
    heldOutside(range, read.start, end),
  );
  const ranges = [
    ...kept,
    {
      start: read.start,
      count: read.count,
      revision: read.revision,
      total: read.total,
      folders: read.folders,
      rows: read.rows,
      readAt: read.readAt,
      readWhole: true,
      answeredUnder: presentConfirmation(state),
    },
  ].sort((a, b) => a.start - b.start);
  return withLevel(state, canonicalKey, {
    ...level,
    revision: read.revision,
    total: read.total,
    folders: read.folders,
    ranges,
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
  const range = level.ranges.find(
    (held) =>
      held.start === confirmed.start &&
      held.count === confirmed.count &&
      held.revision === revision,
  );
  if (range === undefined) return state;
  return withLevel(state, canonicalKey, {
    ...level,
    revision,
    total: range.total,
    folders: range.folders,
    ranges: level.ranges.map((held) =>
      held === range
        ? { ...held, readAt, answeredUnder: presentConfirmation(state) }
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
  counts: { readonly total: number; readonly folders: number },
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  return withLevel(state, canonicalKey, { ...level, revision, ...counts });
}

/**
 * The revision the rows read for exactly this `start` and `count`, and kept
 * whole since, were read at, whether or not it is the level's latest:
 * declared with the range, it lets the lane answer `rangeUnchanged` when they
 * still are the rows there. A range cut from another declares none.
 */
export function heldRangeRevision(
  level: IndexLevel,
  range: { readonly start: number; readonly count: number },
): EpicIndexRevision | null {
  const held = level.ranges.find(
    (candidate) =>
      candidate.readWhole &&
      candidate.start === range.start &&
      candidate.count === range.count,
  );
  return held?.revision ?? null;
}

/** Whether a held range is read at the revision the lane last confirmed. */
export function isHeldRangeCurrent(
  level: IndexLevel,
  range: HeldIndexRange,
): boolean {
  return range.revision === level.revision;
}

/** Artifact rows answered at the latest revision in the present confirmation. */
export function* confirmedLevelArtifacts(
  state: ArtifactIndexState,
): Generator<EpicIndexArtifact> {
  const confirmation = presentConfirmation(state);
  if (confirmation === null) return;
  for (const level of Object.values(state.levels)) {
    for (const range of level.ranges) {
      if (
        range.answeredUnder !== confirmation ||
        !isHeldRangeCurrent(level, range)
      )
        continue;
      for (const row of range.rows) {
        if (row.row === "artifact") yield row.artifact;
      }
    }
  }
}

/** The first level answer for an artifact in the present confirmation. */
export function confirmedLevelArtifact(
  state: ArtifactIndexState,
  artifactId: string,
): EpicIndexArtifact | null {
  for (const artifact of confirmedLevelArtifacts(state)) {
    if (artifact.id === artifactId) return artifact;
  }
  return null;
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
 * A new authority epoch voids everything held from the lane: what the old
 * authority served is not readable under the new one, so levels keep only
 * their keys and coverage, and pins only their grades. The lane follows with
 * fresh content for every covered range, a fresh answer for every pin and a
 * `deletionsChanged`.
 */
export function voidIndexForEpoch(
  state: ArtifactIndexState,
  authorityEpoch: string,
): ArtifactIndexState {
  return {
    ...state,
    authorityEpoch,
    levels: Object.fromEntries(
      Object.entries(state.levels).map(
        ([canonicalKey, level]): [string, IndexLevel] => [
          canonicalKey,
          { ...level, revision: null, total: null, folders: null, ranges: [] },
        ],
      ),
    ),
    pins: Object.fromEntries(
      Object.entries(state.pins).map(
        ([artifactId, pin]): [string, IndexPin] => [
          artifactId,
          {
            grade: pin.grade,
            answer: null,
            answeredGrade: null,
            answeredUnder: null,
            previous: null,
            retainedContent: null,
          },
        ],
      ),
    ),
  };
}

/**
 * The subscription that answered ended: nothing it answered is confirmed,
 * and the index is not held as confirmed until the next one says so. Rows
 * stay held, to draw and to declare again; every pin waits for the next
 * subscription's answer, with its last one as `previous`.
 */
export function unconfirmIndex(state: ArtifactIndexState): ArtifactIndexState {
  return {
    ...state,
    indexConfirmed: false,
    levels: Object.fromEntries(
      Object.entries(state.levels).map(
        ([canonicalKey, level]): [string, IndexLevel] => [
          canonicalKey,
          level.revision === null ? level : { ...level, revision: null },
        ],
      ),
    ),
    pins: Object.fromEntries(
      Object.entries(state.pins).map(
        ([artifactId, pin]): [string, IndexPin] => [
          artifactId,
          pin.answer === null
            ? pin
            : {
                ...pin,
                answer: null,
                answeredGrade: null,
                answeredUnder: null,
              },
        ],
      ),
    ),
  };
}

/** Offsets of a level, end exclusive. */
export interface IndexSpan {
  readonly start: number;
  readonly end: number;
}

/** What the cache bound keeps of one level a reader holds. */
export interface IndexLevelProtection {
  /**
   * Spans whose ranges are kept whole: the ranges the lane covers on the
   * level now and the windows its readers draw.
   */
  readonly spans: readonly IndexSpan[];
  /**
   * Offsets whose rows are kept alone, ascending: rows a reader places other
   * levels under. The range holding one can go; the row stays.
   */
  readonly anchors: readonly number[];
}

/** For every level a reader holds, what the cache bound keeps. A level with no entry is held by no reader. */
export type IndexCacheProtection = ReadonlyMap<string, IndexLevelProtection>;

export interface BoundedIndexState {
  readonly state: ArtifactIndexState;
  /** Rows the store holds outside the protection, after the bound. */
  readonly cachedRows: number;
}

/** Whether a range overlaps a protected span, which keeps it whole. */
function overlapsProtectedSpan(
  range: HeldIndexRange,
  protection: IndexLevelProtection | undefined,
): boolean {
  return (
    protection?.spans.some(
      (span) =>
        range.start < span.end && span.start < range.start + range.count,
    ) === true
  );
}

const NO_ANCHORS: readonly number[] = [];

/** The first index of ascending `sorted` holding `value` or more. */
function lowerBound(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sorted[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The anchors among a range's rows, ascending. */
function anchorsIn(
  range: HeldIndexRange,
  protection: IndexLevelProtection | undefined,
): readonly number[] {
  const anchors = protection?.anchors ?? NO_ANCHORS;
  if (anchors.length === 0) return NO_ANCHORS;
  const first = lowerBound(anchors, range.start);
  const last = lowerBound(anchors, range.start + range.rows.length);
  return first === last ? NO_ANCHORS : anchors.slice(first, last);
}

/** What evicting `range` frees while `anchors` of its rows stay, each as a range of one row. */
export type IndexRangeEvictedBytes = (
  range: HeldIndexRange,
  anchors: readonly number[],
) => number;

/** What of a held range the cache bound may evict. */
export interface IndexRangeCache {
  /** Its rows less its anchors. */
  readonly rows: number;
  /** The offsets of its anchors, which stay as ranges of one row each. */
  readonly anchors: readonly number[];
  /** What evicting it frees. */
  readonly bytes: number;
}

/**
 * What the cache bound may evict of `range`, `null` where it keeps the range
 * whole: a range that overlaps a protected span, or one whose anchors, each
 * kept as a range of its own, would hold as much as the range does.
 */
export function indexRangeCache(
  range: HeldIndexRange,
  protection: IndexLevelProtection | undefined,
  evictedBytes: IndexRangeEvictedBytes,
): IndexRangeCache | null {
  if (range.rows.length === 0 || overlapsProtectedSpan(range, protection)) {
    return null;
  }
  const anchors = anchorsIn(range, protection);
  if (anchors.length === range.rows.length) return null;
  const bytes = evictedBytes(range, anchors);
  if (bytes <= 0) return null;
  return { rows: range.rows.length - anchors.length, anchors, bytes };
}

/** Rows `level` holds outside `protection`. */
export function indexLevelCachedRows(
  level: IndexLevel | null,
  protection: IndexLevelProtection | undefined,
  evictedBytes: IndexRangeEvictedBytes,
): number {
  let rows = 0;
  for (const range of level?.ranges ?? []) {
    rows += indexRangeCache(range, protection, evictedBytes)?.rows ?? 0;
  }
  return rows;
}

/** What is left of an evicted range: a one-row range for each of its anchors. */
function anchorRanges(
  range: HeldIndexRange,
  anchors: readonly number[],
): HeldIndexRange[] {
  return anchors.map((offset) => ({
    ...range,
    start: offset,
    count: 1,
    rows: [range.rows[offset - range.start]],
    readWhole: false,
  }));
}

/**
 * When a level's cached ranges were last of use: a level a reader holds is in
 * use now, and any other since it was last read or released.
 */
function cacheRecency(
  level: IndexLevel,
  protection: IndexLevelProtection | undefined,
): number {
  return protection === undefined ? level.usedAt : Number.POSITIVE_INFINITY;
}

/**
 * Whether the store holds anything `boundIndexCache` removes whatever the
 * count: a range with no rows outside the protection, or a level no reader
 * holds with no rows.
 */
function holdsEmptyCache(
  state: ArtifactIndexState,
  protection: IndexCacheProtection,
): boolean {
  return Object.entries(state.levels).some(([canonicalKey, level]) => {
    const kept = protection.get(canonicalKey);
    if (kept === undefined && level.ranges.length === 0) return true;
    return level.ranges.some(
      (range) => range.rows.length === 0 && !overlapsProtectedSpan(range, kept),
    );
  });
}

/** How far {@link boundIndexCache} trims the store's cache. */
export interface IndexCacheTarget {
  /** The most rows of cache the store keeps. */
  readonly maxCachedRows: number;
  /** Bytes of cache to free beyond that, for memory pressure; 0 for none. */
  readonly shedBytes: number;
  /** What evicting a range frees: the measure of what is cache at all. */
  readonly evictedBytes: IndexRangeEvictedBytes;
}

/**
 * Bound the rows the store holds as a cache to `target.maxCachedRows`, and
 * free `target.shedBytes` of cache beyond it.
 *
 * What a range holds is cache as {@link indexRangeCache} says. Past the
 * bound, the ranges of the level used least recently go first, the range read
 * least recently first within it, a whole range at a time but for its
 * anchors, which stay as ranges of one row. A level a reader holds is in use,
 * so its cached ranges go last. A range with no rows outside the protection
 * goes whatever the count, and so does a level no reader holds once it has no
 * rows.
 */
export function boundIndexCache(
  state: ArtifactIndexState,
  protection: IndexCacheProtection,
  target: IndexCacheTarget,
): BoundedIndexState {
  let cachedRows = 0;
  for (const [canonicalKey, level] of Object.entries(state.levels)) {
    cachedRows += indexLevelCachedRows(
      level,
      protection.get(canonicalKey),
      target.evictedBytes,
    );
  }
  let bytesToShed = target.shedBytes;
  const overBound = cachedRows > target.maxCachedRows || bytesToShed > 0;
  if (!overBound && !holdsEmptyCache(state, protection)) {
    return { state, cachedRows };
  }
  const evicted = new Map<HeldIndexRange, readonly number[]>();
  if (overBound) {
    const order = evictionOrder(state, protection, target.evictedBytes);
    for (const { range, cache } of order) {
      if (cachedRows <= target.maxCachedRows && bytesToShed <= 0) break;
      evicted.set(range, cache.anchors);
      cachedRows -= cache.rows;
      bytesToShed -= cache.bytes;
    }
  }
  const levels = Object.entries(state.levels).flatMap(
    ([canonicalKey, level]): [string, IndexLevel][] => {
      const kept = protection.get(canonicalKey);
      const ranges = level.ranges.flatMap((range) => {
        const anchors = evicted.get(range);
        if (anchors !== undefined) return anchorRanges(range, anchors);
        return range.rows.length > 0 || overlapsProtectedSpan(range, kept)
          ? [range]
          : [];
      });
      if (ranges.length === 0 && kept === undefined) return [];
      const unchanged =
        ranges.length === level.ranges.length &&
        ranges.every((range, index) => range === level.ranges[index]);
      return [[canonicalKey, unchanged ? level : { ...level, ranges }]];
    },
  );
  return {
    state: { ...state, levels: Object.fromEntries(levels) },
    cachedRows,
  };
}

/** The cached ranges, with what of each the bound may evict, in the order it evicts them. */
function evictionOrder(
  state: ArtifactIndexState,
  protection: IndexCacheProtection,
  evictedBytes: IndexRangeEvictedBytes,
): { readonly range: HeldIndexRange; readonly cache: IndexRangeCache }[] {
  return Object.entries(state.levels)
    .flatMap(([canonicalKey, level]) => {
      const kept = protection.get(canonicalKey);
      const recency = cacheRecency(level, kept);
      return level.ranges.flatMap((range) => {
        const cache = indexRangeCache(range, kept, evictedBytes);
        return cache === null ? [] : [{ range, cache, recency }];
      });
    })
    .sort((a, b) => a.recency - b.recency || a.range.readAt - b.range.readAt)
    .map(({ range, cache }) => ({ range, cache }));
}

/** The level's last reader let it go: its rows are cache from now. */
export function releaseIndexLevel(
  state: ArtifactIndexState,
  canonicalKey: string,
  releasedAt: number,
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null) return state;
  return withLevel(state, canonicalKey, { ...level, usedAt: releasedAt });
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
    case "held":
      return answer;
  }
}

/** `answer` as a row-grade answer: its content, if any, dropped. */
export function withoutAnswerContent(answer: DrawnPinAnswer): DrawnPinAnswer {
  return answer.state === "live" && answer.content !== null
    ? { ...answer, content: null }
    : answer;
}

/**
 * The pin as a row-grade answer: once the wire stops holding the id at the
 * content grade, the content it answered is no longer kept current, and none
 * of it is kept to draw.
 */
function withoutContent(pin: IndexPin): IndexPin {
  return {
    ...pin,
    answer:
      pin.answer?.state === "live"
        ? withoutAnswerContent(pin.answer)
        : pin.answer,
    answeredGrade: pin.answeredGrade === null ? null : "row",
    previous: pin.previous === null ? null : withoutAnswerContent(pin.previous),
    retainedContent: null,
  };
}

/** A pin the session holds, at `grade` on the wire or waiting for budget. */
export function setIndexPinGrade(
  state: ArtifactIndexState,
  artifactId: string,
  grade: EpicIndexPinGrade | null,
  previous: DrawnPinAnswer | null,
): ArtifactIndexState {
  const pin = indexPinOf(state, artifactId);
  if (pin !== null && pin.grade === grade && !pin.acquiring) return state;
  let next: IndexPin;
  if (pin === null) {
    next = {
      grade,
      answer: null,
      answeredGrade: null,
      answeredUnder: null,
      previous,
      retainedContent: null,
    };
  } else {
    next =
      grade === "content"
        ? { ...pin, grade }
        : withoutContent({ ...pin, grade });
  }
  if (pin?.acquiring) next = { ...next, acquiring: false };
  return { ...state, pins: { ...state.pins, [artifactId]: next } };
}

export function beginIndexPin(
  state: ArtifactIndexState,
  artifactId: string,
  previous: DrawnPinAnswer | null,
) {
  if (indexPinOf(state, artifactId) !== null) return state;
  const next = setIndexPinGrade(state, artifactId, null, previous);
  return {
    ...next,
    pins: {
      ...next.pins,
      [artifactId]: { ...next.pins[artifactId], acquiring: true },
    },
  };
}

/** Whether `a` and `b` are rows of one incarnation of their id. */
function sameIncarnation(
  a: EpicIndexPinnedRow,
  b: EpicIndexPinnedRow,
): boolean {
  return (
    a.artifact.kind === b.artifact.kind &&
    a.artifact.createdAt === b.artifact.createdAt
  );
}

/** The content a pin keeps once `answer` arrives at `grade`. */
function retainedContentAfter(
  pin: IndexPin,
  answer: ArtifactPinAnswer,
  grade: EpicIndexPinGrade,
): IndexPinContentWithRefs | null {
  if (answer.state === "held") return pin.retainedContent;
  // `deleted` and `unknownId` end what was shown.
  if (answer.state !== "live") return null;
  const { content } = answer;
  if (
    grade === "content" &&
    content !== null &&
    content.coverage !== "unavailable"
  )
    return content;
  // An answer without references keeps what this incarnation of the id was
  // last answered with; another incarnation's content is not its own. The
  // last answer is the one that content came with, or a later one for the
  // same incarnation.
  const last = pin.previous;
  if (last?.state === "live" && !sameIncarnation(last.row, answer.row))
    return null;
  return pin.retainedContent;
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
  const lastDeletedAt =
    answer.state === "deleted" ? answer.marker.deletedAt : pin.lastDeletedAt;
  return {
    ...state,
    pins: {
      ...state.pins,
      [artifactId]: {
        grade: pin.grade,
        answer: mapped,
        answeredGrade: grade,
        answeredUnder: presentConfirmation(state),
        previous: mapped.state === "held" ? pin.previous : mapped,
        ...(lastDeletedAt === undefined ? {} : { lastDeletedAt }),
        retainedContent: retainedContentAfter(pin, mapped, grade),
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
        answeredUnder: null,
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
