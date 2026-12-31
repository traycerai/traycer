import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostClient } from "@/lib/host";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { retireProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useKeptSettingsSave } from "@/hooks/environment/use-settings-save";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { PROFILE_SAVE_KINDS } from "@/hooks/providers/provider-profile-save-request";
import { profileActionChange } from "@/hooks/providers/kept-provider-changes";
import { savedProviderAnswer } from "@/hooks/providers/provider-state-answer";
import { keptProviderSaves } from "@/lib/environment/kept-saves";

export interface RemoveProviderProfileRequest {
  readonly providerId: RequestOfMethod<
    HostRpcRegistry,
    "providers.setEnabled"
  >["providerId"];
  readonly profileId: string;
}

type RemoveProviderProfileMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.setEnabled">,
  HostRpcError,
  RemoveProviderProfileRequest,
  { readonly hostId: string | null }
>;

export function useRemoveProviderProfile(): RemoveProviderProfileMutationResult {
  return useRemoveProviderProfileForClient(useHostClient());
}

/** Client-scoped variant - see `useProvidersStartLoginForClient`. */
export function useRemoveProviderProfileForClient(
  client: HostClient<HostRpcRegistry> | null,
): RemoveProviderProfileMutationResult {
  const queryClient = useQueryClient();
  const prepareSave = useKeptSettingsSave(
    client,
    PROFILE_SAVE_KINDS,
    keptProviderSaves,
  );
  const cloudSource = useEnvironmentCloud();
  return useHostMutation<
    HostRpcRegistry,
    "providers.setEnabled",
    { readonly hostId: string | null },
    RemoveProviderProfileRequest
  >({
    client,
    method: "providers.setEnabled",
    mapVariables: (variables: RemoveProviderProfileRequest) =>
      ({
        providerId: variables.providerId,
        enabled: true,
        profileAction: {
          type: "remove",
          profileId: variables.profileId,
        },
      }) satisfies RequestOfMethod<HostRpcRegistry, "providers.setEnabled">,
    followSettingsSave: {
      source: cloudSource,
      follow: (request, sentOn, pressedOn) =>
        prepareSave(
          { method: "providers.setEnabled", request },
          sentOn.getActiveHostId(),
          pressedOn,
          profileActionChange(request),
        ),
      answerSaved: ({ request, client: savedOn }) =>
        savedProviderAnswer(queryClient, savedOn, {
          providerId: request.providerId,
          method: "providers.setEnabled",
          change: profileActionChange(request),
        }),
    },
    options: {
      mutationKey: providersMutationKeys.removeProfile(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (_data, variables, context) => {
        if (context.hostId === null) return;
        retireProfileUsage(
          queryClient,
          context.hostId,
          variables.providerId,
          variables.profileId,
        );
        for (const method of PROVIDER_INVALIDATIONS) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(context.hostId, method),
          });
        }
      },
      onError: (error) => toastFromHostError(error, "Couldn't remove profile."),
    },
  });
}
