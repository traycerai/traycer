import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import {
  drawDashboardWriteAnswer,
  refetchDashboard,
} from "@/lib/factory-dashboard/dashboard-write";
import { toastFromHostError } from "@/lib/host-error-toast";

/**
 * `host.factory.dashboard.reset`: one built-in tab, or the whole tab row,
 * back to what a new task has.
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
      onSuccess: (response, variables, context) => {
        drawDashboardWriteAnswer(
          queryClient,
          context.hostId,
          variables.epicId,
          response,
        );
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't reset the dashboard.");
      },
      onSettled: (_data, _error, variables, context) => {
        if (context === undefined) return;
        return refetchDashboard(queryClient, context.hostId, variables.epicId);
      },
    },
  });
}
