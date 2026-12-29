import { useEffect, useEffectEvent } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type {
  ProviderNativeAccountSelector,
  ProviderNativeScope,
} from "@traycer/protocol/host/provider-native-schemas";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import {
  mapProvidersListToMcpServers,
  type McpListData,
} from "@/hooks/providers/native-response-map";
import { nativeMcpListParams } from "@/lib/query-keys/providers-native-query-keys";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

const MCP_LIST_PENDING_REFRESH_MS = 800;

export function useProvidersMcpList(args: {
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  /** The environment read has no native account, even the Terminal one. */
  readonly account?: ProviderNativeAccountSelector | null | "environment";
  readonly enabled: boolean;
  /** False leaves asking again while a server is discovered to another reader. */
  readonly polls?: boolean | readonly string[];
}): UseQueryResult<McpListData, HostRpcError> {
  const client = useHostClient();
  const listParams = {
    providerId: args.providerId,
    scope: args.scope,
    workspaceRoot: args.workspaceRoot,
  };
  const requiresAccountFloor =
    (args.account !== undefined && args.account !== null) ||
    args.providerId === "antigravity";
  const query = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    McpListData
  >({
    // Semantic suffix: independent of deleted providers.mcpList method name.
    cacheKeyIdentity: ["providers", "native", "mcp"],
    client,
    method: "providers.list",
    params: nativeMcpListParams({ ...listParams, account: args.account }),
    requiredHostMethodVersion: () => {
      if (args.account === "environment" && args.providerId !== "antigravity")
        return CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION;
      return requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null;
    },
    mapResponse: ({ response }) => {
      // Some hosts accept the account field but require a selected account.
      const native = response.native;
      if (
        args.account === "environment" &&
        native &&
        !native.ok &&
        native.code === "unsupported_action"
      )
        return { servers: [], notices: [], coverage: null, refreshError: null };
      return mapProvidersListToMcpServers({ response });
    },
    options: {
      enabled: args.enabled,
      staleTime: 30_000,
      // Opt out of the table-owned condition polling for `providers.list`:
      // that policy classifies the CLASSIC response shape, while this query
      // caches a mapped MCP shape under its own `cacheKeyIdentity`. The
      // pending cadence below stands in for it.
      poll: false,
    },
  });

  // Table-owned polling can't serve this query (see `poll: false` above) and
  // the host-query layer owns `refetchInterval`, so the pending cadence is
  // driven here while any server is still discovering or connecting.
  const { refetch } = query;
  const servers = query.data?.servers;
  const scope = typeof args.polls === "object" ? args.polls : null;
  const pending = (servers ?? []).filter(
    (server) =>
      (!scope || scope.includes(server.name)) &&
      (server.discoveryPending || server.status === "connecting"),
  );
  const polling = args.enabled && args.polls !== false && pending.length > 0;
  const work = scope
    ? JSON.stringify(pending.map((row) => row.discoveryId ?? row.name))
    : null;
  const deadline = useEffectEvent(() =>
    Math.max(...pending.map((row) => row.recoveryUntil ?? Date.now() + 60_000)),
  );
  useEffect(() => {
    if (!polling) return;
    const until = deadline();
    let failures = 0;
    let reading = false;
    const stop = startVisibleInterval({
      tick: () => {
        if (reading) return;
        reading = true;
        // Join a pending read instead of restarting it every polling tick.
        void refetch({ cancelRefetch: false }).then((result) => {
          reading = false;
          failures = result.isError ? failures + 1 : 0;
          if (work !== null && (failures >= 2 || Date.now() >= until)) stop();
        });
      },
      intervalMs: MCP_LIST_PENDING_REFRESH_MS,
      fireOnShow: true,
    });
    return stop;
  }, [polling, work, refetch]);

  return query;
}
