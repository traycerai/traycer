import { useCallback, useEffect, useState } from "react";
import {
  connectorServiceConnected,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";

/**
 * Rereads the services each time the window gets focus, from the returned press
 * until Teams is connected. One reread isn't enough: the server can hear of the
 * new team after the person is back.
 */
export function useRereadAfterAddToTeam(
  services: Pick<ConnectorServicesResult, "data" | "refetch">,
): () => void {
  const { data, refetch } = services;
  const [waiting, setWaiting] = useState(false);
  const teams = data?.connectors.find((row) => row.catalogueId === "teams");
  if (waiting && teams !== undefined && connectorServiceConnected(teams))
    setWaiting(false);
  useEffect(() => {
    if (!waiting) return;
    const reread = () => void refetch();
    window.addEventListener("focus", reread);
    return () => window.removeEventListener("focus", reread);
  }, [waiting, refetch]);
  return useCallback(() => setWaiting(true), []);
}
