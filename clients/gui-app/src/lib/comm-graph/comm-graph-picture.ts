/**
 * What the graph and the office say at a play position.
 *
 * It is computed from the messages around the position and from nothing else:
 * not from how many messages the app happens to hold, nor from what it drew
 * before. So one position shows the same agents, lines, counts and marks
 * however it was reached.
 *
 * Messages are counted in the order they were sent. The picture is drawn from
 * the ones between its START and the position, and whoever is named up to its
 * END, a little ahead of the position, already has a place, so that playing on
 * does not push the others aside.
 */
import {
  compareCommGraphSortKeys,
  type CommGraphEvent,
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
  /**
   * The position. `null` is live, which is now and not the newest message's
   * time: a record made since that message is shown there and not at it.
   */
  readonly cursor: CommGraphTimeCursor | null;
  readonly creationCursorByAgentId: ReadonlyMap<string, CommGraphTimeCursor>;
}

/**
 * The agents the picture shows: whoever a message drawn names, and the bots and
 * the threads there are by then, which no message has to name. One is there from
 * the message that created it on. Older histories may have no such message, and
 * then its record's own date says since when.
 */
export function commGraphShownAgentIds(
  args: CommGraphShownAgentsArgs,
): ReadonlySet<string> {
  const { agents, creationCursorByAgentId, cursor, drawn, workerIds } = args;
  const named = commGraphNamedAgentIds(drawn);
  const isThere = (agent: {
    readonly id: string;
    readonly createdAt: number;
  }) => {
    if (cursor === null) return true;
    const created = creationCursorByAgentId.get(agent.id);
    return created === undefined
      ? agent.createdAt <= cursor.timestamp
      : compareCommGraphSortKeys(created, cursor) <= 0;
  };
  return new Set(
    agents
      .filter(
        (agent) =>
          named.has(agent.id) || (!workerIds.has(agent.id) && isThere(agent)),
      )
      .map((agent) => agent.id),
  );
}
