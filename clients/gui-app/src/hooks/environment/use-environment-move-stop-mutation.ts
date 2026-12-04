import { useQueryClient } from "@tanstack/react-query";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { isUnknownOutcomeTransportFailure } from "@/lib/host-error-toast";
import type { HostRpcRegistry } from "@/lib/host";
import { STOP_CLEANUP_READS } from "@/lib/environment/delta-fed-reads";
import {
  computerNeedsConnection,
  STOP_NEEDS_CONNECTION,
} from "@/lib/environment/computer-needs-connection";
import { environmentMutationKeys, hostQueryKeys } from "@/lib/query-keys";

export const STOP_SHARING_FAILED =
  "Couldn't stop using Personal on this computer.";

/**
 * A failed Stop's toast. A lost answer says nothing: the caller reads the
 * computer's status instead.
 */
function stopFailureLine(error: HostRpcError): string | null {
  if (isUnknownOutcomeTransportFailure(error)) return null;
  return computerNeedsConnection(error)
    ? STOP_NEEDS_CONNECTION
    : STOP_SHARING_FAILED;
}

/**
 * Stops this computer sharing Personal, after every needs-choice row has an
 * answer. A lost answer says nothing here: the caller reads the computer's
 * status to learn whether it stopped.
 */
export function useEnvironmentMoveStopMutation(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostScopedMutationForClient(client, {
    method: "environment.move.stop",
    requiredHostMethodVersion: (request) =>
      request.profileMode === null && request.profileSignIns.length === 0
        ? null
        : { method: "environment.move.stop", version: { major: 1, minor: 2 } },
    mutationKey: environmentMutationKeys.moveStop(),
    errorMessage: stopFailureLine,
    invalidateMethods: ["environment.status", ...STOP_CLEANUP_READS],
    captureContext: (request) => request.profileMode !== null,
    onSettled: (hostId, refreshProviders) => {
      if (!refreshProviders || hostId === null) return;
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          hostRpcServingTierHostId(
            "providers.list",
            hostId,
            readProcessHostRpcTierPlan(),
            null,
          ),
          "providers.list",
        ),
      });
    },
  });
}
