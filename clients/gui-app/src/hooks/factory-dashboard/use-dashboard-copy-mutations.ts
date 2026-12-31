import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * `host.factory.dashboard.copyLayout`: this task's layout onto another task,
 * by the peer that answers for the person's account, who may open tasks this
 * one's computer cannot.
 */
export function useDashboardCopyLayoutMutation(
  surfaceClient: HostClient<HostRpcRegistry> | null,
) {
  const client = usePoolTierHostClient(surfaceClient);
  const queryClient = useQueryClient();
  return useHostMutation<HostRpcRegistry, "host.factory.dashboard.copyLayout">({
    client,
    method: "host.factory.dashboard.copyLayout",
    mapVariables: (variables) => variables,
    options: {
      onError: (error) => {
        toastFromHostError(error, "Couldn't copy the layout.");
      },
      // The other task can be open here, on this computer or another.
      onSettled: (_data, _error, variables) =>
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            hostQueryKeys.matchesTaskMethodOnAnyHost(
              queryKey,
              "host.factory.dashboard.get",
              variables.toEpicId,
            ),
        }),
    },
  });
}

/**
 * `host.factory.dashboard.layoutDefault`'s two writes. The default is the
 * person's, so every task's read of it takes the answer, and no read of an
 * account the person changed to meanwhile.
 */
export function useDashboardLayoutDefaultMutation(
  surfaceClient: HostClient<HostRpcRegistry> | null,
) {
  const client = usePoolTierHostClient(surfaceClient);
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const isRead = (queryKey: readonly unknown[]): boolean =>
    hostQueryKeys.matchesMethodOnAnyHost(
      queryKey,
      "host.factory.dashboard.layoutDefault",
    );
  return useHostMutation<
    HostRpcRegistry,
    "host.factory.dashboard.layoutDefault",
    { readonly viewerId: string }
  >({
    client,
    method: "host.factory.dashboard.layoutDefault",
    mapVariables: (variables) => variables,
    options: {
      onMutate: () => ({ viewerId }),
      onSuccess: (response, _variables, pressed) => {
        queryClient.setQueriesData(
          {
            predicate: ({ queryKey }) =>
              isRead(queryKey) && queryKey.at(-1) === pressed.viewerId,
          },
          response,
        );
      },
      onError: (error, variables) => {
        toastFromHostError(
          error,
          variables.action === "clear"
            ? "Couldn't turn this off."
            : "Couldn't copy the layout.",
        );
      },
      onSettled: () =>
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) => isRead(queryKey),
        }),
    },
  });
}
