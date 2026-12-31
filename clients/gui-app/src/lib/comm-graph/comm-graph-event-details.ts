import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  answersEventDetailsRequest,
  hostCommunicationGraphEventDetailsResponseSchemaV10,
  type HostCommunicationGraphEventDetailsV10,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { EnvironmentFeed } from "@/lib/comm-graph/held-stretch-page";
import { askEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";
import { COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/communication-graph-page-response-timeout";

const DETAILS_IDS = 200;
const DETAILS_BYTES = 256 * 1024;

type DetailsMethod =
  | "host.communicationGraph.readDetails"
  | "environment.communicationGraph.readDetails";

interface DetailsRequest {
  readonly eventIds: string[];
  readonly maxBytes: number;
}

interface DetailsOptions {
  readonly idempotencyKey: null;
  readonly responseTimeoutMs: number;
  readonly requiredHostMethodVersion: null;
  readonly signal: AbortSignal;
}

/**
 * Fetches only the details asked for, without a cache of earlier rights.
 * An omitted entry has been settled and is never requested again in this read.
 */
export function readCommGraphEventDetails(
  client: HostClient<HostRpcRegistry>,
  epicId: string,
  eventIds: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>> {
  const method = "host.communicationGraph.readDetails";
  return readAllDetails(method, eventIds, signal, (request, options) =>
    client.requestWithOptions(method, { epicId, ...request }, options),
  );
}

/** The same of a team environment's rows. `client` is the pool's. */
export function readEnvironmentCommGraphEventDetails(
  client: HostClient<HostRpcRegistry>,
  feed: EnvironmentFeed,
  eventIds: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>> {
  const method = "environment.communicationGraph.readDetails";
  return readAllDetails(method, eventIds, signal, (request, options) =>
    askEnvironmentGraph(feed, signal, () =>
      client.requestWithOptions(method, { ...feed, ...request }, options),
    ),
  );
}

async function readAllDetails(
  method: DetailsMethod,
  eventIds: ReadonlyArray<string>,
  signal: AbortSignal,
  ask: (request: DetailsRequest, options: DetailsOptions) => Promise<unknown>,
): Promise<ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>> {
  const ids = Array.from(new Set(eventIds));
  const entries = new Map<string, HostCommunicationGraphEventDetailsV10>();
  for (let at = 0; at < ids.length;) {
    signal.throwIfAborted();
    const wanted = ids.slice(at, at + DETAILS_IDS);
    const answer =
      hostCommunicationGraphEventDetailsResponseSchemaV10.safeParse(
        await ask(
          { eventIds: wanted, maxBytes: DETAILS_BYTES },
          {
            idempotencyKey: null,
            responseTimeoutMs: COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS,
            requiredHostMethodVersion: null,
            signal,
          },
        ),
      );
    if (!answer.success || !answersEventDetailsRequest(answer.data, wanted)) {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The event details answer does not match the request",
        requestId: "communication-graph-details",
        method,
        fatalDetails: null,
      });
    }
    for (const entry of answer.data.entries) entries.set(entry.eventId, entry);
    at += answer.data.settledCount;
  }
  return entries;
}
