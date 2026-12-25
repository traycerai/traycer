import { useEffect } from "react";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  clearConnectorsPageRequest,
  connectorAnchor,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

/**
 * Moves the Environment pick to the environment a caller opened the Connectors
 * page on, and the page to the service it named. The caller has the
 * environment's id, and which one is Personal is only known once the list has
 * answered. A pick the person made meanwhile stays.
 */
export function useApplyRequestedConnectorsPage(): void {
  const requested = useConnectorsPageStore((state) => state.requested);
  const { environmentId: personalEnvironmentId, resolved } =
    usePersonalEnvironment(requested !== null);
  useEffect(() => {
    if (requested === null || !resolved) return;
    clearConnectorsPageRequest(requested);
    const { acts, followPick } = useSettingsEnvironmentPickStore.getState();
    if (requested.act !== acts) return;
    const { environmentId, catalogueId } = requested;
    followPick(
      requested.act,
      environmentId === personalEnvironmentId
        ? PERSONAL_PICK
        : { kind: "team", environmentId },
    );
    useSettingsSearchStore
      .getState()
      .requestReveal("mcp-servers", connectorAnchor(catalogueId));
  }, [personalEnvironmentId, requested, resolved]);
}
