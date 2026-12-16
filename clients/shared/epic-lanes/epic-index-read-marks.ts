/**
 * The read-mark rules of `epic.index.subscribe` ("Read marks" in
 * `protocol/src/host/epic/index-subscribe.ts`), as pure functions.
 *
 * One copy, because three places must agree to the mark: the app's device
 * store and the main-process applier that persists it, and the serving side,
 * which applies the same eviction to the same updates so both hold the same
 * set. A second spelling of the eviction order is how the two sets drift.
 */
import {
  EPIC_INDEX_MAX_READ_MARKS,
  type EpicIndexActivity,
  type EpicIndexReadMarks,
} from "@traycer/protocol/host/epic/index-subscribe";

/**
 * Two activities, or an activity and a watermark: shorter is lower, then by
 * code unit. Valid only within one read-mark history.
 */
export function compareEpicIndexActivity(
  a: EpicIndexActivity,
  b: EpicIndexActivity,
): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The device's read state for one task, as it is held between connections. */
export interface EpicIndexDeviceReadMarks {
  readonly history: string;
  readonly watermark: EpicIndexActivity;
  /** Artifact id to the activity it was read at; every one above the watermark. */
  readonly marks: Readonly<Record<string, EpicIndexActivity>>;
}

/**
 * Whether an artifact reads as unread itself: its activity is above the
 * watermark and above its own mark. A `null` activity is never unread.
 */
export function isEpicIndexActivityUnread(
  activity: EpicIndexActivity | null,
  watermark: EpicIndexActivity,
  mark: EpicIndexActivity | null,
): boolean {
  if (activity === null) return false;
  if (compareEpicIndexActivity(activity, watermark) <= 0) return false;
  return mark === null || compareEpicIndexActivity(activity, mark) > 0;
}

function markOf(
  marks: Readonly<Record<string, EpicIndexActivity>>,
  artifactId: string,
): EpicIndexActivity | null {
  return Object.hasOwn(marks, artifactId) ? marks[artifactId] : null;
}

/** The marks above `watermark`; the rest say nothing. */
function marksAbove(
  marks: Readonly<Record<string, EpicIndexActivity>>,
  watermark: EpicIndexActivity,
): Record<string, EpicIndexActivity> {
  return Object.fromEntries(
    Object.entries(marks).filter(
      ([, activity]) => compareEpicIndexActivity(activity, watermark) > 0,
    ),
  );
}

/**
 * Drop the marks with the lowest activity (ties: lowest artifact id) until at
 * most `max` remain. An artifact read long ago may read as unread again;
 * nothing unread is ever marked read.
 */
export function evictEpicIndexReadMarks(
  marks: Readonly<Record<string, EpicIndexActivity>>,
  max: number,
): Readonly<Record<string, EpicIndexActivity>> {
  const entries = Object.entries(marks);
  if (entries.length <= max) return marks;
  entries.sort(([idA, a], [idB, b]) => {
    const byActivity = compareEpicIndexActivity(a, b);
    if (byActivity !== 0) return byActivity;
    if (idA === idB) return 0;
    return idA < idB ? -1 : 1;
  });
  return Object.fromEntries(entries.slice(entries.length - max));
}

/**
 * The read state after the serving computer issued `watermark` for `history`.
 * For a history the device does not hold, the issued watermark replaces what
 * it holds, with no marks. For the one it holds, the watermark only rises and
 * every mark at or below it is dropped, so a mark recorded while the answer
 * was on its way survives it.
 */
export function issueEpicIndexWatermark(
  held: EpicIndexDeviceReadMarks | null,
  history: string,
  watermark: EpicIndexActivity,
): EpicIndexDeviceReadMarks {
  if (held === null || held.history !== history) {
    return { history, watermark, marks: {} };
  }
  const raised =
    compareEpicIndexActivity(watermark, held.watermark) > 0
      ? watermark
      : held.watermark;
  return { history, watermark: raised, marks: marksAbove(held.marks, raised) };
}

/**
 * The read state after reading `artifactId` at `activity` under `history`,
 * or `null` when that changes nothing: another history, an activity at or
 * below the watermark or the artifact's own mark, or a mark the budget evicts
 * at once.
 */
export function recordEpicIndexReadMark(
  held: EpicIndexDeviceReadMarks | null,
  history: string,
  artifactId: string,
  activity: EpicIndexActivity,
): EpicIndexDeviceReadMarks | null {
  if (held === null || held.history !== history) return null;
  if (compareEpicIndexActivity(activity, held.watermark) <= 0) return null;
  const previous = markOf(held.marks, artifactId);
  if (previous !== null && compareEpicIndexActivity(activity, previous) <= 0) {
    return null;
  }
  const marks = evictEpicIndexReadMarks(
    { ...held.marks, [artifactId]: activity },
    EPIC_INDEX_MAX_READ_MARKS,
  );
  if (markOf(marks, artifactId) !== activity) return null;
  return { history, watermark: held.watermark, marks };
}

/** The read state as the open request carries it, marks by artifact id. */
export function epicIndexReadMarksForWire(
  held: EpicIndexDeviceReadMarks,
): EpicIndexReadMarks {
  const marks = evictEpicIndexReadMarks(
    marksAbove(held.marks, held.watermark),
    EPIC_INDEX_MAX_READ_MARKS,
  );
  return {
    history: held.history,
    watermark: held.watermark,
    marks: Object.keys(marks)
      .sort()
      .map((artifactId) => ({ artifactId, activity: marks[artifactId] })),
  };
}

/** The read state an open request carried, as the serving side holds it. */
export function epicIndexDeviceReadMarksFromWire(
  wire: EpicIndexReadMarks,
): EpicIndexDeviceReadMarks {
  const marks = new Map<string, EpicIndexActivity>();
  for (const mark of wire.marks) {
    const previous = marks.get(mark.artifactId);
    if (
      previous === undefined ||
      compareEpicIndexActivity(mark.activity, previous) > 0
    ) {
      marks.set(mark.artifactId, mark.activity);
    }
  }
  return {
    history: wire.history,
    watermark: wire.watermark,
    // Built as own properties, so any id, `__proto__` included, keeps its mark.
    marks: marksAbove(Object.fromEntries(marks), wire.watermark),
  };
}
