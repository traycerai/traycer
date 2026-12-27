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
import { COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/communication-graph-page-response-timeout";

/** The most one answer may weigh. Its first message comes whatever its size. */
const PAGE_BYTES = 512 * 1024;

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
  const { chats, events, next, resumeCursor, taskId } = await readGraphPage(
    client,
    epicId,
    read,
    signal,
  );
  return {
    page: {
      taskId,
      rows: events.map(pageRow),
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
  read: Omit<StretchRead, "purpose">,
  signal: AbortSignal,
): Promise<HostCommunicationGraphFeedPageResponseV10> {
  const answer = await client.requestWithOptions(
    "host.communicationGraph.readPage",
    {
      epicId,
      direction: read.direction,
      cursor: read.cursor,
      includeCursor: read.includeCursor,
      maxRows: read.maxRows,
      maxBytes: PAGE_BYTES,
    },
    {
      idempotencyKey: null,
      responseTimeoutMs: COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS,
      requiredHostMethodVersion: null,
      signal,
    },
  );
  return hostCommunicationGraphFeedPageResponseSchemaV10.parse(answer);
}

function pageRow(event: HostCommunicationGraphFeedPageEventV10): StretchRow {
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
    peerEnd,
    detailsMissing: true,
  };
}
