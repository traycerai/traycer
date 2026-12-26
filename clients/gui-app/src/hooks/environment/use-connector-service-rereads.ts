import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  connectorServiceConnection,
  githubRequestGoesOn,
} from "@traycer/protocol/environment/connector-installs";
import { githubAccountView } from "@traycer/protocol/environment/github-account-view";
import { linearNeed } from "@traycer/protocol/environment/linear-standing";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  connectorPressRuns,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { useAppReturn } from "@/hooks/use-app-return";

/** How often the services are read while a row waits for something in Linear. */
const WAITING_POLL_MS = 5_000;

/** GitHub watches active requests itself. A suspended account can change on its own page. */
function readsOnReturn(data: ConnectorServicesResult["data"]): boolean {
  if (data === undefined) return true;
  return data.connectors.some(
    (row) =>
      !("github" in row) ||
      row.github.accounts.some(
        (account) =>
          githubAccountView(account, row.github, null).action?.kind === "open",
      ),
  );
}

/**
 * Keeps the Connectors page in step with what is done on a service's own page:
 * it rereads each time the person returns to the app and, while Linear waits
 * for an admin, an approval or its teams, every few seconds on screen. The
 * server can hear of the change after the person is back.
 *
 * A Connect view rereads on a return only from the returned press until Teams
 * is connected.
 */
export function useConnectorServiceRereads(
  environmentId: string | null,
  services: ConnectorServicesResult,
  visiting: boolean,
): () => void {
  const { data, readAt } = services;
  const queries = useQueryClient();
  const [addingToTeam, setAddingToTeam] = useState(false);
  const teams = data?.connectors.find((row) => row.catalogueId === "teams");
  if (
    addingToTeam &&
    teams !== undefined &&
    connectorServiceConnection(teams) === "connected"
  )
    setAddingToTeam(false);

  const watched = addingToTeam || (!visiting && readsOnReturn(data));
  const refreshDependents = (): void => {
    if (environmentId === null) return;
    invalidateConfigurationReads(queries, environmentId, [
      "environment.configuration.mcpServers.list",
      "environment.configuration.items",
    ]);
    void invalidateBotConnectorSettings(queries);
  };

  // A pending GitHub request can start the shared read on visibility, before
  // focus, or on its own timer. Watch the answer whichever read won the race.
  const githubReading = data?.connectors.some(
    (row) => "github" in row && row.github.accounts.some(githubRequestGoesOn),
  );
  const previous = useRef<typeof data>(undefined);
  const refresh = useEffectEvent(refreshDependents);
  useEffect(() => {
    const before = previous.current;
    previous.current = watched && githubReading ? data : undefined;
    if (before !== undefined && data !== undefined && before !== data)
      refresh();
  }, [data, watched, githubReading]);

  const reread = async (): Promise<void> => {
    const moved = await services.reread();
    if (moved && !githubReading) refreshDependents();
  };
  const rereadNow = useEffectEvent(reread);
  // An open sign-in asks for its own state on each return, which counts as a
  // press and may read no services. The return's read waits for its end.
  const owed = useRef(false);
  useAppReturn(watched, () => {
    if (connectorPressRuns(queries)) owed.current = true;
    else void reread();
  });
  useEffect(() => {
    if (!watched) return;
    const stop = queries.getMutationCache().subscribe(() => {
      if (!owed.current || connectorPressRuns(queries)) return;
      owed.current = false;
      void rereadNow();
    });
    return () => {
      owed.current = false;
      stop();
    };
  }, [watched, queries]);

  const waits =
    !visiting &&
    data?.connectors.some((row) => linearNeed(row, readAt) !== null) === true;
  useEffect(() => {
    if (!waits) return;
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void rereadNow();
    }, WAITING_POLL_MS);
    return () => window.clearInterval(poll);
  }, [waits]);

  return useCallback(() => setAddingToTeam(true), []);
}
