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
  PermissionAllowsRemoveRuleRequest,
} from "@traycer/protocol/host/permission-allows/contracts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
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
 * chat" and "Always allow" rule the viewer may act on, newest first. A host
 * that predates rules answers at 1.0 and lists chat passes only. Refetched on every mount, because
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

interface RemovalContext {
  readonly hostId: string | null;
}

/**
 * Both removals stay pending until the list has been re-read, so the removed
 * row leaves the table while its button still shows the spinner. `hostId` is
 * captured in `onMutate` so the re-read is the host that was asked. A failed
 * removal re-reads the list too, without holding the button: a host that got
 * no answer from the account stops the rule itself and no longer lists it.
 */
function useRemovalOptions(client: HostClient<HostRpcRegistry>): {
  readonly onMutate: () => RemovalContext;
  readonly onSuccess: (
    data: unknown,
    variables: unknown,
    ctx: RemovalContext,
  ) => Promise<void>;
  readonly onError: (
    error: HostRpcError,
    variables: unknown,
    ctx: RemovalContext | undefined,
  ) => void;
} {
  const queryClient = useQueryClient();
  const reread = (hostId: string | null): Promise<void> =>
    queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(hostId, "permissionAllows.list"),
    });
  return {
    onMutate: () => ({ hostId: client.getActiveHostId() ?? null }),
    onSuccess: (_data, _variables, ctx) => reread(ctx.hostId),
    onError: (error, _variables, ctx) => {
      toastFromHostError(error, "Couldn't remove the allowed action.");
      if (ctx !== undefined) void reread(ctx.hostId);
    },
  };
}

/** Takes one "Allow in this chat" back. */
export function usePermissionAllowRemoveMutation(): UseMutationResult<
  PermissionAllowsRemoveResponse,
  HostRpcError,
  PermissionAllowsRemoveRequest,
  RemovalContext
> {
  const client = useHostClient();
  const options = useRemovalOptions(client);
  return useHostMutation<
    HostRpcRegistry,
    "permissionAllows.remove",
    RemovalContext
  >({
    client,
    method: "permissionAllows.remove",
    mapVariables: (variables) => variables,
    options,
  });
}

/** Removes one of the viewer's "Always allow" rules. */
export function usePermissionAllowRemoveRuleMutation(): UseMutationResult<
  PermissionAllowsRemoveResponse,
  HostRpcError,
  PermissionAllowsRemoveRuleRequest,
  RemovalContext
> {
  const client = useHostClient();
  const options = useRemovalOptions(client);
  return useHostMutation<
    HostRpcRegistry,
    "permissionAllows.removeRule",
    RemovalContext
  >({
    client,
    method: "permissionAllows.removeRule",
    mapVariables: (variables) => variables,
    options,
  });
}
