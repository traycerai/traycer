import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { useWindowAttended } from "@/hooks/ui/use-window-attended";

const WATCH_MS = 15_000;

/**
 * Reads the environment's connectors again every few seconds while `watching`
 * and the person is at this window, and at once when they come back to it. A
 * teammate or the service's own admin can connect one, and nothing tells the
 * app. A read under way answers every card that asks.
 */
export function useConnectorServicesWatch(
  environmentId: string | null,
  watching: boolean,
): void {
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const attended = useWindowAttended();
  const wasAway = useRef(false);
  useEffect(() => {
    if (!attended) {
      wasAway.current = true;
      return undefined;
    }
    const returned = wasAway.current;
    wasAway.current = false;
    if (!watching || environmentId === null) return undefined;
    const read = (): void => {
      void queries.refetchQueries(
        {
          queryKey: connectorServicesScopeKey(environmentId, viewerId),
          type: "active",
        },
        { cancelRefetch: false },
      );
    };
    if (returned) read();
    const timer = window.setInterval(read, WATCH_MS);
    return () => window.clearInterval(timer);
  }, [attended, environmentId, queries, viewerId, watching]);
}
