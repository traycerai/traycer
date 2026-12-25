import { create } from "zustand";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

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
  return `connector-${catalogueId}`;
}
