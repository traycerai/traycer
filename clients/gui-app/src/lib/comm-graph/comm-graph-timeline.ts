/**
 * Time-cursor model for the communication graph.
 *
 * The canvas renders AS OF a cursor and the on-canvas transport owns that
 * cursor. Both read the SAME merged event array (`CommGraphSnapshot.events`) -
 * there is no second data path and nothing here mutates, reorders, or collapses
 * a row.
 *
 * THE CURSOR IS AN EVENT'S SORT KEY, NOT AN ARRAY INDEX. An index would look
 * simpler, but rows can legally land in the MIDDLE of the merged array: an
 * `event` frame carries snapshot overflow and reconnect gap-fill as well as
 * genuinely new rows (frame kind carries no activity semantics - see the
 * contract), and a second host's frames interleave by timestamp. An index would
 * silently slide onto a different row when that happens; the sort key names one
 * row for good and reuses the array's own total order
 * (`compareCommGraphEvents`).
 *
 * `null` is LIVE: the cursor tracks the newest row as rows arrive. Live and
 * playback are the same projection - one cursor moves by itself, the other is
 * held - so nothing here reads a clock either.
 */
import {
  commGraphEventDirection,
  compareCommGraphSortKeys,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphAgentNodeId,
  commGraphEventNodes,
  commGraphLocalEnds,
  commGraphPairId,
  type CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";

/**
 * A cursor is the full sort key of the row it sits on, so it stays comparable
 * against the merged array under `compareCommGraphEvents` even when rows are
 * inserted before it.
 */
export interface CommGraphTimeCursor {
  readonly timestamp: number;
  readonly hostId: string;
  readonly id: number;
  readonly eventId?: string;
}

/** Cloud rows use their canonical event id; local ids are scoped per host. */
export function commGraphEventKey(event: CommGraphEvent): string {
  return event.eventId ?? `${event.hostId}:${event.id}`;
}

/** Stable event identity formatted for the existing row test-id grammar. */
export function commGraphEventRowId(event: CommGraphEvent): string {
  return commGraphEventKey(event).replaceAll(":", "-");
}

export function commGraphCursorForEvent(
  event: CommGraphEvent,
): CommGraphTimeCursor {
  return {
    timestamp: event.timestamp,
    hostId: event.hostId,
    id: event.id,
    eventId: event.eventId,
  };
}

export function commGraphCursorMatchesEvent(
  cursor: CommGraphTimeCursor | null,
  event: CommGraphEvent,
): boolean {
  if (cursor === null) return false;
  return (
    cursor.id === event.id &&
    cursor.hostId === event.hostId &&
    cursor.timestamp === event.timestamp &&
    cursor.eventId === event.eventId
  );
}

/**
 * Compared through the SAME comparator the merged array is sorted by, so a
 * prefix taken here is always exactly a prefix of what the list displays.
 */
function compareEventToCursor(
  event: CommGraphEvent,
  cursor: CommGraphTimeCursor,
): number {
  return compareCommGraphSortKeys(event, cursor);
}

/**
 * The prefix of `events` at or before `cursor` - the graph "as of t".
 *
 * Binary search + `slice` rather than `filter`: a chatty epic's array runs to
 * tens of thousands of rows and playback re-derives this on every step.
 * `events` is already sorted by `compareCommGraphEvents`, which is the same
 * order this searches in.
 */
export function commGraphEventsAsOfCursor(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor | null,
): ReadonlyArray<CommGraphEvent> {
  if (cursor === null) return events;
  const upper = commGraphUpperBoundIndex(events, cursor);
  if (upper === events.length) return events;
  return events.slice(0, upper);
}

/**
 * Index of the first row strictly AFTER `cursor` in an array sorted by
 * `compareCommGraphEvents` (`events.length` when no such row exists). THE one
 * upper-bound search: the as-of slice, the rows around a position and the bar's
 * cursor index all go through this - the rationale above (many rows, re-derived every playback
 * tick) applies to each of them equally, so none may fall back to a linear scan
 * or fork its own copy.
 */
export function commGraphUpperBoundIndex(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor,
): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (compareEventToCursor(events[mid], cursor) <= 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** What is held on either side of a position. */
export interface CommGraphRowsAround {
  /** How many rows come before it, so the nearest of them is at one less. */
  readonly before: number;
  /** Where the rows after it begin, as an index. */
  readonly after: number;
}

/**
 * The rows on either side of `cursor`, `null` being live, which stands on the
 * newest row. The position's own row is on neither side, and may be missing: a
 * deleted message leaves its place behind. The held stretch counts the same way.
 */
export function commGraphRowsAround(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor | null,
): CommGraphRowsAround {
  if (cursor === null) {
    return { before: Math.max(events.length - 1, 0), after: events.length };
  }
  const after = commGraphUpperBoundIndex(events, cursor);
  const isHeld =
    after > 0 && compareEventToCursor(events[after - 1], cursor) === 0;
  return { before: isHeld ? after - 1 : after, after };
}

/**
 * The first captured creation row for each agent. The timeline array is already
 * in its canonical total order, so keeping the first row makes the map an exact
 * event-position boundary even when multiple rows share a millisecond.
 */
export function commGraphCreationCursorByAgentId(
  events: ReadonlyArray<CommGraphEvent>,
  foreignEndOf: CommGraphForeignEndOf,
): ReadonlyMap<string, CommGraphTimeCursor> {
  const creationCursorByAgentId = new Map<string, CommGraphTimeCursor>();
  for (const event of events) {
    if (event.kind !== "agent_created") continue;
    const created = commGraphLocalEnds(event, foreignEndOf).receiverAgentId;
    if (created === null || creationCursorByAgentId.has(created)) continue;
    creationCursorByAgentId.set(created, commGraphCursorForEvent(event));
  }
  return creationCursorByAgentId;
}

/** Every row one of this task's agents takes part in, at either end. */
export function commGraphEventTouchesAgent(
  event: CommGraphEvent,
  agentId: string,
  foreignEndOf: CommGraphForeignEndOf,
): boolean {
  const ends = commGraphLocalEnds(event, foreignEndOf);
  return ends.senderAgentId === agentId || ends.receiverAgentId === agentId;
}

/**
 * What the cursor event lights up on the canvas.
 *
 * `inReplyTo` is what separates "asked" from "answered": a row that answers an
 * earlier `responseId` pulses as a reply, anything else as a request. Notices
 * get their own pulse - they are the broker giving up, not a message.
 *
 * AN EDGE PULSE TRAVELS, so it names its own direction with `fromAgentId` /
 * `toAgentId` rather than a flag. The drawn edge is undirected and its endpoint
 * order is canonical (sorted), so "reversed" would only be meaningful next to
 * that edge's own source/target - the consumer compares ids and decides. A reply
 * therefore travels back along the same edge its request came down.
 *
 * A row whose other endpoint is outside the node set (a half-edge to an agent
 * this epic does not project) has no drawable edge, so it falls back to pulsing
 * whichever endpoint IS on the canvas rather than showing nothing. That is the
 * only node pulse there is.
 */
export type CommGraphPulseKind = "request" | "reply" | "notice" | "created";

export type CommGraphPulse =
  | {
      readonly kind: "edge";
      readonly edgeId: string;
      readonly pulseKind: CommGraphPulseKind;
      readonly fromAgentId: string;
      readonly toAgentId: string;
    }
  | {
      readonly kind: "agent";
      readonly agentId: string;
      /**
       * Who of this task sent the message, which can differ from `agentId` on a
       * half-edge. `agentId` itself when the sender is in another task.
       */
      readonly senderAgentId: string;
      /** The sender's node on the graph: a stand-in when in another task. */
      readonly senderNodeId: string;
    };

function a2aPulseKind(event: CommGraphEvent): CommGraphPulseKind {
  if (event.kind === "a2a_notice") return "notice";
  if (event.kind === "agent_created") return "created";
  return event.inReplyTo === null ? "request" : "reply";
}

export function commGraphPulseForEvent(
  event: CommGraphEvent | null,
  visibleAgentIds: ReadonlySet<string>,
  foreignEndOf: CommGraphForeignEndOf,
): CommGraphPulse | null {
  if (event === null) return null;
  const { fromAgentId: sender, toAgentId: receiver } = commGraphEventDirection(
    event.kind,
    commGraphLocalEnds(event, foreignEndOf),
  );
  if (
    sender !== null &&
    receiver !== null &&
    visibleAgentIds.has(sender) &&
    visibleAgentIds.has(receiver)
  ) {
    return {
      kind: "edge",
      // The canvas edge is per unordered PAIR, so the pulse addresses the pair.
      // Direction still lives in from/to ids; it just no longer needs a
      // directed edge to land on.
      edgeId: commGraphPairId(sender, receiver),
      pulseKind: a2aPulseKind(event),
      fromAgentId: sender,
      toAgentId: receiver,
    };
  }
  if (receiver !== null && visibleAgentIds.has(receiver)) {
    const { fromAgentId: senderNodeId } = commGraphEventDirection(
      event.kind,
      commGraphEventNodes(event, foreignEndOf),
    );
    return {
      kind: "agent",
      agentId: receiver,
      senderAgentId: sender ?? receiver,
      senderNodeId: senderNodeId ?? commGraphAgentNodeId(receiver),
    };
  }
  if (sender !== null && visibleAgentIds.has(sender)) {
    return {
      kind: "agent",
      agentId: sender,
      senderAgentId: sender,
      senderNodeId: commGraphAgentNodeId(sender),
    };
  }
  return null;
}

/** `pulse` on the graph's nodes, whose ids are not their agents'. */
export function commGraphNodePulse(
  pulse: CommGraphPulse | null,
): CommGraphPulse | null {
  if (pulse === null) return null;
  if (pulse.kind === "agent") {
    return {
      ...pulse,
      agentId: commGraphAgentNodeId(pulse.agentId),
      senderAgentId: pulse.senderNodeId,
    };
  }
  const fromAgentId = commGraphAgentNodeId(pulse.fromAgentId);
  const toAgentId = commGraphAgentNodeId(pulse.toAgentId);
  return {
    ...pulse,
    edgeId: commGraphPairId(fromAgentId, toAgentId),
    fromAgentId,
    toAgentId,
  };
}
