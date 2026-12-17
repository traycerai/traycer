import type { QueryClient } from "@tanstack/react-query";
import type { ListPinnedTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useShallow } from "zustand/react/shallow";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useHostQueryWithResponseMap,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClient } from "@/lib/host";
import {
  readServingTierHostId,
  useAppServingDecision,
} from "@/lib/host/app-serving-decision";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  LIST_PINNED_TASKS_REQUEST,
  rememberPinnedList,
  usePinnedReplica,
} from "@/lib/view-replica/pinned-replica";
import { useAuthStore } from "@/stores/auth/auth-store";

function usePinnedServingTier(
  client: HostClient<HostRpcRegistry>,
): string | null {
  const readiness = useReactiveHostReadiness(client);
  const serving = useAppServingDecision("epic.listPinned");
  return hostRpcServingTierHostId(
    "epic.listPinned",
    readiness.hostId,
    readProcessHostRpcTierPlan(),
    null,
    serving,
    null,
  );
}

/**
 * The peer that answers `epic.listPinned` right now: the serving computer when
 * it negotiated the method, the pool otherwise in a pool build, or the active
 * host without a pool.
 */
export function useEpicListPinnedPeerId(): string | null {
  return usePinnedServingTier(usePoolTierHostClient(useHostClient()));
}

/**
 * Account-wide ordered pinned tasks list (`epic.listPinned@1.0`).
 *
 * Follows `useAutoPolicyQuery`: routes through `usePoolTierHostClient` so the
 * server pool answers when the serving computer cannot, keys by viewer id, and
 * stays disabled while the viewer id is `""` so one account's pins never land
 * in an unattributed bucket. Paints the signed-in account's saved view replica
 * via `placeholderData` until the live read answers, and refetches only when
 * invalidated.
 */
export function useEpicListPinned(): SingleHostQueryResult<ListPinnedTasksResponse> {
  const client = usePoolTierHostClient(useHostClient());
  const viewerUserId = useCloudChatViewerId();
  const authIdentity = useAuthStore(
    useShallow((state) => ({
      status: state.status,
      userId: state.contextMetadata?.userId ?? null,
    })),
  );
  const servingTier = usePinnedServingTier(client);
  const replicaPage = usePinnedReplica(authIdentity, servingTier);

  return useHostQueryWithResponseMap({
    client,
    method: "epic.listPinned",
    params: LIST_PINNED_TASKS_REQUEST,
    cacheKeyIdentity: [viewerUserId],
    captureRequestContext: () => Date.now(),
    mapResponse: ({
      response,
      queryClient,
      queryKey,
      requestContext,
      signal,
    }) => {
      if (signal.aborted) return response;
      const held = queryClient.getQueryData<ListPinnedTasksResponse>(queryKey);
      if (
        held !== undefined &&
        isOlderPinnedVersion(response.version, held.version)
      ) {
        return held;
      }
      const answeredTier =
        typeof queryKey[1] === "string" ? queryKey[1] : servingTier;
      const answeredAccount =
        typeof queryKey[4] === "string" ? queryKey[4] : viewerUserId;
      rememberPinnedList({
        accountId: answeredAccount,
        servingTier: answeredTier,
        page: response,
        observedAt: requestContext ?? Date.now(),
      });
      return response;
    },
    options: {
      enabled: viewerUserId.length > 0,
      staleTime: Infinity,
      placeholderData: replicaPage,
    },
  });
}

/** Invalidates the `epic.listPinned` method scope on the current serving tier. */
export function invalidateEpicListPinned(
  queryClient: QueryClient,
  hostId: string | null,
): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(
      readServingTierHostId("epic.listPinned", hostId, null, null),
      "epic.listPinned",
    ),
  });
}

export function isHostUnsupportedError(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED";
}

function isOlderPinnedVersion(incoming: string, held: string): boolean {
  if (!/^\d+$/.test(incoming) || !/^\d+$/.test(held)) return false;
  return BigInt(incoming) < BigInt(held);
}
