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
 * `host.factory.dashboard.edit`: one set of a person's own changes to the
 * tabs or their charts, applied whole or not at all.
 */
export function useFactoryDashboardEditMutation(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "host.factory.dashboard.edit",
    { hostId: string | null }
  >({
    client,
    method: "host.factory.dashboard.edit",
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
        toastFromHostError(error, "Couldn't change the dashboard.");
      },
      onSettled: (_data, _error, variables, context) => {
        if (context === undefined) return;
        return refetchDashboard(queryClient, context.hostId, variables.epicId);
      },
    },
  });
}
