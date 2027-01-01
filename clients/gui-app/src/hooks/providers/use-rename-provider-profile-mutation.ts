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

// Renaming a profile only changes the label echoed back in `providers.list`.
// It can't flip a provider's or profile's availability, so - unlike the other
// provider mutations - it does not refresh the harness selectors or
// the agent-selection-guide default (those re-probe live availability, which
// is expensive).
const RENAME_PROFILE_INVALIDATIONS: ReadonlyArray<
  keyof HostRpcRegistry & string
> = ["providers.list"];

export interface RenameProviderProfileRequest {
  readonly providerId: RequestOfMethod<
    HostRpcRegistry,
    "providers.setEnabled"
  >["providerId"];
  readonly profileId: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly environmentProfileId: string | null;
}

type RenameProviderProfileMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.setEnabled">,
  HostRpcError,
  RenameProviderProfileRequest,
  { readonly hostId: string | null }
>;

export function useRenameProviderProfile(): RenameProviderProfileMutationResult {
  return useRenameProviderProfileForClient(useHostClient());
}

/** Client-scoped variant - see `useProvidersStartLoginForClient`. */
export function useRenameProviderProfileForClient(
  client: HostClient<HostRpcRegistry> | null,
): RenameProviderProfileMutationResult {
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
    RenameProviderProfileRequest
  >({
    client,
    method: "providers.setEnabled",
    mapVariables: (variables: RenameProviderProfileRequest) =>
      providerProfileSaveRequest({ type: "rename", ...variables }),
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
      mutationKey: providersMutationKeys.renameProfile(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (_data, _variables, context) => {
        if (context.hostId === null) return;
        for (const method of RENAME_PROFILE_INVALIDATIONS) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(context.hostId, method),
          });
        }
      },
      onError: (error) => toastFromHostError(error, "Couldn't rename profile."),
    },
  });
}
