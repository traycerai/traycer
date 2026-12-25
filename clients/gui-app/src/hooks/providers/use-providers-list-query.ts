import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type HostQueryResult,
} from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useProvidersChangedHost } from "@/hooks/providers/use-providers-changed-host";
import type { QueryActivityOptions } from "@/hooks/harnesses/use-gui-harness-catalog";

const PROVIDERS_LIST_REFRESH_MS = 15 * 60 * 1_000;

type ProvidersListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>;

type ProvidersListQueryResult = HostQueryResult<ProvidersListResponse>;

export function useProvidersList(
  activity: QueryActivityOptions,
): ProvidersListQueryResult {
  return useProvidersListForClient(useHostClient(), activity);
}

/** Client-scoped variant - lets a caller outside `HostRuntimeContext` (e.g.
 *  the picker's globally-mounted "Add a profile" flow host, resolving a
 *  transient client for a captured tab host id) target an explicit host
 *  instead of the app-wide default. */
export function useProvidersListForClient(
  client: HostClient<HostRpcRegistry> | null,
  activity: QueryActivityOptions,
): ProvidersListQueryResult {
  // `providers.list` is answered by the client's own computer, so its key and
  // its change stream name the same host. Only a read an invalidation would
  // refetch holds that stream open.
  const hostId = useReactiveHostReadiness(client).hostId;
  useProvidersChangedHost(
    activity.enabled && activity.subscribed ? hostId : null,
  );
  return useHostQuery<HostRpcRegistry, "providers.list">({
    cacheKeyIdentity: undefined,
    client,
    method: "providers.list",
    params: { native: null },
    options: {
      enabled: activity.enabled,
      subscribed: activity.subscribed,
      staleTime: PROVIDERS_LIST_REFRESH_MS,
    },
  });
}

function withoutUsageTimes(list: ProvidersListResponse): ProvidersListResponse {
  return {
    ...list,
    providers: list.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((profile) => ({
        ...profile,
        usageUpdatedAt: null,
      })),
    })),
  };
}

/**
 * `providers.list` as other readers' requests leave it, for a chat that stays
 * mounted behind the screen: it asks for nothing itself. Without the times the
 * accounts' usage last moved: those change at the end of every turn, and a
 * list that is equal without them stays the same object.
 */
export function useFollowedProvidersList(
  client: HostClient<HostRpcRegistry> | null,
  follows: boolean,
): ProvidersListResponse | undefined {
  return useHostQuery<HostRpcRegistry, "providers.list", ProvidersListResponse>(
    {
      cacheKeyIdentity: undefined,
      client,
      method: "providers.list",
      params: { native: null },
      options: {
        enabled: false,
        subscribed: follows,
        staleTime: PROVIDERS_LIST_REFRESH_MS,
        select: withoutUsageTimes,
      },
    },
  ).data;
}
