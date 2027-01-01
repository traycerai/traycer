import { recoverConnectorTimeout } from "./use-connector-arrival";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { UseMutationResult } from "@tanstack/react-query";
import {
  useMutation,
  useQueryClient,
  type Mutation,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type {
  ProviderMcpServer,
  ProviderNativeAccountSelector,
  ProviderNativeScope,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useHostClient } from "@/lib/host";
import {
  isProviderNativeRpcError,
  mapProvidersListToMcpDiscover,
  type McpDiscoverData,
  type McpListData,
} from "@/hooks/providers/native-response-map";
import { providersMutationKeys } from "@/lib/query-keys";
import {
  nativeMcpDiscoverParams,
  providersNativeQueryKeys,
} from "@/lib/query-keys/providers-native-query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";

export type McpDiscoverVariables = {
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  readonly account?: ProviderNativeAccountSelector | null | "environment";
  readonly serverName: string;
  readonly forceRefresh: boolean;
  /** Starts the failure toast when the asked computer itself answered it. */
  readonly failurePrefix?: string;
};

interface McpDiscoverContext {
  readonly hostId: string | null;
  readonly server: ProviderMcpServer | undefined;
  readonly listParams: {
    readonly providerId: ProviderId;
    readonly scope: ProviderNativeScope;
    readonly workspaceRoot: string | null;
    readonly account?: ProviderNativeAccountSelector | null | "environment";
  };
}

/**
 * Discovers tools/schemas/instructions for one server via `providers.list`
 * with `native.kind: "mcpDiscover"` and merges the returned row into the
 * semantic mcp list cache.
 */
export function useProvidersMcpDiscover(): UseMutationResult<
  McpDiscoverData,
  HostRpcError,
  McpDiscoverVariables,
  McpDiscoverContext
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useMutation<
    McpDiscoverData,
    HostRpcError,
    McpDiscoverVariables,
    McpDiscoverContext
  >({
    mutationKey: providersMutationKeys.mcpDiscover(),
    mutationFn: async (variables) => {
      const params = nativeMcpDiscoverParams(variables);
      const response =
        (variables.account !== undefined && variables.account !== null) ||
        variables.providerId === "antigravity"
          ? await client.requestWithSignalRequiringHostMethodVersion(
              "providers.list",
              params,
              undefined,
              variables.account === "environment"
                ? CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION
                : ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
            )
          : await client.request("providers.list", params);
      return mapProvidersListToMcpDiscover({ response });
    },
    onMutate: (variables) => {
      const hostId = client.getActiveHostId();
      const listParams = {
        providerId: variables.providerId,
        scope: variables.scope,
        workspaceRoot: variables.workspaceRoot,
        account: variables.account,
      };
      const list = queryClient.getQueryData<McpListData>(
        providersNativeQueryKeys.mcpList(hostId, listParams),
      );
      return {
        hostId,
        listParams,
        server: list?.servers.find(
          (server) => server.name === variables.serverName,
        ),
      };
    },
    onSuccess: (data, variables, ctx) => {
      if (ctx.hostId === null) return;
      const listKey = providersNativeQueryKeys.mcpList(
        ctx.hostId,
        ctx.listParams,
      );
      const previous = queryClient.getQueryData<McpListData>(listKey);
      if (
        previous === undefined ||
        previous.servers.find(
          (server) => server.name === variables.serverName,
        ) !== ctx.server
      ) {
        // A changed target row takes priority; identical polls and other rows
        // do not block this probe. Never seed a complete catalog from one row.
        // Only an existing, eligible list query can refetch here.
        void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
        return;
      }
      const error = queryClient.getQueryState<McpListData, HostRpcError>(
        listKey,
      )?.error;
      const refreshError = error ?? previous.refreshError;
      const found = previous.servers.some(
        (server) => server.name === data.server.name,
      );
      queryClient.setQueryData<McpListData>(listKey, {
        notices: previous.notices,
        coverage: previous.coverage,
        servers: found
          ? previous.servers.map((server) =>
              server.name === data.server.name ? data.server : server,
            )
          : [...previous.servers, data.server],
        refreshError,
        ...(refreshError !== null && {
          answeredSince: [
            ...(error === null ? (previous.answeredSince ?? []) : []),
            data.server.name,
          ],
        }),
      });
      if (refreshError !== null) {
        // Manual writes clear Query's error and invalidation. Preserve both
        // the warning and eligibility for a complete read on the next mount.
        void queryClient.invalidateQueries({
          queryKey: listKey,
          exact: true,
          refetchType: "none",
        });
      }
    },
    onError: (error, variables, ctx) => {
      if (ctx && ctx.hostId !== null) {
        const queryKey = providersNativeQueryKeys.mcpList(
          ctx.hostId,
          ctx.listParams,
        );
        if (
          isProviderNativeRpcError(error) &&
          error.nativeCode === "server_not_found"
        )
          void queryClient.invalidateQueries({ queryKey, exact: true });
        else if (ctx.listParams.account === "environment" && ctx.server)
          void recoverConnectorTimeout(
            queryClient,
            queryKey,
            ctx.server,
            error,
          );
      }
      const from = isProviderNativeRpcError(error)
        ? (variables.failurePrefix ?? "")
        : "";
      toastFromHostError(error, `${from}Couldn't refresh MCP server tools.`);
    },
  });
}

function askedAgain({ state }: Mutation) {
  const variables = state.variables as McpDiscoverVariables | undefined;
  const context = state.context as McpDiscoverContext | undefined;
  return {
    hostId: context?.hostId ?? null,
    providerId: variables?.providerId,
    scope: variables?.scope,
    serverName: variables?.serverName,
  };
}

/** The providers of this computer asked again about a server, until they answer. */
export function useProvidersAskedAgain(
  serverName: string | undefined,
): readonly ProviderId[] {
  const hostId = useRequesterHostId(useHostClient());
  const asked = useMutationStateOf(
    { mutationKey: providersMutationKeys.mcpDiscover(), status: "pending" },
    askedAgain,
  );
  return asked.flatMap((ask) =>
    ask.providerId !== undefined &&
    ask.hostId === hostId &&
    ask.scope === "global" &&
    ask.serverName === serverName
      ? [ask.providerId]
      : [],
  );
}
