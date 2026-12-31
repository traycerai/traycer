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
import {
  mapProvidersListToPlugins,
  type PluginsListData,
} from "@/hooks/providers/native-response-map";
import { nativePluginsListParams } from "@/lib/query-keys/providers-native-query-keys";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/** Matches this query's `staleTime`: refresh exactly when it goes stale. */
const PLUGINS_LIST_REFRESH_MS = 30_000;

export function useProvidersPluginsList(args: {
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  readonly account?: ProviderNativeAccountSelector | null;
  readonly enabled: boolean;
}): UseQueryResult<PluginsListData, HostRpcError> {
  const client = useHostClient();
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
    PluginsListData
  >({
    cacheKeyIdentity: ["providers", "native", "plugins"],
    client,
    method: "providers.list",
    params: nativePluginsListParams(listParams),
    requiredHostMethodVersion: () =>
      requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToPlugins({ response }),
    options: {
      enabled: args.enabled,
      staleTime: 30_000,
      // MUST stay false, exactly as on the MCP list and the icon query.
      // `providers.list` is a condition-polled method and condition queries
      // join the table-owned poll BY DEFAULT - and `refetchInterval` fires
      // regardless of `staleTime`, so omitting this re-lists on the shared
      // ~800ms cadence. On Codex that is not a cheap read: every list spawns
      // `codex plugin list --json` for the enabled flags, so the tab would sit
      // there launching a CLI process per tick.
      poll: false,
    },
  });

  // Terminal installs bypass GUI mutations. Neither focus nor reconnect
  // refetches this list, and header refresh targets the classic query.
  // staleTime alone schedules nothing. Refresh every 30 s while visible to
  // pick up outside changes without running the CLI on every table tick.
  const { refetch } = query;
  const enabled = args.enabled;
  useEffect(() => {
    if (!enabled) return;
    return startVisibleInterval({
      tick: () => {
        void refetch();
      },
      intervalMs: PLUGINS_LIST_REFRESH_MS,
      fireOnShow: true,
    });
  }, [enabled, refetch]);

  return query;
}
