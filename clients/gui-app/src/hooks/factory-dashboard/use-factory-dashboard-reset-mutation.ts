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
  const refetchDashboard = (): void => {
    void queryClient.invalidateQueries({
      predicate: (query) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          query.queryKey,
          "host.factory.dashboard.get",
        ),
    });
  };
  return useHostMutation<HostRpcRegistry, "host.factory.dashboard.reset">({
    client,
    method: "host.factory.dashboard.reset",
    mapVariables: (variables) => variables,
    options: {
      onSuccess: (response) => {
        refetchDashboard();
        if (response.outcome === "stale") {
          toast("This dashboard changed. Review it, then restore again.");
        }
      },
      onError: (error) => {
        refetchDashboard();
        toastFromHostError(error, "Couldn't restore the default dashboard.");
      },
    },
  });
}
