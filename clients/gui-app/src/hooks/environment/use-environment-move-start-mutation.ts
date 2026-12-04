import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  invalidateEnvironmentReads,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import {
  runEnvironmentMove,
  type EnvironmentMoveAcceptance,
  type EnvironmentMoveResult,
} from "@traycer-clients/shared/environment/environment-move-flow";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { toastFromHostError } from "@/lib/host-error-toast";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";

const METHOD = "environment.move.start";

interface PressedMove {
  readonly operation: EnvironmentCloud | null;
  readonly client: HostClient<HostRpcRegistry> | null;
}

/** A failure toasts `errorMessage`'s line for it; `null` leaves it to the surface's inline line. */
export function useEnvironmentMoveStartMutation(
  client: HostClient<HostRpcRegistry> | null,
  errorMessage: ((error: HostRpcError) => string) | null,
): UseMutationResult<
  EnvironmentMoveResult,
  HostRpcError,
  EnvironmentMoveAcceptance
> {
  const queryClient = useQueryClient();
  const cloud = useEnvironmentCloud();
  return usePressCapturedMutation<
    EnvironmentMoveResult,
    HostRpcError,
    EnvironmentMoveAcceptance,
    PressedMove
  >(() => ({ operation: cloud === null ? null : cloud(), client }), {
    mutationKey: environmentMutationKeys.moveStart(),
    mutationFn: (accepted, pressed) =>
      withHostQueryErrorBoundary(METHOD, async () => {
        const { operation, client: pressedClient } = pressed;
        cloudVerdictPreflight(METHOD)();
        if (pressedClient === null || operation === null)
          throw hostClientUnavailableError(METHOD);
        if (!operation.onOriginSignIn())
          return { kind: "sign_in_changed" } as const;
        try {
          return await runEnvironmentMove(
            {
              stage: (request) =>
                pressedClient.request("environment.move.stage", request),
              start: (request) =>
                pressedClient.request("environment.move.start", request),
            },
            operation,
            accepted,
          );
        } catch (error) {
          throw environmentCloudHostError(METHOD, error);
        }
      }),
    onSettled: (_data, _error, accepted) => {
      refreshComputerPlacementReads(queryClient, accepted.hostId);
      void invalidateEnvironmentReads(queryClient, ["environment.move.plan"]);
    },
    onError: (error) => {
      if (errorMessage !== null) toastFromHostError(error, errorMessage(error));
    },
  });
}
