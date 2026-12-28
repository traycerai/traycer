import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphFeedPageResponseV10,
} from "@traycer/protocol/host/epic/communication-graph";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { compareStretchPlaces } from "@/lib/comm-graph/held-stretch";

import { eventsFrame } from "./arm-pool-test-support";

const PAGE = "environment.communicationGraph.readPage";
export const TEAM_PAGE_HEAD_ID = "ffffffff-ffff-7fff-bfff-ffffffffffff";

export function testGraphPool(handlers: MockHandlerMap<HostRpcRegistry>) {
  const pool = poolHostDirectoryEntry("wss://test-pool.invalid/rpc");
  if (pool === null) throw new Error("Expected a pool directory entry");
  let nextId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `team-page-${String(++nextId)}`,
    handlers,
  });
  const hostClient = new HostClient({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === pool.hostId ? pool : null),
    messenger,
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "viewer" }),
  );
  return { hostClient };
}

export function graphPageFrom(
  rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  request: RequestOfMethod<HostRpcRegistry, typeof PAGE>,
): HostCommunicationGraphFeedPageResponseV10 {
  const { direction, cursor, includeCursor, maxRows, epicId } = request;
  const covered = rows
    .flatMap((row) => {
      const { kind } = row;
      return kind === "host_agent_verb"
        ? []
        : [{ ...row, kind, peerEnd: null }];
    })
    .filter((row) => {
      if (cursor === null) return true;
      const order = compareStretchPlaces(row, cursor);
      if (order === 0) return includeCursor;
      return direction === "before" ? order < 0 : order > 0;
    })
    .toSorted(compareStretchPlaces);
  const picked =
    direction === "before"
      ? covered.slice(-maxRows)
      : covered.slice(0, maxRows);
  const edge = direction === "before" ? picked.at(0) : picked.at(-1);
  return {
    events: picked,
    next:
      covered.length > picked.length && edge
        ? { capturedAt: edge.capturedAt, eventId: edge.eventId }
        : null,
    resumeCursor: {
      ingestVersion: rows.reduce(
        (head, row) => Math.max(head, row.ingestVersion),
        0,
      ),
      eventId: TEAM_PAGE_HEAD_ID,
    },
    taskId: epicId,
    chats: [],
  };
}

export function teamPageFrame(
  epicId: string,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  headVersion: number,
  caughtUp: boolean,
) {
  return {
    ...eventsFrame({ epicId, generation: 0, events, caughtUp }),
    headVersion,
  };
}
