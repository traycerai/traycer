import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { hostAnswerMissing } from "@traycer-clients/shared/host-client/host-answer-missing";
import {
  isHostClientUnavailableError,
  useHostMutation,
} from "@/hooks/host/use-host-query";
import { hostControlFlowReasonOf } from "@/lib/query/host-query-error-boundary";
import { useHostClient } from "@/lib/host";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";

export interface SignOutProviderProfileRequest {
  readonly providerId: RequestOfMethod<
    HostRpcRegistry,
    "providers.signOutProfile"
  >["providerId"];
  readonly profileId: string;
  /**
   * The environment already ended this sign-in's connection. The host signs
   * out from that by itself once it reads the environment, so a call it never
   * answered is not a failure.
   */
  readonly connectionEnded: boolean;
}

/** The host never answered the sign-out, as opposed to refusing it. */
export function signOutUnanswered(error: unknown): boolean {
  return (
    hostAnswerMissing(error) ||
    hostControlFlowReasonOf(error) !== null ||
    isHostClientUnavailableError(error)
  );
}

type SignOutProviderProfileMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.signOutProfile">,
  HostRpcError,
  SignOutProviderProfileRequest,
  { readonly hostId: string | null }
>;

export function useSignOutProviderProfile(): SignOutProviderProfileMutationResult {
  return useSignOutProviderProfileForClient(useHostClient());
}

/** Client-scoped variant - see `useProvidersStartLoginForClient`. */
export function useSignOutProviderProfileForClient(
  client: HostClient<HostRpcRegistry> | null,
): SignOutProviderProfileMutationResult {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "providers.signOutProfile",
    { readonly hostId: string | null },
    SignOutProviderProfileRequest
  >({
    client,
    method: "providers.signOutProfile",
    mapVariables: ({ providerId, profileId }) => ({ providerId, profileId }),
    options: {
      mutationKey: providersMutationKeys.signOutProfile(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (_data, _variables, context) => {
        if (context.hostId === null) return;
        for (const method of PROVIDER_INVALIDATIONS) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(context.hostId, method),
          });
        }
      },
      onError: (error, variables) => {
        if (variables.connectionEnded && signOutUnanswered(error)) return;
        toastFromHostError(error, "Couldn't sign out.");
      },
    },
  });
}
