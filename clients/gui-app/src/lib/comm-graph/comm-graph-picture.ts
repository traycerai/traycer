/**
 * What the graph and the office say at a play position.
 *
 * It is computed from the messages around the position and from nothing else:
 * not from how many messages the app happens to hold, nor from what it drew
 * before. So one position shows the same agents, lines, counts and marks
 * however it was reached. Only the places themselves are kept from what was
 * drawn before, and what a wall has room for follows them.
 *
 * Messages are counted in the order they were sent. The picture is drawn from
 * the ones between its START and the position, and whoever is named up to its
 * END, a little ahead of the position, already has a place, so that playing on
 * does not push the others aside.
 */
import {
  compareCommGraphSortKeys,
  type CommGraphEvent,
  type CommGraphSortKey,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphEventKey,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";

/** The most messages a picture is drawn from. */
const PICTURE_MESSAGES = 2_000;
/** START is one of the oldest this many of them. */
const START_BAND_MESSAGES = 250;
/** END is one of this many messages after the position. */
const AHEAD_MESSAGES = 250;

export interface CommGraphPictureBounds {
  /** The first message drawn, as an index. */
  readonly start: number;
  /** The last message whose agents have a place, as an index. */
  readonly end: number;
}

/**
 * The bounds of the picture at the message at `index`, or `null` without one.
 *
 * Each is the message of its band that sorts lowest by the random end of its
 * id. A band moves on with the position while the message picked from it stays
 * the same for about half a band's length, and neither ever goes back while
 * the position goes on. Taking the band's edge instead would let one agent
 * leave and another arrive at almost every step.
 */
export function commGraphPictureBounds(
  events: ReadonlyArray<CommGraphEvent>,
  index: number,
): CommGraphPictureBounds | null {
  if (index < 0) return null;
  const oldest = index - PICTURE_MESSAGES + 1;
  return {
    start:
      oldest < 0 ? 0 : pickedIn(events, oldest, oldest + START_BAND_MESSAGES),
    end:
      index + AHEAD_MESSAGES >= events.length
        ? events.length - 1
        : pickedIn(events, index + 1, index + 1 + AHEAD_MESSAGES),
  };
}

/** The message picked in `events` from `from` up to `until`, as an index. */
function pickedIn(
  events: ReadonlyArray<CommGraphEvent>,
  from: number,
  until: number,
): number {
  let picked = from;
  let lowest = randomPartOf(events[from]);
  for (let index = from + 1; index < until; index += 1) {
    const part = randomPartOf(events[index]);
    if (part >= lowest) continue;
    picked = index;
    lowest = part;
  }
  return picked;
}

/** An event id is a UUIDv7: a time first, and random from there on. */
const RANDOM_PART_LENGTH = 12;

function randomPartOf(event: CommGraphEvent): string {
  return commGraphEventKey(event).slice(-RANDOM_PART_LENGTH);
}

/** Every agent a message names, at either end. */
export function commGraphNamedAgentIds(
  events: ReadonlyArray<CommGraphEvent>,
): ReadonlySet<string> {
  const named = new Set<string>();
  for (const { receiverAgentId, senderAgentId } of events) {
    if (senderAgentId !== null) named.add(senderAgentId);
    if (receiverAgentId !== null) named.add(receiverAgentId);
  }
  return named;
}

interface CommGraphShownAgentsArgs {
  readonly agents: ReadonlyArray<{
    readonly id: string;
    readonly createdAt: number;
  }>;
  readonly workerIds: ReadonlySet<string>;
  /** The messages the picture is drawn from. */
  readonly drawn: ReadonlyArray<CommGraphEvent>;
  /** The position, or `null` live. */
  readonly position: CommGraphTimeCursor | null;
  readonly creationCursorByAgentId: ReadonlyMap<string, CommGraphTimeCursor>;
}

/**
 * The agents the picture shows, each with since when: whoever a message drawn
 * names, from the first such message on, and the bots and the threads there are
 * by then, which no message has to name. One of those is there from the message
 * that created it on. Older histories may have no such message, and then its
 * record's own date says since when. Live is now, so one that was just made is
 * there before any message names it.
 */
export function commGraphShownSince(
  args: CommGraphShownAgentsArgs,
): ReadonlyMap<string, CommGraphSortKey> {
  const { agents, creationCursorByAgentId, drawn, position, workerIds } = args;
  const firstNaming = new Map<string, CommGraphSortKey>();
  for (const event of drawn) {
    for (const id of [event.senderAgentId, event.receiverAgentId]) {
      if (id !== null && !firstNaming.has(id)) firstNaming.set(id, event);
    }
  }
  const shown = new Map<string, CommGraphSortKey>();
  for (const { createdAt, id } of agents) {
    const named = firstNaming.get(id);
    if (named !== undefined) shown.set(id, named);
    if (workerIds.has(id)) continue;
    const created = creationCursorByAgentId.get(id) ?? startOf(createdAt);
    if (!commGraphIsReached(created, position)) continue;
    if (named === undefined || compareCommGraphSortKeys(created, named) < 0) {
      shown.set(id, created);
    }
  }
  return shown;
}

/** The place before every message of a millisecond. */
function startOf(timestamp: number): CommGraphSortKey {
  return { timestamp, hostId: "", id: 0 };
}

/** Whether `place` is at or before the position, `null` being live. */
export function commGraphIsReached(
  place: CommGraphSortKey,
  position: CommGraphTimeCursor | null,
): boolean {
  return position === null || compareCommGraphSortKeys(place, position) <= 0;
}

/**
 * Whether a record is archived at the position, `null` being live. `archivedAt`
 * is a moment on the same timeline, so whoever was archived later is still there.
 */
export function commGraphArchivedAsOf(
  archivedAt: number | null,
  positionMs: number | null,
): boolean {
  if (archivedAt === null) return false;
  return positionMs === null || archivedAt <= positionMs;
}
