import type { UseQueryResult } from "@tanstack/react-query";
import { MANAGED_PROFILE_IDENTITY_CAPABILITY } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { normaliseConfigurationItemsResponse } from "@traycer-clients/shared/environment/configuration-item-os";
import {
  readConfigurationItems,
  type ConfigurationItemRouteKind,
} from "@traycer-clients/shared/environment/configuration-settings";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { useEnvironmentCloudOwnRead } from "@/hooks/environment/use-environment-cloud";

/**
 * One page's read of an environment's items. Every reader of an entry has to ask
 * for the same kinds, so the two are named together, once.
 */
export interface ItemsPage {
  /** What the page's cache entry is kept under. */
  readonly name: string;
  /** Every kind the page draws from. Each is a request of its own. */
  readonly kinds: readonly ConfigurationItemRouteKind[];
}

/**
 * The app reads the items itself from authn on the viewer's sign-in, with no
 * host in the path. Settings resolves a folded profile to the item its account
 * record reads, as authn does. A kind with no per-OS rows answers os null;
 * readers match that as the all-OS row.
 */
export function useEnvironmentItemsQuery<Data>(args: {
  readonly page: ItemsPage;
  readonly environmentId: string;
  readonly enabled: boolean;
  readonly mapItems: (items: readonly ConfigurationItem[]) => Data;
}): UseQueryResult<Data, HostRpcError> {
  const { page, environmentId, mapItems } = args;
  return useEnvironmentCloudOwnRead({
    method: "environment.configuration.items",
    params: { environmentId },
    cacheKeyIdentity: [page.name],
    enabled: args.enabled,
    poll: false,
    read: async (cloud) => {
      const response = normaliseConfigurationItemsResponse(
        await readConfigurationItems(cloud, environmentId, page.kinds, [
          MANAGED_PROFILE_IDENTITY_CAPABILITY,
        ]),
      );
      return mapItems(response.items);
    },
  });
}
