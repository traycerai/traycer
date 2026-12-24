import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { factoryDashboardRefusalText } from "@/hooks/factory-dashboard/use-factory-dashboard-write-mutations";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * `host.factory.dashboard.reset`: one built-in tab, or the whole tab row,
 * back to what a new task has. A `stale` or `refused` answer changed nothing,
 * and says so.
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
          toast("The dashboard changed in the meantime. Try again.");
        }
        if (response.refusal !== null) {
          toast.error(factoryDashboardRefusalText(response.refusal));
        }
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't reset the dashboard.");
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
