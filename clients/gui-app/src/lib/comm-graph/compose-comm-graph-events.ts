import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
  type CommGraphSnapshot,
} from "@/lib/comm-graph/comm-graph-events";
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

/** What the task's environment arms have handed over so far. */
export interface EnvironmentArmGraph {
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
  /**
   * Every arm the task reads has handed over its history up to the head the
   * server read when the stream open now began, or has ended. True with no arm
   * to read.
   */
  readonly historySettled: boolean;
  /** The same of any of its streams: what is held runs to the end, as last read. */
  readonly historyRead: boolean;
  /**
   * Which arms the task reads is not known yet, or no longer. A sign-in that
   * lapsed takes their events away until it is; a new connection to the pool
   * leaves what they brought.
   */
  readonly pending: boolean;
  /** `pending`, and nobody is asking: the read that was to tell has failed. */
  readonly failed: boolean;
  /**
   * The newest live message of each arm that has had one: neither its history
   * nor what a redial made up for.
   */
  readonly arrivals: ReadonlyArray<CommGraphEvent>;
}

/**
 * The snapshot with each arm event it does not already hold, by `eventId`,
 * in the graph's own order. Only the rows move: the arm's history accounting
 * is its own, so `initialHistoryCaughtUp` stays the viewer feed's. An arm that
 * never answers must not hold the graph's own readiness; a reader that needs
 * every source's history reads `historySettled` beside it.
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
