import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  hostCommunicationGraphFeedPageResponseSchemaV10,
  type HostCommunicationGraphCloudFeedCursor,
  type HostCommunicationGraphFeedPageEventV10,
  type HostCommunicationGraphFeedPageResponseV10,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type {
  StretchPage,
  StretchRead,
  StretchRow,
} from "@/lib/comm-graph/held-stretch";
import { askEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";
import { COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/communication-graph-page-response-timeout";

/** The most one answer may weigh. Its first message comes whatever its size. */
const PAGE_BYTES = 512 * 1024;

/** A team environment's feed of a task, which only the pool reads. */
export interface EnvironmentFeed {
  readonly epicId: string;
  readonly environmentId: string;
}

export type GraphPageRequest = Omit<StretchRead, "purpose">;

/** A page, and where the live feed goes on from the moment it was read at. */
export interface StretchPageAnswer {
  readonly page: StretchPage;
  readonly resumeCursor: HostCommunicationGraphCloudFeedCursor;
}

/**
 * One page of the feed `client`'s computer reads.
 *
 * It is a plain request and not a query: a query with the same key could be
 * answered from an earlier read, which lacks what the live feed has brought
 * since.
 */
export async function readStretchPage(
  client: HostClient<HostRpcRegistry>,
  epicId: string,
  read: StretchRead,
  signal: AbortSignal,
): Promise<StretchPageAnswer> {
  return stretchPage(await readGraphPage(client, epicId, read, signal), null);
}

export async function readEnvironmentStretchPage(
  pool: HostClient<HostRpcRegistry>,
  feed: EnvironmentFeed,
  read: StretchRead,
  signal: AbortSignal,
): Promise<StretchPageAnswer> {
  const answer = await readEnvironmentGraphPage(pool, feed, read, signal);
  return stretchPage(answer, feed.environmentId);
}

function stretchPage(
  {
    chats,
    events,
    next,
    resumeCursor,
    taskId,
  }: HostCommunicationGraphFeedPageResponseV10,
  environmentId: string | null,
): StretchPageAnswer {
  return {
    page: {
      taskId,
      rows: events.map((event) => stretchRowOfPage(event, environmentId)),
      next,
      readAt: resumeCursor.ingestVersion,
      chats,
    },
    resumeCursor,
  };
}

export async function readGraphPage(
  client: HostClient<HostRpcRegistry>,
  epicId: string,
  read: GraphPageRequest,
  signal: AbortSignal,
): Promise<HostCommunicationGraphFeedPageResponseV10> {
  const answer = await client.requestWithOptions(
    "host.communicationGraph.readPage",
    { epicId, ...pageParams(read) },
    pageOptions(signal),
  );
  return hostCommunicationGraphFeedPageResponseSchemaV10.parse(answer);
}

/** The same page of a team environment's feed. `client` is the pool's. */
export async function readEnvironmentGraphPage(
  client: HostClient<HostRpcRegistry>,
  feed: EnvironmentFeed,
  read: GraphPageRequest,
  signal: AbortSignal,
): Promise<HostCommunicationGraphFeedPageResponseV10> {
  const answer = await askEnvironmentGraph(feed, signal, () =>
    client.requestWithOptions(
      "environment.communicationGraph.readPage",
      { ...feed, ...pageParams(read) },
      pageOptions(signal),
    ),
  );
  return hostCommunicationGraphFeedPageResponseSchemaV10.parse(answer);
}

const pageParams = (read: GraphPageRequest) => ({
  direction: read.direction,
  cursor: read.cursor,
  includeCursor: read.includeCursor,
  maxRows: read.maxRows,
  maxBytes: PAGE_BYTES,
});

const pageOptions = (signal: AbortSignal) => ({
  idempotencyKey: null,
  responseTimeoutMs: COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS,
  requiredHostMethodVersion: null,
  signal,
});

/** `environmentId` names the feed the page is of, `null` the person's own. */
export function stretchRowOfPage(
  event: HostCommunicationGraphFeedPageEventV10,
  environmentId: string | null,
): StretchRow {
  const { eventId, ingestVersion, peerEnd } = event;
  return {
    ...normalizeCloudEvent({
      ...event,
      messageText: null,
      originKind: null,
      originChatId: null,
      originRefId: null,
    }),
    eventId,
    ingestVersion,
    environmentId,
    peerEnd,
    detailsMissing: true,
  };
}
