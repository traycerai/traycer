import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import {
  endKeptSave,
  keptProviderSaves,
  keptSavesOn,
  type KeptSave,
} from "@/lib/environment/kept-saves";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  commitAuthoritativeProvidersList,
  invalidateProviderDependents,
} from "@/hooks/providers/commit-authoritative-providers-list";

type ProvidersListRequest = RequestOfMethod<HostRpcRegistry, "providers.list">;
type ProvidersListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>;

type RefreshContext = {
  readonly hostId: string | null;
  /** What the pages drew over the list at the press. */
  readonly kept: readonly KeptSave<ProvidersListResponse>[];
};

/**
 * Returns a function that force-refreshes provider auth for the active host,
 * then invalidates harness availability that provider changes can affect.
 * Resolves once the triggered work settles so the caller can drive a spinner.
 */
export function useRefreshProviders(): () => Promise<void> {
  return useRefreshProvidersForClient(useHostClient());
}

/**
 * Environment-page variant of {@link useRefreshProviders}: fences the forced
 * probe with `expectedEnvironmentId` so a computer that left the environment
 * refuses the refresh instead of returning another environment's providers,
 * and exposes `isRefreshing` while the forced probe is in flight.
 */
export function useRefreshEnvironmentProviders(expectedEnvironmentId: string): {
  readonly refresh: () => Promise<void>;
  readonly isRefreshing: boolean;
} {
  return useRefreshProvidersMutation(useHostClient(), expectedEnvironmentId);
}

/**
 * Client-scoped form of {@link useRefreshProviders}: the host is whichever one
 * `client` addresses, so a composer-bound surface (the model picker's refresh
 * button) refreshes the host its turns run on rather than the app-wide active
 * host. `null` is "no host resolved yet" and the returned function is a no-op.
 *
 * FORCED, not invalidated, and that is the whole point. A plain `providers.list`
 * refetch serves the last-known verdict, TTL-stale included, while the host
 * re-probes in the background (`nonBlockingAuth`) - and for a Codex sign-in
 * kept in unchanged files it does not ask again at all - so invalidating the
 * query after the user fixed a credential out-of-band re-rendered the
 * signed-out verdict it had just been shown. Only `forceAuthRefresh: true` bypasses the
 * host's cache and poison and answers with a fresh probe.
 */
export function useRefreshProvidersForClient(
  client: HostClient<HostRpcRegistry> | null,
): () => Promise<void> {
  return useRefreshProvidersMutation(client, null).refresh;
}

function useRefreshProvidersMutation(
  client: HostClient<HostRpcRegistry> | null,
  expectedEnvironmentId: string | null,
): {
  readonly refresh: () => Promise<void>;
  readonly isRefreshing: boolean;
} {
  const queryClient = useQueryClient();
  const mutation = useHostMutation<
    HostRpcRegistry,
    "providers.list",
    RefreshContext
  >({
    client,
    method: "providers.list",
    mapVariables: (variables: ProvidersListRequest) => variables,
    options: {
      mutationKey: providersMutationKeys.refresh(),
      onMutate: () => {
        const hostId = client?.getActiveHostId() ?? null;
        return {
          hostId,
          kept: hostId === null ? [] : keptSavesOn(keptProviderSaves, hostId),
        };
      },
      onSuccess: async (data: ProvidersListResponse, _variables, ctx) => {
        if (ctx.hostId === null) return;
        if (expectedEnvironmentId !== null) {
          // Do not populate the unscoped `providersListQueryKey` cache with an
          // environment-fenced answer; the environment page's own fenced query
          // owns that entry, so only invalidate dependent catalogs here.
          await invalidateProviderDependents(queryClient, ctx.hostId);
          return;
        }
        // Drops the harness catalogs alongside the list, which is what makes
        // good on this hook's contract under auto-enablement: a refresh can
        // now change which providers are available at all - a terminal
        // sign-in completing is observed exactly here - so the catalogs must
        // move with it. `PROVIDER_INVALIDATIONS` already names both, and the
        // commit helper invalidates every entry except `providers.list`, so
        // this single call covers it. Invalidating them again here would
        // re-stale what it just refetched.
        //
        // The person asked for what the computer has. It may have answered from
        // before a save made since the press, so that one stays drawn.
        for (const save of ctx.kept) endKeptSave(keptProviderSaves, save);
        await commitAuthoritativeProvidersList({
          queryClient,
          hostId: ctx.hostId,
          update: () => data,
        });
      },
      onError: (error) =>
        toastFromHostError(error, "Couldn't refresh providers."),
    },
  });

  // Depend on the stable `mutateAsync`, NOT the whole `mutation` object - the
  // latter is a fresh reference every render, which made this callback (and thus
  // the providers panel's `onRefresh`) churn on every render and re-render the
  // refresh control on each provider-fetch tick.
  const { mutateAsync } = mutation;
  const refresh = useCallback(async () => {
    const hostId = client?.getActiveHostId() ?? null;
    if (hostId === null) return;
    if (expectedEnvironmentId === null) {
      getConditionPollEpisodeCoordinator(queryClient).resetQueryByKey(
        hostQueryKeys.method<HostRpcRegistry, "providers.list">(
          hostId,
          "providers.list",
          { native: null },
        ),
      );
      await mutateAsync({ forceAuthRefresh: true, native: null });
      return;
    }
    await mutateAsync({
      forceAuthRefresh: true,
      native: null,
      expectedEnvironmentId,
    });
  }, [client, expectedEnvironmentId, mutateAsync, queryClient]);

  return { refresh, isRefreshing: mutation.isPending };
}
