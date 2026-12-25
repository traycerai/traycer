import { useEffect } from "react";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  clearConnectorsPageRequest,
  connectorAnchor,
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
 * Moves the Environment pick to the environment a caller opened the Connectors
 * page on, and the page to the service it named. Only an environment the person
 * still has in `environment.list` moves the pick; a failed read, an environment
 * they left, or a pick they made meanwhile drops the request without revealing.
 */
export function useApplyRequestedConnectorsPage(): void {
  const requested = useConnectorsPageStore((state) => state.requested);
  const { data, isPending, isError } = useEnvironmentListQuery(
    requested !== null,
  );
  useEffect(() => {
    if (requested === null || isPending) return;
    clearConnectorsPageRequest(requested);
    if (isError) return;
    const { acts, followPick } = useSettingsEnvironmentPickStore.getState();
    if (requested.act !== acts) return;
    const pick = pickForEnvironment(data.environments, requested.environmentId);
    if (pick === null) return;
    followPick(requested.act, pick);
    useSettingsSearchStore
      .getState()
      .requestReveal("mcp-servers", connectorAnchor(requested.catalogueId));
  }, [data, isError, isPending, requested]);
}
