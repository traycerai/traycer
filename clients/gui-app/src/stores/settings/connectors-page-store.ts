import { create } from "zustand";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

const CONNECTOR_ANCHOR_PREFIX = "connector-";

/** A service in an environment, which the Connectors page is opened on. */
export interface ConnectorsPageRequest {
  readonly environmentId: string;
  readonly catalogueId: string;
  /** The act that asked: any later one of the person's drops the request. */
  readonly act: number;
}

interface ConnectorsPageStore {
  /** Waits here until the environment's own pick is known. */
  readonly requested: ConnectorsPageRequest | null;
}

export const useConnectorsPageStore = create<ConnectorsPageStore>(() => ({
  requested: null,
}));

/** Opens the page on a service, unless the person picks something else first. */
export function requestConnectorsPage(
  service: Omit<ConnectorsPageRequest, "act">,
): void {
  const act = useSettingsEnvironmentPickStore.getState().startFollow();
  useConnectorsPageStore.setState({ requested: { ...service, act } });
}

/** Ends `request`, and only that one. */
export function clearConnectorsPageRequest(
  request: ConnectorsPageRequest,
): void {
  useConnectorsPageStore.setState((state) =>
    state.requested === request ? { requested: null } : state,
  );
}

/** Where a service stands on the page, as a row or as a tile. */
export function connectorAnchor(catalogueId: string): string {
  return `${CONNECTOR_ANCHOR_PREFIX}${catalogueId}`;
}

/** Runs `onReveal` whenever Settings asks to show a connector on this page. */
export function subscribeConnectorReveal(onReveal: () => void): () => void {
  return useSettingsSearchStore.subscribe((state, previous) => {
    const reveal = state.pendingReveal;
    if (
      reveal !== previous.pendingReveal &&
      reveal?.section === "mcp-servers" &&
      reveal.anchor !== null &&
      reveal.anchor.startsWith(CONNECTOR_ANCHOR_PREFIX)
    ) {
      onReveal();
    }
  });
}
