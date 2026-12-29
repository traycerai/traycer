import { useEffect } from "react";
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
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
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
      // The built-in poller expects the classic providers.list response.
      // This query caches mapped MCP rows and watches their pending flags.
      poll: false,
    },
  });

  const { refetch } = query;
  const scope = typeof args.polls === "object" ? args.polls : null;
  const pending = query.data?.servers.some(
    (server) =>
      (!scope || scope.includes(server.name)) &&
      (server.discoveryPending || server.status === "connecting"),
  );
  const polling = args.enabled && args.polls !== false && pending;
  // A force can queue behind another discovery. Follow the host's pending
  // flag and restart on success even if the listing itself hasn't changed.
  const failed = scope !== null && query.isError;
  useEffect(() => {
    if (!polling) return;
    let reading = false;
    const tick = () => {
      if (reading) return;
      reading = true;
      void refetch({ cancelRefetch: false }).then((result) => {
        reading = false;
        if (failed && result.isError) stop();
      });
    };
    const stop = startVisibleInterval({
      tick,
      intervalMs: MCP_LIST_PENDING_REFRESH_MS,
      fireOnShow: !failed,
    });
    if (!failed) return stop;
    // After two failures, leave only the catch-up on show.
    const unsubscribe = subscribeDocumentVisibility(() => {
      if (isDocumentVisible()) tick();
    });
    return () => {
      stop();
      unsubscribe();
    };
  }, [polling, failed, refetch]);

  return query;
}
