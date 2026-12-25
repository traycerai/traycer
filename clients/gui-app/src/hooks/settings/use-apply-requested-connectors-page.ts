import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { connectRefusalLine } from "@/components/settings/environment/connector-refusal";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  clearConnectorsPageRequest,
  connectorAnchor,
  requestBotChoice,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

function pickForEnvironment(
  environments: readonly SettingsEnvironment[],
  environmentId: string,
): EnvironmentPick | null {
  const row = environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  if (row === undefined) return null;
  return row.ownerKind === "user"
    ? PERSONAL_PICK
    : { kind: "team", environmentId };
}

/**
 * Reads an environment's connectors again. Whoever opens the page on a service
 * knows of a change to it that this app may not have read yet.
 */
async function rereadConnectors(
  queries: QueryClient,
  environmentId: string,
): Promise<void> {
  await Promise.all([
    queries.invalidateQueries({
      queryKey: connectorServicesEnvironmentKey(environmentId),
    }),
    queries.invalidateQueries({ queryKey: botConnectorQueryKeys.usagePrefix }),
  ]);
}

/**
 * Moves the Environment pick to the environment a caller opened the Connectors
 * page on, and the page to the service it named. Only an environment the person
 * still has in `environment.list` moves the pick; one they don't have says so,
 * as it does for another account's link. A failed read, or a pick they made
 * meanwhile, drops the request.
 */
export function useApplyRequestedConnectorsPage(): void {
  const queries = useQueryClient();
  const requested = useConnectorsPageStore((state) => state.requested);
  const { data, isPending, isError, isFetching } = useEnvironmentListQuery(
    requested !== null ? "at-once" : false,
  );
  useEffect(() => {
    if (requested === null || isPending) return;
    // A failure that is being read again is not yet an answer.
    if (isError && isFetching) return;
    clearConnectorsPageRequest(requested);
    if (isError) return;
    const { acts, followPick } = useSettingsEnvironmentPickStore.getState();
    if (requested.act !== acts) return;
    const pick = pickForEnvironment(data.environments, requested.environmentId);
    if (pick === null) {
      toast(connectRefusalLine("environment_not_found"));
      return;
    }
    followPick(requested.act, pick);
    useSettingsSearchStore
      .getState()
      .requestReveal("mcp-servers", connectorAnchor(requested.catalogueId));
    const reread = rereadConnectors(queries, requested.environmentId);
    // The choice opens on what is there now, not on what was read before.
    if (requested.addToBot === true)
      void reread.then(() => requestBotChoice(requested));
  }, [data, isError, isFetching, isPending, queries, requested]);
}
