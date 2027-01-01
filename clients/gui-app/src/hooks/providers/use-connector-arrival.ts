import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isResponseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useRef } from "react";
import type { McpListData } from "./native-response-map";
import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useHostClient } from "@/lib/host";
import { listActivity } from "@/lib/list-reads";
import { providersMutationKeys } from "@/lib/query-keys";
import {
  nativeMcpDiscoverParams,
  providersNativeQueryKeys,
} from "@/lib/query-keys/providers-native-query-keys";

export function useSupportsConnectorArrival(): boolean {
  const version = useHostNegotiatedMethodVersion(
    useHostClient(),
    "providers.list",
  );
  return (
    !!version &&
    negotiatedVersionMeetsRequirement(
      version,
      CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION,
    )
  );
}

interface Target {
  readonly providerId: ProviderId;
  readonly serverId: string;
  readonly discoveryId: string | undefined;
  readonly name: string;
  readonly using: readonly ProviderId[];
}

export function useConnectorArrivalPending(
  serverId: string,
  name: string | undefined,
): boolean {
  const hostId = useRequesterHostId(useHostClient());
  return (
    useIsMutatingOf({
      mutationKey: providersMutationKeys.connectorArrival(hostId),
      predicate: ({ state }) => {
        const target = state.variables as Target | undefined;
        return target?.serverId === serverId && target.name === name;
      },
    }) > 0
  );
}

/** Hand a timed-out force to the mounted readers of this server only. */
export async function recoverConnectorTimeout(
  queries: QueryClient,
  queryKey: QueryKey,
  target: Pick<McpListData["servers"][number], "name" | "discoveryId">,
  error: Error,
) {
  if (
    !isResponseTimeoutMessage(error.message) &&
    error.message !==
      "Remote unary 'providers.list' timed out awaiting a response"
  )
    return;
  const query = queries
    .getQueryCache()
    .find<McpListData, HostRpcError>({ queryKey, exact: true });
  if (!query) return;
  if (query.state.fetchStatus === "fetching")
    await query.promise?.catch(() => undefined);
  if (!query.isActive()) return;
  const { data, error: listError } = query.state;
  if (!data) return;
  const row = data.servers.find((s) => s.name === target.name);
  if (!row || row.discoveryId !== target.discoveryId) return;
  const pending = { ...row, discoveryPending: true };
  const next = {
    ...data,
    servers: data.servers.map((s) => (s === row ? pending : s)),
  };
  const refreshError = listError ?? data.refreshError;
  if (refreshError === null) {
    queries.setQueryData(queryKey, next);
    return;
  }
  // The Tools panel reads isError. Marking a row pending must also keep
  // the failed list status until a complete read succeeds.
  query.setState({
    data: { ...next, refreshError, ...(listError && { answeredSince: [] }) },
  });
  await queries.invalidateQueries({
    queryKey,
    exact: true,
    refetchType: "none",
  });
}

const read = "host-relay:page";

/** A page discovery has no manual Retry spinner or toast. Older hosts can
 * decline it and keep serving the ordinary list, including pending polls. */
export function useConnectorArrival(hostId: string | null) {
  const requested = useRef(new Set<string>());
  const client = useHostClient();
  const queries = useQueryClient();
  const queued = useRef(new WeakSet<object>());
  const { mutate } = useMutation({
    mutationKey: providersMutationKeys.connectorArrival(hostId),
    retry: false,
    mutationFn: async ({ providerId, name: serverName }: Target) => {
      if (hostId === null || client.getActiveHostId() !== hostId) return;

      listActivity.count(read, "trigger", 1);
      const { native } =
        await client.requestWithSignalRequiringHostMethodVersion(
          "providers.list",
          nativeMcpDiscoverParams({
            scope: "global",
            workspaceRoot: null,
            account: "environment",
            providerId,
            serverName,
            forceRefresh: true,
          }),
          undefined,
          CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION,
        );
      if (native?.ok && native.kind === "mcpDiscover") {
        const id = native.server.discoveryId;
        if (id) requested.current.add(id);
      }
      return native !== null;
    },
    onSettled: async (discovered, error, target) => {
      if (hostId === null || (!discovered && !error)) return;

      // The host shares the discovery but each provider applies its own
      // switches and deny rules. A slow server needn't hold up its siblings.
      await Promise.all(
        target.using.map(async (providerId) => {
          const queryKey = providersNativeQueryKeys.mcpList(hostId, {
            providerId,
            scope: "global",
            workspaceRoot: null,
            account: "environment",
          });
          if (error)
            return recoverConnectorTimeout(queries, queryKey, target, error);
          const filters = { queryKey, exact: true };
          const query = queries.getQueryCache().find(filters);
          if (!query) return;
          // An earlier poll can still install the old rows. Let it finish
          // before asking again, even if it was the very first read.
          const pending = query.promise;
          if (query.state.fetchStatus === "fetching" && pending) {
            if (queued.current.has(pending)) return;
            queued.current.add(pending);
            await pending.catch(() => undefined);
          }
          if (
            queries.getQueryCache().find(filters) !== query ||
            client.getActiveHostId() !== hostId
          )
            return;
          await queries.invalidateQueries(filters, { cancelRefetch: false });
        }),
      );
    },
  });
  return { mutate, requested };
}
