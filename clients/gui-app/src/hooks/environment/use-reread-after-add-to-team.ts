import { useCallback, useEffect, useState } from "react";
import {
  connectorServiceConnected,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * Rereads the services each time the person returns to the app, from the
 * returned press until Teams is connected. One reread isn't enough: the server
 * can hear of the new team after the person is back.
 */
export function useRereadAfterAddToTeam(
  services: Pick<ConnectorServicesResult, "data" | "refetch">,
): () => void {
  const { data, refetch } = services;
  const runner = useRunnerHostOrNull();
  const [waiting, setWaiting] = useState(false);
  const teams = data?.connectors.find((row) => row.catalogueId === "teams");
  if (waiting && teams !== undefined && connectorServiceConnected(teams))
    setWaiting(false);
  useEffect(() => {
    if (!waiting) return;
    const reread = () => void refetch();
    window.addEventListener("focus", reread);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) reread();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", reread);
    };
  }, [waiting, runner, refetch]);
  return useCallback(() => setWaiting(true), []);
}
