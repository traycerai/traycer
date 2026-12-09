import type { UseMutationResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostScopedMutation } from "@/hooks/host/use-host-scoped-mutation";
import { PROVIDER_SELECTION_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { providersMutationKeys } from "@/lib/query-keys";

export function useProvidersAddCustomPath(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.addCustomPath">,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, "providers.addCustomPath">,
  { readonly hostId: string | null }
> {
  return useHostScopedMutation({
    method: "providers.addCustomPath",
    mutationKey: providersMutationKeys.addCustomPath(),
    // A custom path is refused for reasons only the host's message names.
    errorMessage: "Couldn't add custom CLI path.",
    errorToastDetail: true,
    invalidateMethods: PROVIDER_SELECTION_INVALIDATIONS,
  });
}
