import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import {
  removedProfilesForProvider,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";

type ProvidersListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>;

const NO_PROFILES: readonly ProviderProfile[] = [];
const NO_REMOVED_PROFILES: readonly RemovedProviderProfile[] = [];

function providersListKey(hostId: string) {
  return hostQueryKeys.method<HostRpcRegistry, "providers.list">(
    hostId,
    "providers.list",
    { native: null },
  );
}

function activeHostId(
  client: HostClient<HostRpcRegistry> | null,
): string | null {
  return client === null ? null : client.getActiveHostId();
}

/**
 * Read at render, never fetched; no observer, since it would lend the entry its
 * options. The caller observes the list, so this re-renders with it.
 */
export function useCachedProvidersList(
  client: HostClient<HostRpcRegistry> | null,
): ProvidersListResponse | undefined {
  const queryClient = useQueryClient();
  const hostId = activeHostId(client);
  return hostId === null
    ? undefined
    : queryClient.getQueryData<ProvidersListResponse>(providersListKey(hostId));
}

export interface CachedProvidersListRead {
  readonly list: ProvidersListResponse | undefined;
  readonly readFailed: boolean;
}

export interface CachedProvidersListSource {
  readonly read: () => CachedProvidersListRead;
  /** Hears a new list and a failed read alike. */
  readonly subscribe: (onChange: () => void) => () => void;
}

/** Never fetches, and the caller is not drawn when the list changes. */
export function useCachedProvidersListSource(
  hostId: string | null,
): CachedProvidersListSource {
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(
    hostId === null ? null : providersListKey(hostId),
  );
  const read = useCallback(() => {
    if (hostId === null) return { list: undefined, readFailed: false };
    const state = queryClient.getQueryState<ProvidersListResponse>(
      providersListKey(hostId),
    );
    return { list: state?.data, readFailed: state?.status === "error" };
  }, [hostId, queryClient]);
  return useMemo(() => ({ read, subscribe }), [read, subscribe]);
}

export interface CachedProviderProfilesRead {
  readonly profiles: readonly ProviderProfile[];
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly readFailed: boolean;
  readonly profileRecordsEnvironmentId?: string;
}

export interface CachedProviderProfilesReader {
  readonly listedProfiles: () => CachedProviderProfilesRead;
  readonly rereadList: () => Promise<void>;
}

/** `listedProfiles` is called when `awaitLogin` settles, after that mutation's own re-read. */
export function useCachedProviderProfilesReader(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
): CachedProviderProfilesReader {
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      listedProfiles: () => {
        const hostId = activeHostId(client);
        if (hostId === null)
          return {
            profiles: NO_PROFILES,
            removedProfiles: NO_REMOVED_PROFILES,
            readFailed: false,
          };
        const key = providersListKey(hostId);
        const list = queryClient.getQueryData<ProvidersListResponse>(key);
        return {
          profiles:
            list?.providers.find(
              (provider) => provider.providerId === providerId,
            )?.profiles ?? NO_PROFILES,
          removedProfiles: removedProfilesForProvider(list, providerId),
          readFailed: queryClient.getQueryState(key)?.status === "error",
          profileRecordsEnvironmentId: list?.profileRecordsEnvironmentId,
        };
      },
      rereadList: async () => {
        const hostId = activeHostId(client);
        if (hostId === null) return;
        await queryClient.invalidateQueries({
          queryKey: providersListKey(hostId),
          exact: true,
        });
      },
    }),
    [client, providerId, queryClient],
  );
}
