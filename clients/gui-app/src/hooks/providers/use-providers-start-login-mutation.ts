import type { UseMutationResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClient } from "@/lib/host";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { providersMutationKeys } from "@/lib/query-keys";
import { PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_MIN_VERSION } from "@traycer/protocol/host/provider-schemas";

type StartLoginRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.startLogin"
>;

type StartLoginMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.startLogin">,
  HostRpcError,
  StartLoginRequest,
  { readonly hostId: string | null }
>;

// Spawns the provider CLI's browser-OAuth login on the (local) host. The CLI
// self-completes via a localhost loopback, so there's nothing to invalidate
// here - the re-auth card awaits the honest completion edge via
// `providers.awaitLogin` (the host blocks until the login child closes, then
// re-probes), not by polling `providers.list`.
export function useProvidersStartLogin(): StartLoginMutationResult {
  return useProvidersStartLoginForClient(useHostClient());
}

/** Client-scoped variant - lets a caller outside `HostRuntimeContext` (e.g.
 *  the picker's tab-scoped "Create new profile" flow) target an explicit
 *  host instead of the app-wide default. */
export function useProvidersStartLoginForClient(
  client: HostClient<HostRpcRegistry> | null,
): StartLoginMutationResult {
  return useHostScopedMutationForClient(client, {
    method: "providers.startLogin",
    // A chosen Antigravity sign-in method is understood from 1.8 on; a host
    // below it refuses the start before it is sent rather than signing in by
    // its stored method.
    requiredHostMethodVersion: (request: StartLoginRequest) =>
      (request.antigravityMethod ?? null) === null
        ? null
        : {
            method: "providers.startLogin",
            version: PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_MIN_VERSION,
          },
    mutationKey: providersMutationKeys.startLogin(),
    errorMessage: "Couldn't start the sign-in flow.",
    invalidateMethods: [],
  });
}
