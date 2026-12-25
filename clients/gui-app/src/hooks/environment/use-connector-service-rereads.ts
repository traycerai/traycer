import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { connectorServiceConnection } from "@traycer/protocol/environment/connector-installs";
import { linearNeed } from "@traycer/protocol/environment/linear-standing";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/** How often the services are read while a row waits for something in Linear. */
const WAITING_POLL_MS = 5_000;

/**
 * Keeps the Connectors page in step with what is done on a service's own page:
 * it rereads each time the person returns to the app and, while Linear waits
 * for an admin, an approval or its teams, every few seconds on screen. The
 * server can hear of the change after the person is back.
 *
 * A Connect view rereads on a return only from the returned press until Teams
 * is connected: its Connect is out of reach during a read.
 */
export function useConnectorServiceRereads(
  environmentId: string | null,
  services: ConnectorServicesResult,
  visiting: boolean,
): () => void {
  const { data, readAt } = services;
  const queries = useQueryClient();
  const runner = useRunnerHostOrNull();
  const [addingToTeam, setAddingToTeam] = useState(false);
  const teams = data?.connectors.find((row) => row.catalogueId === "teams");
  if (
    addingToTeam &&
    teams !== undefined &&
    connectorServiceConnection(teams) === "connected"
  )
    setAddingToTeam(false);

  const reread = useEffectEvent(async () => {
    const moved = await services.reread();
    if (!moved || environmentId === null) return;
    // The servers and bots on screen were read for the rows as they were.
    invalidateConfigurationReads(queries, environmentId, [
      "environment.configuration.mcpServers.list",
      "environment.configuration.items",
    ]);
    await invalidateBotConnectorSettings(queries);
  });

  const onReturn = !visiting || addingToTeam;
  useEffect(() => {
    if (!onReturn) return;
    const returned = (): void => void reread();
    window.addEventListener("focus", returned);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) returned();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", returned);
    };
  }, [onReturn, runner]);

  const waits =
    !visiting &&
    data?.connectors.some((row) => linearNeed(row, readAt) !== null) === true;
  useEffect(() => {
    if (!waits) return;
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void reread();
    }, WAITING_POLL_MS);
    return () => window.clearInterval(poll);
  }, [waits]);

  return useCallback(() => setAddingToTeam(true), []);
}
