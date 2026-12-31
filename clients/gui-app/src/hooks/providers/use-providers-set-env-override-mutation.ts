import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useKeptSettingsSave } from "@/hooks/environment/use-settings-save";
import { providerVariableChange } from "@/hooks/providers/kept-provider-changes";
import { savedProviderAnswer } from "@/hooks/providers/provider-state-answer";
import {
  keptProviderSaves,
  type KeptChange,
} from "@/lib/environment/kept-saves";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

const SAVED_KINDS = ["env_override"] as const;

// Setting (or unsetting, with `value: null`) a provider env override resets the
// provider's adapter host-side, so a warm harness respawns with the new env.
// That can flip availability, so refresh the Settings panel + both harness
// selectors like the other provider mutations.
export function useProvidersSetEnvOverride(
  readValue: () => string | null,
  clearValueInput: () => void,
  /** For a caller whose next step runs on the computer with the variable. */
  untilComputerHasIt: boolean,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.setEnvOverride">,
  HostRpcError,
  Omit<RequestOfMethod<HostRpcRegistry, "providers.setEnvOverride">, "value">,
  { readonly hostId: string | null }
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  const prepareSave = useKeptSettingsSave(
    client,
    SAVED_KINDS,
    keptProviderSaves,
  );
  const changeOf = ({
    providerId,
    key,
    value,
  }: RequestOfMethod<
    HostRpcRegistry,
    "providers.setEnvOverride"
  >): KeptChange<ProvidersListResponse> | null =>
    untilComputerHasIt
      ? null
      : providerVariableChange(providerId, key, { key, value });
  const cloudSource = useEnvironmentCloud();
  return useHostMutation<
    HostRpcRegistry,
    "providers.setEnvOverride",
    { readonly hostId: string | null },
    Omit<RequestOfMethod<HostRpcRegistry, "providers.setEnvOverride">, "value">
  >({
    client,
    method: "providers.setEnvOverride",
    mapVariables: (target) => ({ ...target, value: readValue() }),
    followSettingsSave: {
      source: cloudSource,
      follow: (request, followClient, pressedOn) =>
        prepareSave(
          { method: "providers.setEnvOverride", request },
          followClient.getActiveHostId(),
          pressedOn,
          changeOf(request),
        ),
      answerSaved: ({ request, client: savedOn }) =>
        savedProviderAnswer(queryClient, savedOn, {
          providerId: request.providerId,
          method: "providers.setEnvOverride",
          change: changeOf(request),
        }),
    },
    options: {
      mutationKey: providersMutationKeys.setEnvOverride(),
      onMutate: () => ({ hostId: client.getActiveHostId() }),
      onSuccess: () => {
        Analytics.getInstance().track(
          AnalyticsEvent.ProviderConfigurationChanged,
          { operation: "env_override" },
        );
      },
      onError: (error) =>
        toastFromHostError(error, "Couldn't save the variable."),
      onSettled: (_data, _error, _target, context) => {
        clearValueInput();
        const hostId = context?.hostId ?? null;
        if (hostId === null) return;
        for (const method of PROVIDER_INVALIDATIONS) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(
              readServingTierHostId(method, hostId, null, null),
              method,
            ),
          });
        }
      },
    },
  });
}
