/**
 * What can be asked of one feed of a task's messages: the person's own, which
 * any computer of theirs reads, or a team environment's, which the pool reads.
 */
import {
  readCommunicationGraphPairPage,
  readCommunicationGraphPairWindow,
  type CommunicationGraphPairWindow,
} from "@traycer-clients/shared/host-client/communication-graph-reads";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostCommunicationGraphEventDetailsV10,
  HostCommunicationGraphFeedPageResponseV10,
  HostCommunicationGraphPairPageResponseV20,
  HostCommunicationGraphPairPageResponseV21,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  readCommGraphEventDetails,
  readEnvironmentCommGraphEventDetails,
} from "@/lib/comm-graph/comm-graph-event-details";
import {
  compareStretchPlaces,
  STRETCH_PAGE_ROWS,
  type StretchPlace,
} from "@/lib/comm-graph/held-stretch";
import {
  readEnvironmentGraphPage,
  readGraphPage,
  type EnvironmentFeed,
  type GraphPageRequest,
} from "@/lib/comm-graph/held-stretch-page";
import { askEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";

export type CommGraphPairFeedPage = Extract<
  HostCommunicationGraphPairPageResponseV20,
  { readonly result: "page" }
>;

interface CommGraphPairPageRequest {
  readonly sides: { readonly a: string[]; readonly b: string[] };
  readonly before: StretchPlace | null;
  readonly maxRows: number;
  readonly maxBytes: number;
}

export interface CommGraphFeedReads {
  /** `null` where the cloud or the computer does not serve such a page. */
  readonly pairPage: (
    request: CommGraphPairPageRequest,
    signal: AbortSignal,
  ) => Promise<CommGraphPairFeedPage | null>;
  readonly pairWindow: (
    request: Omit<CommGraphPairPageRequest, "before"> &
      CommunicationGraphPairWindow,
    signal: AbortSignal,
  ) => Promise<HostCommunicationGraphPairPageResponseV21>;
  readonly page: (
    request: GraphPageRequest,
    signal: AbortSignal,
  ) => Promise<HostCommunicationGraphFeedPageResponseV10>;
  readonly details: (
    eventIds: ReadonlyArray<string>,
    signal: AbortSignal,
  ) => Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>>;
}

export function personFeedReads(
  client: HostClient<HostRpcRegistry>,
  epicId: string,
): CommGraphFeedReads {
  return {
    pairPage: (request, signal) =>
      servedPairPage(
        readCommunicationGraphPairPage(
          client,
          "host.communicationGraph.readPairPage",
          { epicId, ...request },
          { responseTimeoutMs: null, signal },
        ),
      ),
    pairWindow: (request, signal) =>
      readCommunicationGraphPairWindow(
        client,
        "host.communicationGraph.readPairPage",
        { epicId, before: null, ...request },
        signal,
      ),
    page: (request, signal) => readGraphPage(client, epicId, request, signal),
    details: (eventIds, signal) =>
      readCommGraphEventDetails(client, epicId, eventIds, signal),
  };
}

/** `pool` is the pool's client. */
export function environmentFeedReads(
  pool: HostClient<HostRpcRegistry>,
  feed: EnvironmentFeed,
): CommGraphFeedReads {
  return {
    pairPage: (request, signal) =>
      servedPairPage(
        askEnvironmentGraph(feed, signal, () =>
          readCommunicationGraphPairPage(
            pool,
            "environment.communicationGraph.readPairPage",
            { ...feed, ...request },
            { responseTimeoutMs: null, signal },
          ),
        ),
      ),
    pairWindow: (request, signal) =>
      askEnvironmentGraph(feed, signal, () =>
        readCommunicationGraphPairWindow(
          pool,
          "environment.communicationGraph.readPairPage",
          { ...feed, before: null, ...request },
          signal,
        ),
      ),
    page: (request, signal) =>
      readEnvironmentGraphPage(pool, feed, request, signal),
    details: (eventIds, signal) =>
      readEnvironmentCommGraphEventDetails(pool, feed, eventIds, signal),
  };
}

/**
 * The page of a feed's own messages, of any agents, from before `before`, or its
 * newest with `null`. Throws where it leads no further back.
 */
export async function readFeedPageBefore(
  reads: CommGraphFeedReads,
  before: StretchPlace | null,
  signal: AbortSignal,
): Promise<HostCommunicationGraphFeedPageResponseV10> {
  const page = await reads.page(
    {
      direction: "before",
      cursor: before,
      includeCursor: false,
      maxRows: STRETCH_PAGE_ROWS,
    },
    signal,
  );
  if (
    before !== null &&
    page.next !== null &&
    compareStretchPlaces(page.next, before) >= 0
  ) {
    throw new Error("The feed's page leads no further back");
  }
  return page;
}

/** `rows` with their texts. One the cloud gives none for is not to be shown. */
export async function withFeedTexts<Row extends { readonly eventId: string }>(
  reads: CommGraphFeedReads,
  rows: ReadonlyArray<Row>,
  signal: AbortSignal,
): Promise<ReadonlyArray<Row & HostCommunicationGraphEventDetailsV10>> {
  const texts = await reads.details(
    rows.map((row) => row.eventId),
    signal,
  );
  return rows.flatMap((row) => {
    const text = texts.get(row.eventId);
    return text === undefined ? [] : [{ ...row, ...text }];
  });
}

async function servedPairPage(
  answer: Promise<HostCommunicationGraphPairPageResponseV20>,
): Promise<CommGraphPairFeedPage | null> {
  try {
    const page = await answer;
    return page.result === "unavailable" ? null : page;
  } catch (error) {
    if (error instanceof HostRpcError && isUnservedMethodCode(error.code)) {
      return null;
    }
    throw error;
  }
}
