import type { QueryKey, UseQueryResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useEnvironmentItemsQuery,
  type ItemsPage,
} from "@/hooks/environment/use-environment-items-query";
import type { HostRpcRegistry } from "@/lib/host";

export type ConfigurationItem = ResponseOfMethod<
  HostRpcRegistry,
  "environment.configuration.items"
>["items"][number] & {
  /** Key stored on the service when it differs from the projected canonical `key`. */
  readonly storedKey?: string;
};

/** Where {@link useConfigurationItemsQuery} keeps one page's items. */
export function configurationItemsQueryKey(
  page: ItemsPage,
  environmentId: string,
  viewerId: string,
): QueryKey {
  return environmentCloudQuery(
    "environment.configuration.items",
    { environmentId },
    viewerId,
    [page.name],
  ).queryKey;
}

/**
 * One page's projection of its own read of the configuration the page shows;
 * the configuration revision moves it.
 */
export function useConfigurationItemsQuery<Data>(
  page: ItemsPage,
  mapItems: (items: readonly ConfigurationItem[]) => Data,
): UseQueryResult<Data, HostRpcError> {
  const source = useConfigurationSource();
  return useEnvironmentItemsQuery({
    page,
    environmentId: source.kind === "pool" ? source.environmentId : "",
    enabled: source.kind === "pool",
    mapItems,
  });
}
