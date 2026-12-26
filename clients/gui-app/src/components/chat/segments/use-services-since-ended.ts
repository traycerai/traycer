import { useEffect } from "react";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import type { EndedConnection } from "./connector-ended";
import type { ProposalServicesRead } from "./connector-proposal-policy";

/**
 * The connectors as a card may use them. A list read before the card of an
 * ended connection stood there can still say "connected", and nothing tells
 * the app, so that card waits for a list of its own.
 */
export function useServicesSinceEnded(
  ended: EndedConnection | undefined,
  read: ProposalServicesRead,
  { isFetchedAfterMount, refetch }: ConnectorServicesResult,
): ProposalServicesRead {
  const waits =
    ended !== undefined && read.kind === "success" && !isFetchedAfterMount;
  useEffect(() => {
    if (waits) void refetch();
  }, [waits, refetch]);
  return waits ? { kind: "pending" } : read;
}
