import { isResponseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  readonly serverName: string;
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
        return target?.serverId === serverId && target.serverName === name;
      },
    }) > 0
  );
}

const read = "host-relay:page";

/** A page discovery has no manual Retry spinner or toast. Older hosts can
 * decline it and keep serving the ordinary list, including pending polls. */
export function useConnectorArrival(hostId: string | null) {
  const client = useHostClient();
  const queries = useQueryClient();
  const queued = useRef(new WeakSet<object>());
  return useMutation({
    mutationKey: providersMutationKeys.connectorArrival(hostId),
    retry: false,
    mutationFn: async ({ providerId, serverName }: Target) => {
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
      return native?.ok && native.kind === "mcpDiscover";
    },
    onSettled: async (discovered, error, { using }) => {
      // A command may outlive the client timeout. A passive snapshot picks
      // up either the result or discoveryPending for the usual 800 ms poll.
      if (
        hostId === null ||
        (!discovered &&
          !(error instanceof Error && isResponseTimeoutMessage(error.message)))
      )
        return;

      // The host shares the discovery but each provider applies its own
      // switches and deny rules. A slow server needn't hold up its siblings.
      await Promise.all(
        using.map(async (providerId) => {
          const queryKey = providersNativeQueryKeys.mcpList(hostId, {
            providerId,
            scope: "global",
            workspaceRoot: null,
            account: "environment",
          });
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
}
