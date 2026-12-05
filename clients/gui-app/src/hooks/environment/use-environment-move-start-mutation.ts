import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  beginEnvironmentCloudOperation,
  invalidateEnvironmentReads,
  useEnvironmentCloud,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import {
  saveOwnExecutables,
  type OwnExecutableRow,
} from "@/lib/environment/move-own-executables";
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

/**
 * What Accept sends: the acceptance, and the setup scripts and agent definitions the app saves into the target
 * first (`saveOwnExecutables`). A save that does not land fails the start before anything is staged.
 */
export interface MoveStartRequest extends EnvironmentMoveAcceptance {
  readonly ownExecutables: readonly OwnExecutableRow[];
}

/** A failure toasts `errorMessage`'s line for it; `null` leaves it to the surface's inline line. */
export function useEnvironmentMoveStartMutation(
  client: HostClient<HostRpcRegistry> | null,
  errorMessage: ((error: HostRpcError) => string) | null,
): UseMutationResult<EnvironmentMoveResult, HostRpcError, MoveStartRequest> {
  const queryClient = useQueryClient();
  const cloud = useEnvironmentCloud();
  const handOver = useEnvironmentHandOver();
  return usePressCapturedMutation<
    EnvironmentMoveResult,
    HostRpcError,
    MoveStartRequest,
    PressedMove
  >(() => ({ operation: cloud === null ? null : cloud(), client }), {
    mutationKey: environmentMutationKeys.moveStart(),
    mutationFn: ({ ownExecutables, ...accepted }, pressed) =>
      withHostQueryErrorBoundary(METHOD, async () => {
        const { operation, client: pressedClient } = pressed;
        cloudVerdictPreflight(METHOD)();
        if (pressedClient === null || operation === null)
          throw hostClientUnavailableError(METHOD);
        if (!operation.onOriginSignIn())
          return { kind: "sign_in_changed" } as const;
        try {
          await saveOwnExecutables(
            pressedClient,
            beginEnvironmentCloudOperation(() => operation, handOver),
            accepted.target.environmentId,
            ownExecutables,
          );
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
