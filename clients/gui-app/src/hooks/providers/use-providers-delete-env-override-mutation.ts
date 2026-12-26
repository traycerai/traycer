import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostScopedMutation } from "@/hooks/host/use-host-scoped-mutation";
import { useKeptSettingsSave } from "@/hooks/environment/use-settings-save";
import { providerVariableChange } from "@/hooks/providers/kept-provider-changes";
import { savedProviderAnswer } from "@/hooks/providers/provider-state-answer";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { providersMutationKeys } from "@/lib/query-keys";

const SAVED_KINDS = ["env_override"] as const;

// Removing a provider env override resets the provider's adapter host-side
// (same rationale as the set mutation), so refresh the Settings panel + both
// harness selectors.
export function useProvidersDeleteEnvOverride(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.deleteEnvOverride">,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, "providers.deleteEnvOverride">,
  { readonly hostId: string | null }
> {
  const queryClient = useQueryClient();
  const prepareSave = useKeptSettingsSave(
    useHostClient(),
    SAVED_KINDS,
    keptProviderSaves,
  );
  const cloudSource = useEnvironmentCloud();
  return useHostScopedMutation({
    method: "providers.deleteEnvOverride",
    mutationKey: providersMutationKeys.deleteEnvOverride(),
    errorMessage: "Couldn't remove the variable.",
    invalidateMethods: PROVIDER_INVALIDATIONS,
    followSettingsSave: {
      source: cloudSource,
      follow: (request, client, pressedOn) =>
        prepareSave(
          { method: "providers.deleteEnvOverride", request },
          client.getActiveHostId(),
          pressedOn,
          providerVariableChange(request.providerId, request.key, null),
        ),
      answerSaved: ({ request, client: savedOn }) =>
        savedProviderAnswer(queryClient, savedOn, {
          providerId: request.providerId,
          method: "providers.deleteEnvOverride",
          change: providerVariableChange(request.providerId, request.key, null),
        }),
    },
  });
}
