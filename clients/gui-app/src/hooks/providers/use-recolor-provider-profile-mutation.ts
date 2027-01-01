import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderProfileAccentColor } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostClient } from "@/lib/host";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  useKeptSettingsSave,
  useSettingsItemExists,
} from "@/hooks/environment/use-settings-save";
import { profileActionChange } from "@/hooks/providers/kept-provider-changes";
import { savedProviderAnswer } from "@/hooks/providers/provider-state-answer";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  confirmEnvironmentProfile,
  PROFILE_SAVE_KINDS,
  providerProfileSaveRequest,
} from "@/hooks/providers/provider-profile-save-request";

// Recoloring a profile only changes the accent color echoed back in
// `providers.list`. It can't flip a provider's or profile's availability, so -
// unlike the other provider mutations - it does not refresh the
// harness selectors or the agent-selection-guide default (those re-probe live
// availability, which is expensive).
const RECOLOR_PROFILE_INVALIDATIONS: ReadonlyArray<
  keyof HostRpcRegistry & string
> = ["providers.list"];

export interface RecolorProviderProfileRequest {
  readonly providerId: RequestOfMethod<
    HostRpcRegistry,
    "providers.setEnabled"
  >["providerId"];
  readonly profileId: string;
  readonly accentColor: ProviderProfileAccentColor;
  readonly enabled: boolean;
  readonly environmentProfileId: string | null;
}

type RecolorProviderProfileMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.setEnabled">,
  HostRpcError,
  RecolorProviderProfileRequest,
  { readonly hostId: string | null }
>;

export function useRecolorProviderProfile(): RecolorProviderProfileMutationResult {
  return useRecolorProviderProfileForClient(useHostClient());
}

/** Client-scoped variant - see `useProvidersStartLoginForClient`. */
export function useRecolorProviderProfileForClient(
  client: HostClient<HostRpcRegistry> | null,
): RecolorProviderProfileMutationResult {
  const queryClient = useQueryClient();
  const prepareSave = useKeptSettingsSave(
    client,
    PROFILE_SAVE_KINDS,
    keptProviderSaves,
  );
  const cloudSource = useEnvironmentCloud();
  const environmentProfileExists = useSettingsItemExists(
    client,
    "managed_profile",
  );
  return useHostMutation<
    HostRpcRegistry,
    "providers.setEnabled",
    { readonly hostId: string | null },
    RecolorProviderProfileRequest
  >({
    client,
    method: "providers.setEnabled",
    mapVariables: (variables: RecolorProviderProfileRequest) =>
      providerProfileSaveRequest({ type: "recolor", ...variables }),
    prepareRequest: (request) =>
      confirmEnvironmentProfile(request, environmentProfileExists),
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
      meta: { keepWhileHidden: true },
      mutationKey: providersMutationKeys.recolorProfile(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (_data, _variables, context) => {
        if (context.hostId === null) return;
        for (const method of RECOLOR_PROFILE_INVALIDATIONS) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(context.hostId, method),
          });
        }
      },
      onError: (error) =>
        toastFromHostError(error, "Couldn't recolor profile."),
    },
  });
}
