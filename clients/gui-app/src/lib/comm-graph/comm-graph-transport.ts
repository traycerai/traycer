/**
 * Scrubber geometry for the on-canvas transport: where the playhead sits, where
 * each event's tick sits, and where a click on the track or a step leads.
 *
 * Keep positioning separate from rendering so tests can verify geometry
 * without layout support in jsdom.
 *
 * FRACTIONS, NOT PIXELS. The track is fluid, so positions are 0..1 along it and
 * the DOM turns them into percentages. Nothing here knows the track's width.
 *
 * Cap each gap at BASE_STEP_MS because playback at 1x advances one row
 * per step even after a long idle. Scaling by wall time would compress
 * bursts until a pointer could no longer distinguish their rows.
 *
 * Keep shorter gaps proportional to show message density. They take less
 * space than their playback time suggests because each row still costs
 * one step at 1x. Rows in the same millisecond share one marker.
 *
 * A degenerate track (one row, or several sharing a millisecond) collapses to a
 * single point and every marker sits at the right edge - see
 * `commGraphTrackFraction`.
 */
import {
  commGraphCursorForEvent,
  commGraphEventKey,
  commGraphRowsAround,
  commGraphUpperBoundIndex,
  type CommGraphTimeCursor,
  type CommGraphRowsAround,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  compareCommGraphSortKeys,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";

/**
 * One playback step, in milliseconds - the tick the cursor advances a row on at
 * 1x, and therefore the longest a single gap can be worth on the track.
 *
 * Share the constant across pacing and track spacing so they stay in sync.
 *
 * Exported onwards by the transport hook, because an animated renderer has to
 * fit a per-row animation inside one step: reading the same constant is what
 * keeps an envelope from still being in flight when the cursor has moved on.
 */
export const BASE_STEP_MS = 700;

/**
 * The shortest tick playback will schedule, however fast it is asked to go.
 *
 * A step is not just a cursor write: the renderer draws a row's motion inside
 * it - an envelope crossing the floor, a character turning - and below about a
 * tenth of a second that motion is a flicker rather than a thing you can see
 * happen. Timers have a floor of their own near there too, so asking for a
 * twenty-millisecond tick buys nothing but a backlog.
 */
export const MIN_TICK_MS = 90;

export interface CommGraphPlaybackPace {
  /** Milliseconds between ticks. */
  readonly tickMs: number;
  /** How many rows the cursor advances on each tick. */
  readonly rowsPerTick: number;
}

/**
 * Shorten the tick until another speed increase would cross the floor,
 * then advance several rows per tick to preserve the requested rate.
 * Intermediate rows and their animations are skipped at high speeds.
 *
 * This includes rows sharing a millisecond. Single-row ticks and arrow
 * keys visit each row. Even multi-row ticks stop at the newest message
 * before the separate step to live.
 */
export function commGraphPlaybackPace(speed: number): CommGraphPlaybackPace {
  const perRow = BASE_STEP_MS / Math.max(speed, Number.EPSILON);
  if (perRow >= MIN_TICK_MS) return { tickMs: perRow, rowsPerTick: 1 };
  // Round up to respect the floor. Nearest rounding gives 87.5 ms at 16x
  // and 32x. Scaling the tick by the row count keeps tickMs / rowsPerTick
  // equal to perRow at every speed.
  const rowsPerTick = Math.max(1, Math.ceil(MIN_TICK_MS / perRow));
  return { tickMs: perRow * rowsPerTick, rowsPerTick };
}

/**
 * Where every captured row sits along the track, in replay milliseconds.
 *
 * `offsets[i]` is how much replay time separates row `i` from row zero, so the
 * array is non-decreasing and `totalMs` is its last entry. Built once per
 * change to the log rather than derived per marker: it is a prefix sum, and the
 * bar asks for a position n times a frame.
 */
export interface CommGraphTransportTrack {
  readonly offsets: ReadonlyArray<number>;
  readonly totalMs: number;
}

/**
 * `null` for an empty log - the caller renders a disabled track rather than
 * inventing one, because "no events yet" and "events spanning zero time" are
 * different situations and only one of them is scrubbable.
 */
export function commGraphTransportTrack(
  events: ReadonlyArray<CommGraphEvent>,
): CommGraphTransportTrack | null {
  if (events.length === 0) return null;
  const offsets: number[] = [0];
  let total = 0;
  for (let i = 1; i < events.length; i += 1) {
    // The array is sorted by time first, so a gap is never negative - but two
    // rows CAN share a millisecond, and clamping at zero costs nothing and keeps
    // the sum monotone whatever the merge produces.
    const gap = events[i].timestamp - events[i - 1].timestamp;
    total += Math.min(Math.max(gap, 0), BASE_STEP_MS);
    offsets.push(total);
  }
  return { offsets, totalMs: total };
}

/**
 * 0 at the track's start, 1 at its end, clamped outside.
 */
function clampFraction(fraction: number): number {
  if (fraction <= 0) return 0;
  if (fraction >= 1) return 1;
  return fraction;
}

/**
 * The position of row `index`, as a fraction of the whole track.
 * On a zero-length track all rows share the newest instant. Put them at
 * the live edge (1) so the playhead agrees with the displayed state.
 *
 * An index outside the log clamps to an end rather than throwing: the bar reads
 * this with whatever `commGraphCursorIndex` returned, and that resolves a
 * cursor naming an absent row rather than reporting one.
 */
export function commGraphTrackFraction(
  track: CommGraphTransportTrack,
  index: number,
): number {
  if (track.totalMs <= 0) return 1;
  if (index <= 0) return 0;
  const last = track.offsets.length - 1;
  if (index >= last) return 1;
  return clampFraction(track.offsets[index] / track.totalMs);
}

export interface CommGraphTransportMarker {
  /** `event`'s identity - `id` is monotonic PER HOST, never globally. */
  readonly key: string;
  readonly fraction: number;
  /** The last of the messages sent in this mark's millisecond. */
  readonly event: CommGraphEvent;
  /** Whether any of them is a notice. */
  readonly hasNotice: boolean;
}

/**
 * One marker per millisecond that has a message, which is one per place on the
 * track. NO BUCKETING, NO THINNING beyond that: the ticks are the log, and
 * dropping some because they crowd would quietly misreport how much happened.
 * Overlapping ticks at this size read as density, which is the honest picture.
 */
export function commGraphTransportMarkers(
  events: ReadonlyArray<CommGraphEvent>,
  track: CommGraphTransportTrack,
): ReadonlyArray<CommGraphTransportMarker> {
  const markers: CommGraphTransportMarker[] = [];
  let hasNotice = false;
  events.forEach((event, index) => {
    hasNotice ||= event.kind === "a2a_notice";
    if (events.at(index + 1)?.timestamp === event.timestamp) return;
    markers.push({
      key: commGraphEventKey(event),
      fraction: commGraphTrackFraction(track, index),
      event,
      hasNotice,
    });
    hasNotice = false;
  });
  return markers;
}

/**
 * The marker DRAWN nearest `fraction`, or `null` when the nearest one is
 * farther away than `tolerance`.
 *
 * This is what a hover means, and it is a different question from the one
 * {@link commGraphEventAtFraction} answers for a seek: a seek wants the row the
 * graph is AS OF, a hover wants the tick under the pointer.
 *
 * AGAINST THE DRAWN POSITIONS, not the replay offsets. `marker.fraction` is
 * what the bar spent on `left`, so it already carries every rule the drawing
 * follows - the clamped ends, and a zero-length track putting every row at the
 * live edge. Re-deriving a position from `offsets / totalMs` would divide by
 * zero on exactly that track, and would disagree with the pixels everywhere
 * the drawing clamps.
 *
 * `tolerance` is a fraction of the track. The caller owns the pixels and the
 * track's width, so it is the one that turns a reach in pixels into this.
 *
 * A TIE GOES TO THE LATER of two neighbours the pointer sits exactly between.
 *
 * `markers` must be increasing in `fraction`, which is what
 * {@link commGraphTransportMarkers} produces from a sorted log.
 */
export function commGraphMarkerIndexNearFraction(
  markers: ReadonlyArray<CommGraphTransportMarker>,
  fraction: number,
  tolerance: number,
): number | null {
  if (markers.length === 0) return null;
  // Upper bound: the first marker drawn strictly right of the pointer.
  let low = 0;
  let high = markers.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (markers[mid].fraction <= fraction) low = mid + 1;
    else high = mid;
  }
  let nearest = low === 0 ? 0 : low - 1;
  if (low > 0 && low < markers.length) {
    const left = fraction - markers[low - 1].fraction;
    const right = markers[low].fraction - fraction;
    if (right <= left) nearest = low;
  }
  return Math.abs(markers[nearest].fraction - fraction) > tolerance
    ? null
    : nearest;
}

/**
 * Where the playhead sits. LIVE (`cursor === null`) is pinned to the right edge
 * - live is not a separate rendering mode, it is the playhead being at the end
 * of everything captured so far.
 *
 * THROUGH THE CURSOR'S ROW, not its timestamp. On a trimmed axis a bare
 * timestamp no longer locates anything: two rows an hour apart with nothing
 * between them are one step apart on the track, and there is no arithmetic that
 * recovers which of them a raw instant meant. `commGraphCursorIndex` already
 * answers that question - including for a cursor naming a row that is no longer
 * in the array - so the playhead asks it rather than inventing a second rule.
 */
export function commGraphPlayheadFraction(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor | null,
  track: CommGraphTransportTrack | null,
): number {
  if (track === null) return 1;
  if (cursor === null) return 1;
  return commGraphTrackFraction(track, commGraphCursorIndex(events, cursor));
}

/**
 * The row a click/drag at `fraction` means: the LAST event at or before that
 * point, so seeking is "show me the graph as of here" rather than "jump to the
 * nearest thing", and dragging left monotonically rewinds.
 *
 * Before the first event there is nothing to be as-of, so the first row is the
 * floor - a seek can land the cursor on row one but never behind it (that
 * position is what `followLive`/the right edge means, not an empty graph).
 */
export function commGraphEventAtFraction(
  events: ReadonlyArray<CommGraphEvent>,
  track: CommGraphTransportTrack,
  fraction: number,
): CommGraphEvent | null {
  if (events.length === 0) return null;
  const targetMs = track.totalMs * clampFraction(fraction);
  // Search offsets for a real row to retain order within a millisecond.
  const offsets = track.offsets;
  let low = 0;
  let high = offsets.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid] <= targetMs) low = mid + 1;
    else high = mid;
  }
  if (low === 0) return events[0];
  // `offsets` is built from `events`, so an index into one indexes the other -
  // unless a caller paired a stale track with a newer log, which the bar cannot
  // do (it derives both from the same array in the same memo).
  return events[Math.min(low - 1, events.length - 1)];
}

/**
 * The held messages, and whether the task has more beyond either end. Until the
 * feed was `opened` they say nothing of the task: neither end is known.
 */
export type CommGraphHeldRows = Pick<
  CommGraphHeldFeed,
  "events" | "older" | "newer" | "opened"
>;

/** A move of the play position to a message's place, or to live. */
export interface CommGraphMove {
  readonly to: CommGraphTimeCursor | null;
}

const TO_LIVE: CommGraphMove = { to: null };

/**
 * Where a place on the bar leads. Its right end stands for the newest message
 * and for live alike, and means live. Where newer messages exist beyond the
 * bar, or it is not known yet that none do, its end is only the last message
 * held.
 *
 * THE END ITSELF, not every place that comes to the newest message: where all
 * of them share a millisecond the whole bar does, and live would be the only
 * thing left to point at.
 */
export function commGraphMoveToFraction(
  rows: CommGraphHeldRows,
  track: CommGraphTransportTrack,
  fraction: number,
): CommGraphMove | null {
  const event = commGraphEventAtFraction(rows.events, track, fraction);
  if (event === null) return null;
  return rows.opened && rows.newer === "end" && fraction >= 1
    ? TO_LIVE
    : { to: commGraphCursorForEvent(event) };
}

/**
 * The place `asked` names: itself, or for `COMM_GRAPH_FIRST_POSITION` the first
 * message's own once that is held. Until then it stays the constant.
 */
export function commGraphKnownPlace(
  rows: Pick<CommGraphHeldFeed, "events" | "older" | "opened">,
  asked: CommGraphTimeCursor | null,
): CommGraphTimeCursor | null {
  if (asked !== COMM_GRAPH_FIRST_POSITION) return asked;
  if (!rows.opened || rows.older === "more") return asked;
  const first = rows.events.at(0);
  return first === undefined ? asked : commGraphCursorForEvent(first);
}

/** Whether the task is known to have no message at all. */
export function commGraphIsLogEmpty(
  held: Pick<CommGraphHeldFeed, "events" | "newer" | "older" | "state">,
): boolean {
  return (
    held.state === "ready" &&
    held.events.length === 0 &&
    held.older === "end" &&
    held.newer === "end"
  );
}

/** What tells the position a feed draws from the one asked for. */
export type CommGraphShownFeed = Pick<
  CommGraphHeldFeed,
  "events" | "older" | "opened" | "position" | "state"
>;

/**
 * Whether what is drawn is the position asked for. The feed's own `ready` is
 * about the position it last heard of, and `asked` can already be another one.
 */
export function commGraphIsShown(
  held: CommGraphShownFeed,
  asked: CommGraphTimeCursor | null,
): boolean {
  if (held.state !== "ready") return false;
  const place = commGraphKnownPlace(held, asked);
  if (place === null || held.position === null) return place === held.position;
  return compareCommGraphSortKeys(place, held.position) === 0;
}

/**
 * What one step does: a move, or none. `"end"` has no message that way, and
 * `"unheld"` may have one, which is not held yet.
 */
export type CommGraphStep = CommGraphMove | "end" | "unheld";

/**
 * Where one step on or back from `from` leads.
 *
 * LIVE IS A PLACE OF ITS OWN, after the newest message: a step on from that
 * message goes live, and a step back from live goes to it.
 *
 * THE NEAREST ROW ON THAT SIDE, never one counted from a neighbour: a position
 * whose message was deleted steps onto the rows it stood between.
 */
export function commGraphStep(
  rows: CommGraphHeldRows,
  from: CommGraphTimeCursor | null,
  step: 1 | -1,
): CommGraphStep {
  const { events, opened } = rows;
  if (from === null && step === 1) return TO_LIVE;
  const place = commGraphKnownPlace(rows, from);
  if (place === COMM_GRAPH_FIRST_POSITION)
    return step === -1 ? "end" : "unheld";
  if (!opened) return "unheld";
  const { after, before } =
    place === null
      ? { after: events.length, before: events.length }
      : commGraphRowsAround(events, place);
  return stepWithinHistory(rows, { before, after }, step);
}

/** Steps once the snapshot has settled whether the asked position is present. */
function stepWithinHistory(
  { events, older, newer }: CommGraphHeldRows,
  { before, after }: CommGraphRowsAround,
  step: 1 | -1,
): CommGraphStep {
  // Between the held messages and a place beyond them, others can be missing.
  if (newer === "more" && before === events.length) return "unheld";
  if (older === "more" && after === 0) return "unheld";
  const index = step === 1 ? after : before - 1;
  if (index < 0) return older === "end" ? "end" : "unheld";
  if (index < events.length) {
    return { to: commGraphCursorForEvent(events[index]) };
  }
  return newer === "end" ? TO_LIVE : "unheld";
}

/**
 * Whether play can go on from `asked`: that position is drawn, and what follows
 * it is held. Until then play waits, and nothing may say that it moves.
 */
export function commGraphCanPlayOn(
  held: CommGraphHeldRows & Pick<CommGraphHeldFeed, "position" | "state">,
  asked: CommGraphTimeCursor | null,
): boolean {
  return (
    commGraphIsShown(held, asked) && commGraphStep(held, asked, 1) !== "unheld"
  );
}

/**
 * Steps in the order they were pressed. Each entry is how many go one way: on
 * or, below zero, back.
 *
 * OPPOSITE STEPS ARE NEVER ADDED UP. A step past an end leads nowhere, so one
 * back and one on from the first message come to the second, not to the first.
 */
export type CommGraphStepRuns = ReadonlyArray<number>;

export const NO_COMM_GRAPH_STEPS: CommGraphStepRuns = [];

export function commGraphStepsWith(
  runs: CommGraphStepRuns,
  step: 1 | -1,
): CommGraphStepRuns {
  const last = runs.at(-1);
  return last === undefined || Math.sign(last) !== step
    ? [...runs, step]
    : [...runs.slice(0, -1), last + step];
}

/** Where several steps lead, and which of them wait for messages. */
export interface CommGraphWalk {
  readonly to: CommGraphTimeCursor | null;
  /** The steps not taken yet, from `to`. */
  readonly waiting: CommGraphStepRuns;
}

/**
 * Takes the steps of `runs` from `from`. A run stops at live and at the first
 * message, and what it had left is gone. Where the next message is not held
 * yet, that step and all after it wait.
 */
export function commGraphWalk(
  rows: CommGraphHeldRows,
  from: CommGraphTimeCursor | null,
  runs: CommGraphStepRuns,
): CommGraphWalk {
  let to = from;
  for (const [index, run] of runs.entries()) {
    const step = run < 0 ? -1 : 1;
    for (let left = run; left !== 0; left -= step) {
      const next = commGraphStep(rows, to, step);
      if (next === "unheld") {
        return { to, waiting: [left, ...runs.slice(index + 1)] };
      }
      if (next === "end") break;
      to = next.to;
      if (to === null) break;
    }
  }
  return { to, waiting: NO_COMM_GRAPH_STEPS };
}

/**
 * The cursor's position in the array, as an index: where the bar draws it and
 * what the slider reports, and nothing else. The bar has no place before its
 * first mark or between two of them, so a position there is put on a neighbour.
 * What is drawn at a position, and a step from it, go by
 * {@link commGraphRowsAround}.
 *
 * LIVE IS THE LAST INDEX, not a sentinel: it shows the same messages as the
 * newest row does. The two are still different positions, so nothing may read
 * live out of an index.
 *
 * A cursor naming a row that is not present (it was deleted, or the array has
 * been re-merged) resolves to the last row at or before it, and before every row
 * to the first, rather than reporting "not found".
 */
export function commGraphCursorIndex(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor | null,
): number {
  if (events.length === 0) return -1;
  if (cursor === null) return events.length - 1;
  const upper = commGraphUpperBoundIndex(events, cursor);
  return upper === 0 ? 0 : upper - 1;
}
