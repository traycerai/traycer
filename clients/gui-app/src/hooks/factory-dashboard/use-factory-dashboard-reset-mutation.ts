import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * `host.factory.dashboard.reset`: drops the task's local overrides, leaving
 * the inherited widgets. Every answer refetches the configuration. A stale
 * answer changed nothing because a bot edited the dashboard after it was
 * read; the person sees that edit before choosing to reset again.
 */
export function useFactoryDashboardResetMutation(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "host.factory.dashboard.reset",
    { hostId: string | null }
  >({
    client,
    method: "host.factory.dashboard.reset",
    mapVariables: (variables) => variables,
    options: {
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (response) => {
        if (response.outcome === "stale") {
          toast("This dashboard changed. Review it, then restore again.");
        }
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't restore the default dashboard.");
      },
      onSettled: (_data, _error, variables, context) => {
        if (context === undefined) return;
        return queryClient.invalidateQueries({
          queryKey: hostQueryKeys.method<
            HostRpcRegistry,
            "host.factory.dashboard.get"
          >(context.hostId, "host.factory.dashboard.get", {
            epicId: variables.epicId,
          }),
        });
      },
    },
  });
}
