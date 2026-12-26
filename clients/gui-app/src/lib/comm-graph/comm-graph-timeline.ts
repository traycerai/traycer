/**
 * Time-cursor model for the communication graph.
 *
 * The canvas renders AS OF a cursor and the on-canvas transport owns that
 * cursor. Both read the SAME merged event array (`CommGraphSnapshot.events`) -
 * there is no second data path and nothing here mutates, reorders, or collapses
 * a row.
 *
 * THE CURSOR NAMES A ROW, NOT AN ARRAY INDEX. Rows can land in the middle of
 * the array when two feeds are put together, and an index would silently slide
 * onto a different one. It is not a moment either: the array is in the order
 * its rows reached the cloud, so a row can be older than the one before it.
 *
 * `null` is LIVE: the cursor tracks the newest row as rows arrive. Live and
 * playback are the same projection - one cursor moves by itself, the other is
 * held - so nothing here reads a clock either.
 */
import {
  commGraphEventDirection,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphAgentNodeId,
  commGraphEventNodes,
  commGraphPairId,
} from "@/lib/comm-graph/comm-graph-model";

/** The row a cursor sits on: its identity, and the time it was captured. */
export interface CommGraphTimeCursor {
  readonly timestamp: number;
  readonly hostId: string;
  readonly id: number;
  readonly eventId?: string;
}

type CommGraphRowIdentity = Pick<CommGraphEvent, "hostId" | "id" | "eventId">;

/** Cloud rows use their canonical event id; local ids are scoped per host. */
export function commGraphEventKey(row: CommGraphRowIdentity): string {
  return row.eventId ?? `${row.hostId}:${row.id}`;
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

const indexByKeyOf = new WeakMap<
  ReadonlyArray<CommGraphEvent>,
  ReadonlyMap<string, number>
>();

/**
 * Where `row` stands in `events`, or -1 when it is not among them. The places
 * of one array are worked out once, because playback asks on every step: an
 * array of events is replaced when rows come or go, never changed.
 */
export function commGraphRowIndex(
  events: ReadonlyArray<CommGraphEvent>,
  row: CommGraphRowIdentity,
): number {
  let indexByKey = indexByKeyOf.get(events);
  if (indexByKey === undefined) {
    indexByKey = new Map(
      events.map((event, index) => [commGraphEventKey(event), index]),
    );
    indexByKeyOf.set(events, indexByKey);
  }
  return indexByKey.get(commGraphEventKey(row)) ?? -1;
}

/**
 * The prefix of `events` up to the cursor's row - the graph "as of" it. All of
 * them while live, or while the cursor's row has not been handed over yet.
 */
export function commGraphEventsAsOfCursor(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor | null,
): ReadonlyArray<CommGraphEvent> {
  if (cursor === null) return events;
  const index = commGraphRowIndex(events, cursor);
  if (index === -1 || index === events.length - 1) return events;
  return events.slice(0, index + 1);
}

/** Every row an agent takes part in, at either end. */
export function commGraphEventTouchesAgent(
  event: CommGraphEvent,
  agentId: string,
): boolean {
  return event.senderAgentId === agentId || event.receiverAgentId === agentId;
}

/**
 * The row after `cursor`'s, or null at the end.
 *
 * There is no filtered variant any more: the log is A2A-only and the density
 * controls are gone with the sidebar panel, so playback steps through exactly
 * the array the canvas projects. One list, one order, nothing to disagree about.
 */
export function nextCommGraphTimelineEvent(
  events: ReadonlyArray<CommGraphEvent>,
  cursor: CommGraphTimeCursor | null,
): CommGraphEvent | null {
  if (cursor === null) return null;
  const index = commGraphRowIndex(events, cursor);
  if (index === -1) return null;
  return events.at(index + 1) ?? null;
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
      /** Who sent the message — may differ from `agentId` on half-edges. */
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
): CommGraphPulse | null {
  if (event === null) return null;
  const { fromAgentId: sender, toAgentId: receiver } = commGraphEventDirection(
    event.kind,
    event,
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
      commGraphEventNodes(event, visibleAgentIds),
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
