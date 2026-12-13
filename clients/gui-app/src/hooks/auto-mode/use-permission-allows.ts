import { useEffect } from "react";
import {
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  PermissionAllowsListResponse,
  PermissionAllowsRemoveRequest,
  PermissionAllowsRemoveResponse,
} from "@traycer/protocol/host/permission-allows/contracts";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";

const PERMISSION_ALLOWS_LIST_PARAMS = {};

/** How often the list is re-read while the host is still filling it. */
const FILLING_POLL_MS = 3_000;

/**
 * `permissionAllows.list` on the surface's host: every live "Allow in this
 * chat" the viewer may act on, newest first. Refetched on every mount, because
 * allows come and go while the tab is closed, and re-read every few seconds
 * only while the host says the list is not `complete` yet.
 */
export function usePermissionAllowsQuery(): UseQueryResult<
  PermissionAllowsListResponse,
  HostRpcError
> {
  const client = useHostClient();
  // The list is the viewer's own, read by the host as that account: keyed by
  // viewer so a second sign-in on this host never shows the first's rows, and
  // disabled while the viewer is unresolved (`""` is no one). The identity is
  // appended after the method key, so the method-scope invalidation below
  // still reaches it.
  const viewerUserId = useCloudChatViewerId();
  const query = useHostQuery({
    cacheKeyIdentity: [viewerUserId],
    client,
    method: "permissionAllows.list",
    params: PERMISSION_ALLOWS_LIST_PARAMS,
    options: {
      enabled: viewerUserId.length > 0,
      refetchOnWindowFocus: false,
      refetchOnMount: "always",
    },
  });
  // The policy table owns no cadence for this read (`poll: null`): one more
  // read is armed after each answer while the host is still filling.
  const filling = query.data?.complete === false;
  const { refetch, dataUpdatedAt, isError } = query;
  useEffect(() => {
    if (!filling || isError) return;
    const timer = setTimeout(() => void refetch(), FILLING_POLL_MS);
    return () => clearTimeout(timer);
  }, [filling, isError, dataUpdatedAt, refetch]);
  return query;
}

/**
 * Takes one allow back. Stays pending until the list has been re-read, so the
 * removed row leaves the table while its button still shows the spinner.
 * `hostId` is captured in `onMutate` so the re-read is the host that was asked.
 */
export function usePermissionAllowRemoveMutation(): UseMutationResult<
  PermissionAllowsRemoveResponse,
  HostRpcError,
  PermissionAllowsRemoveRequest,
  { readonly hostId: string | null }
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "permissionAllows.remove",
    { readonly hostId: string | null }
  >({
    client,
    method: "permissionAllows.remove",
    mapVariables: (variables) => variables,
    options: {
      onMutate: () => ({ hostId: client.getActiveHostId() ?? null }),
      onSuccess: (_data, _variables, ctx) =>
        queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            ctx.hostId,
            "permissionAllows.list",
          ),
        }),
      onError: (error) =>
        toastFromHostError(error, "Couldn't remove the allowed action."),
    },
  });
}
