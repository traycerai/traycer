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
  EpicIndexActivity,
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
  /** The revision these rows were read at, declared when the range is covered again. */
  readonly revision: EpicIndexRevision;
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
  /**
   * The latest revision the lane stated for the level on this coverage of
   * it, `null` until it states one. Rows read at another revision are not
   * current: a level covered again, or a subscription that ended, confirms
   * nothing until the lane answers.
   */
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

/** Content that carries references: `confirmed` or `local`. */
export type IndexPinContentWithRefs = Exclude<
  EpicIndexContent,
  { readonly coverage: "unavailable" }
>;

/**
 * What a reader saw of an artifact's activity: the value, and the read-mark
 * history it belongs to. A read is marked at exactly this, never at whatever
 * the artifact's activity is by the time the mark is made.
 */
export interface ArtifactReadToken {
  readonly history: string;
  readonly activity: EpicIndexActivity;
}

/**
 * What a reader marks read once it shows an answer's row or content: its
 * activity in the history in force when it arrived. `null` when either is
 * missing.
 */
export function pinReadToken(
  answeredUnder: string | null,
  activity: EpicIndexActivity | null,
): ArtifactReadToken | null {
  return answeredUnder === null || activity === null
    ? null
    : { history: answeredUnder, activity };
}

/**
 * Content with references a pin was answered at the `content` grade, kept
 * for a content holder to draw while a later answer has none, with what to
 * mark read once it is drawn: the activity of the answer that carried it,
 * never a later one's.
 */
export interface RetainedPinContent {
  readonly content: IndexPinContentWithRefs;
  readonly readToken: ArtifactReadToken | null;
}

export interface IndexPin {
  /** The grade held on the wire, `null` while the pin waits for budget. */
  readonly grade: EpicIndexPinGrade | null;
  /**
   * The answer this subscription gave, `null` until it answers. Content in
   * it is kept current only while `answeredGrade` is `content`.
   */
  readonly answer: ArtifactPinAnswer | null;
  /** The grade `answer` was given at. */
  readonly answeredGrade: EpicIndexPinGrade | null;
  /**
   * The read-mark history in force when `answer` arrived, `null` when none
   * was: an activity in it compares only within that history.
   */
  readonly answeredUnder: string | null;
  /** The last answer this device heard for the id, for drawing while it waits. */
  readonly previous: ArtifactPinAnswer | null;
  /**
   * The latest content with references the pin was answered at the
   * `content` grade, kept across a later `unavailable` until an answer with
   * references takes its place. A `deleted` or `unknownId` answer, a drop to
   * the `row` grade and a new authority epoch clear it.
   */
  readonly retainedContent: RetainedPinContent | null;
}

export interface ArtifactIndexState {
  readonly connection: StreamConnectionStatus;
  readonly authorityEpoch: string | null;
  readonly standing: EpicIndexReadStanding | null;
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
  standing: null,
  indexConfirmed: false,
  indexConfirmations: 0,
  deletionsCue: 0,
  levels: {},
  pins: {},
};

/** Cached ranges a level keeps beside the ones it covers. */
const MAX_CACHED_RANGES_PER_LEVEL = 4;
/**
 * Levels the store keeps rows for beyond the ones the lane covers, and level
 * entries no reader holds, together.
 */
const MAX_CACHED_LEVELS = 160;

/**
 * One spelling per level key. The contract sends sets strictly ascending, so
 * a key built by the app already has one spelling; this only orders the
 * object's members. Each identifier stays its own JSON value, so no two keys
 * share a spelling whatever their ids and paths contain.
 */
export function canonicalIndexLevelKey(key: EpicIndexLevelKey): string {
  const { position, sort, filter } = key;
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

function sameCoverage(a: IndexLevelCoverage, b: IndexLevelCoverage): boolean {
  if (a.state !== "refused" || b.state !== "refused")
    return a.state === b.state;
  return a.reason.reason === b.reason.reason;
}

export function setIndexLevelCoverage(
  state: ArtifactIndexState,
  canonicalKey: string,
  coverage: IndexLevelCoverage,
): ArtifactIndexState {
  const level = indexLevelOf(state, canonicalKey);
  if (level === null || sameCoverage(level.coverage, coverage)) return state;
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

/**
 * The revision the rows held for exactly this `start` and `count` were read
 * at, whether or not it is the level's latest: declared with the range, it
 * lets the lane answer `rangeUnchanged` when they still are the rows there.
 */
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

/** Whether a held range is read at the revision the lane last confirmed. */
function isHeldRangeCurrent(level: IndexLevel, range: HeldIndexRange): boolean {
  return range.revision === level.revision;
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
          { ...level, revision: null, total: null, ranges: [] },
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
                previous: pin.answer,
              },
        ],
      ),
    ),
  };
}

/**
 * Bound the rows held beyond the lane's coverage. Past
 * {@link MAX_CACHED_LEVELS}, the least recently used go first: a level no
 * reader holds is dropped, and one a reader holds but the lane does not
 * cover keeps its entry and loses its rows.
 */
export function evictIndexLevels(
  state: ArtifactIndexState,
  held: ReadonlySet<string>,
): ArtifactIndexState {
  const entries = Object.entries(state.levels);
  const evictable = entries
    .filter(
      ([canonicalKey, level]) =>
        !held.has(canonicalKey) ||
        (level.coverage.state !== "covered" && level.ranges.length > 0),
    )
    .sort(([, a], [, b]) => a.usedAt - b.usedAt);
  if (evictable.length <= MAX_CACHED_LEVELS) return state;
  const evicted = new Set(
    evictable
      .slice(0, evictable.length - MAX_CACHED_LEVELS)
      .map(([canonicalKey]) => canonicalKey),
  );
  return {
    ...state,
    levels: Object.fromEntries(
      entries.flatMap(([canonicalKey, level]): [string, IndexLevel][] => {
        if (!evicted.has(canonicalKey)) return [[canonicalKey, level]];
        return held.has(canonicalKey)
          ? [[canonicalKey, { ...level, ranges: [] }]]
          : [];
      }),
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

/** `answer` as a row-grade answer: its content, if any, dropped. */
export function withoutAnswerContent(
  answer: ArtifactPinAnswer,
): ArtifactPinAnswer {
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
    answer: pin.answer === null ? null : withoutAnswerContent(pin.answer),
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
  previous: ArtifactPinAnswer | null,
): ArtifactIndexState {
  const pin = indexPinOf(state, artifactId);
  if (pin !== null && pin.grade === grade) return state;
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
  return { ...state, pins: { ...state.pins, [artifactId]: next } };
}

/** The content a pin keeps once `answer` arrives at `grade`. */
function retainedContentAfter(
  pin: IndexPin,
  answer: ArtifactPinAnswer,
  grade: EpicIndexPinGrade,
  answeredUnder: string | null,
): RetainedPinContent | null {
  // `deleted` and `unknownId` end what was shown.
  if (answer.state !== "live") return null;
  // A row-grade answer says nothing of content.
  if (grade !== "content") return pin.retainedContent;
  const { content } = answer;
  if (content === null || content.coverage === "unavailable") {
    return pin.retainedContent;
  }
  return {
    content,
    readToken: pinReadToken(answeredUnder, answer.row.activity),
  };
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
  const standing = state.standing;
  const answeredUnder =
    standing === null || standing.state === "withheld"
      ? null
      : standing.history;
  return {
    ...state,
    pins: {
      ...state.pins,
      [artifactId]: {
        grade: pin.grade,
        answer: mapped,
        answeredGrade: grade,
        answeredUnder,
        previous: mapped,
        retainedContent: retainedContentAfter(
          pin,
          mapped,
          grade,
          answeredUnder,
        ),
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
