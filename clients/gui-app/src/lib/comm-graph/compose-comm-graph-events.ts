import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphSnapshot,
} from "@/lib/comm-graph/comm-graph-events";
import type { EnvironmentArmAnswer } from "@/lib/environment-arm/environment-arm-lanes";
import { defineComposedView } from "@/lib/view-composition/composed-view";

/**
 * A task's communication graph as the app composes it: the viewer's cloud
 * history, and the events each team environment the task is attached to
 * recorded, which only the pool's environment arm serves to a member.
 */
export const COMM_GRAPH_COMPOSED_VIEW = defineComposedView("comm-graph", [
  {
    id: "viewer",
    kind: "stream",
    method: "host.communicationGraph.subscribe",
  },
  {
    id: "environment-arm",
    kind: "stream",
    method: "environment.communicationGraph.subscribe",
  },
]);

/** One team environment's arm of the task's graph. */
export interface EnvironmentArmGraphFeed {
  readonly teamId: string;
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
  /**
   * The events run to the end of the history, as it was last read: also while
   * the arm is down, since its next stream goes on after them.
   */
  readonly historyRead: boolean;
  readonly answer: EnvironmentArmAnswer;
}

/** The arms of the task's graph, and what the pool has last said of each. */
export interface EnvironmentArmGraphFeeds {
  readonly arms: readonly EnvironmentArmGraphFeed[];
  /**
   * Which arms the task reads is not known yet, or no longer: a new connection
   * to the pool and a sign-in that lapsed take their events away until it is.
   */
  readonly pending: boolean;
  /**
   * The viewer is in a team, and the list that names the arms is not in: one
   * that could not be read leaves this true, with nothing pending.
   */
  readonly unread: boolean;
}

/** What the task's environment arms have handed over so far. */
export interface EnvironmentArmGraph {
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
  /**
   * The pool has answered for every arm the task reads: its history is in up to
   * the head the pool read when it opened, or the arm brings nothing for now.
   * True with no arm to read.
   */
  readonly historySettled: boolean;
  /**
   * Which arms the task reads is not known yet, or no longer: a new connection
   * to the pool and a sign-in that lapsed take their events away until it is.
   */
  readonly pending: boolean;
}

/**
 * The snapshot with each arm event it does not already hold, by `eventId`,
 * in the graph's own order. Only the rows move: the arm's history accounting
 * is its own, so `initialHistoryCaughtUp` and `lastArrival` stay the viewer
 * feed's. An arm that never answers must not hold the graph's own readiness;
 * a reader that needs every source's history reads `historySettled` beside it.
 */
export function withEnvironmentArmGraphEvents(
  snapshot: CommGraphSnapshot,
  arm: readonly HostCommunicationGraphCloudFeedEvent[],
): CommGraphSnapshot {
  if (arm.length === 0) return snapshot;
  const seen = new Set(snapshot.events.map((event) => event.eventId));
  const added = arm
    .filter((event) => !seen.has(event.eventId))
    .map(normalizeCloudEvent);
  if (added.length === 0) return snapshot;
  return {
    ...snapshot,
    events: [...snapshot.events, ...added].sort(compareCommGraphEvents),
  };
}
