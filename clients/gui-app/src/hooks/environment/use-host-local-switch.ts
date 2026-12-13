import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  recordHostLocalIntent,
  type HostLocalRefusal,
} from "@traycer-clients/shared/environment/host-local-intent";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentLocalSwitchRequest,
  EnvironmentLocalSwitchResponse,
} from "@traycer/protocol/host/environment/move-contracts";
import {
  SWITCH_NEEDS_CONNECTION,
  SWITCH_TO_LOCAL_FAILED,
} from "@/components/settings/move/switch-to-local-copy";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { STOP_CLEANUP_READS } from "@/lib/environment/delta-fed-reads";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { computerNeedsConnection } from "@/lib/environment/computer-needs-connection";
import type { HostRpcRegistry } from "@/lib/host";
import {
  isUnknownOutcomeTransportFailure,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { withHostMutationErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys, hostQueryKeys } from "@/lib/query-keys";

const METHOD = "environment.local.switch";

/**
 * - `refused`: authn did not record the intent, for `code`; the sandbox was
 *   not asked.
 * - `abandoned`: authn answered this operation abandoned (its arrangement
 *   ended before the sandbox committed); a new one is needed.
 * - `answered`: the sandbox's own answer to the switch.
 */
export type LocalSwitchAnswer =
  | { readonly kind: "refused"; readonly code: HostLocalRefusal }
  | { readonly kind: "abandoned" }
  | {
      readonly kind: "answered";
      readonly response: EnvironmentLocalSwitchResponse;
    };

interface LocalSwitchContext {
  readonly hostId: string | null;
}

/**
 * Switches the sandbox `client` addresses to Local: the owner's intent is
 * recorded with authn on the person's sign-in, then the sandbox is asked to
 * withdraw and commit under it. The caller holds `localOperationId` across
 * retries, so a resend resumes the same operation. Nothing here says the
 * sandbox is Local: only its status does, once authn committed the switch.
 *
 * A lost answer says nothing here: the caller reads the sandbox's status.
 */
export function useHostLocalSwitchMutation(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): UseMutationResult<
  LocalSwitchAnswer,
  HostRpcError,
  EnvironmentLocalSwitchRequest,
  LocalSwitchContext
> {
  const queryClient = useQueryClient();
  const cloud = useEnvironmentCloud();
  return useMutation<
    LocalSwitchAnswer,
    HostRpcError,
    EnvironmentLocalSwitchRequest,
    LocalSwitchContext
  >({
    mutationKey: environmentMutationKeys.localSwitch(),
    onMutate: () => ({ hostId }),
    mutationFn: (request) =>
      withHostMutationErrorBoundary(METHOD, async () => {
        if (client === null || hostId === null)
          throw hostClientUnavailableError(METHOD);
        // One operation on the sign-in current at the press.
        const operation = cloud?.() ?? null;
        if (operation === null) throw hostClientUnavailableError(METHOD);
        const intent = await recordHostLocalIntent(operation, hostId, {
          localOperationId: request.localOperationId,
          sharingGeneration: request.sharingGeneration,
        }).catch((error: unknown) => {
          throw environmentCloudHostError(METHOD, error);
        });
        if (intent.kind === "refused") return intent;
        if (intent.state === "abandoned") return { kind: "abandoned" };
        const response = await client.request(METHOD, request);
        return { kind: "answered", response };
      }),
    onError: (error) => {
      if (isUnknownOutcomeTransportFailure(error)) return;
      toastFromHostError(
        error,
        computerNeedsConnection(error)
          ? SWITCH_NEEDS_CONNECTION
          : SWITCH_TO_LOCAL_FAILED,
      );
    },
    onSettled: (_data, _error, _request, context) => {
      const settledHostId = context?.hostId ?? null;
      refreshComputerPlacementReads(queryClient, settledHostId);
      if (settledHostId === null) return;
      for (const method of [...STOP_CLEANUP_READS, "environment.host.read"]) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(settledHostId, method),
        });
      }
    },
  });
}
