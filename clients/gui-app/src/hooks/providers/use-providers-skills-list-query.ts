import { useEffect } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type {
  ProviderNativeAccountSelector,
  ProviderNativeScope,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  mapProvidersListToSkills,
  type SkillsListData,
} from "@/hooks/providers/native-response-map";
import { nativeSkillsListParams } from "@/lib/query-keys/providers-native-query-keys";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/** Matches this query's `staleTime`: refresh exactly when it goes stale. */
const SKILLS_LIST_REFRESH_MS = 30_000;

export function useProvidersSkillsList(args: {
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  readonly account?: ProviderNativeAccountSelector | null;
  readonly enabled: boolean;
}): UseQueryResult<SkillsListData, HostRpcError> {
  const client = useHostClient();
  const readiness = useReactiveHostReadiness(client);
  const listParams = {
    providerId: args.providerId,
    scope: args.scope,
    workspaceRoot: args.workspaceRoot,
    account: args.account,
  };
  const requiresAccountFloor =
    (args.account !== undefined && args.account !== null) ||
    args.providerId === "antigravity";
  const query = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    SkillsListData
  >({
    cacheKeyIdentity: ["providers", "native", "skills"],
    client,
    method: "providers.list",
    params: nativeSkillsListParams(listParams),
    requiredHostMethodVersion: () =>
      requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToSkills({ response }),
    options: {
      enabled: args.enabled,
      staleTime: 30_000,
      // Same reason as the plugins list: `providers.list` is condition-polled
      // and condition queries join the table-owned poll BY DEFAULT.
      // `refetchInterval` fires regardless of `staleTime`, so omitting this
      // would re-list on the shared ~800ms cadence.
      poll: false,
    },
  });

  // Opting out of the table poll removed the last thing that refetched this.
  // Mutations update the cache themselves, but skills also change outside
  // the GUI (npx skills, a terminal, another provider tab) and nothing else
  // would notice: the app's QueryClient sets refetchOnWindowFocus/Reconnect
  // false, and the Providers header refresh only targets the classic
  // `{ native: null }` query.
  const { refetch } = query;
  const enabled = args.enabled;
  useEffect(() => {
    if (!enabled || !readiness.isReady) return;
    return startVisibleInterval({
      tick: () => {
        void refetch();
      },
      intervalMs: SKILLS_LIST_REFRESH_MS,
      fireOnShow: true,
    });
  }, [enabled, readiness.isReady, refetch]);

  return query;
}
