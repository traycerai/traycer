import { readCommunicationGraphPairPage } from "@traycer-clients/shared/host-client/communication-graph-reads";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostCommunicationGraphPairPageResponseV20 } from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { StretchPlace } from "@/lib/comm-graph/held-stretch";

/** The chats on either side of a pair. */
export interface CommGraphPairSides {
  readonly a: string[];
  readonly b: string[];
}

/** One page: what a list of messages shows at once, and what scrolling adds. */
export const COMM_GRAPH_PAIR_PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;

/** The messages two sides sent each other before a place, `null` being now. */
export function readCommGraphPairPage(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly sides: CommGraphPairSides;
  readonly before: StretchPlace | null;
  readonly signal: AbortSignal;
}): Promise<HostCommunicationGraphPairPageResponseV20> {
  const { before, client, epicId, sides, signal } = input;
  return readCommunicationGraphPairPage(
    client,
    "host.communicationGraph.readPairPage",
    {
      epicId,
      sides,
      before,
      maxRows: COMM_GRAPH_PAIR_PAGE_ROWS,
      maxBytes: PAGE_BYTES,
    },
    { responseTimeoutMs: null, signal },
  );
}
