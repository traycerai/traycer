import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphArrival,
} from "@/lib/comm-graph/comm-graph-events";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import { defineComposedView } from "@/lib/view-composition/composed-view";

/**
 * A task's communication graph as the app composes it: the viewer's cloud
 * history, and the events each team environment the task is attached to
 * recorded, which only the pool's environment arm serves to a member.
 */
export const COMM_GRAPH_COMPOSED_VIEW = defineComposedView("comm-graph", [
  {
    id: "viewer-pages",
    kind: "unary",
    method: "host.communicationGraph.readPage",
  },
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

export interface EnvironmentArmGraphHistory {
  readonly key: string;
  readonly environmentId: string;
  readonly lifetime: object | null;
  /** The last place in the arm's feed that `events` go up to. */
  readonly cursor: HostCommunicationGraphCloudFeedCursor | null;
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
}

/** What the task's environment arms have handed over so far. */
export interface EnvironmentArmGraph {
  readonly histories: ReadonlyArray<EnvironmentArmGraphHistory>;
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
  /**
   * Every arm the task reads has handed over its history up to the head the
   * server read when the stream open now began, or has ended. True with no arm
   * to read.
   */
  readonly historySettled: boolean;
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
  readonly arrivals: ReadonlyArray<CommGraphArrival>;
}

/** An index lives only while a graph uses the arm. */
export function createArmRowIndex(): (
  arm: readonly HostCommunicationGraphCloudFeedEvent[],
  environmentId: string,
) => ReadonlyArray<StretchRow> {
  const normalized = new WeakMap<
    HostCommunicationGraphCloudFeedEvent,
    StretchRow
  >();
  const ordered = new WeakMap<
    readonly HostCommunicationGraphCloudFeedEvent[],
    ReadonlyArray<StretchRow>
  >();
  return (arm, environmentId) => {
    const cached = ordered.get(arm);
    if (cached !== undefined) return cached;
    const rows = arm
      .map((event) => {
        const kept = normalized.get(event);
        if (kept !== undefined) return kept;
        const row: StretchRow = {
          ...normalizeCloudEvent(event),
          eventId: event.eventId,
          ingestVersion: event.ingestVersion,
          environmentId,
          peerEnd: undefined,
        };
        normalized.set(event, row);
        return row;
      })
      .sort(compareCommGraphEvents);
    ordered.set(arm, rows);
    return rows;
  };
}
