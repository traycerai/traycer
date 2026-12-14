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
import type { HostDispatchAdmissionFor } from "@/hooks/host/use-host-query";
import { providersMutationKeys } from "@/lib/query-keys";
import {
  listedProviderSignInTarget,
  PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR,
  PROVIDERS_LISTED_SIGN_IN_START_MINOR,
} from "@traycer/protocol/host/provider-schemas";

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

function requiredStartLoginMinor(request: StartLoginRequest): number | null {
  let minor: number | null = null;
  if (request.target !== null) {
    minor =
      listedProviderSignInTarget(request) === null
        ? 5
        : PROVIDERS_LISTED_SIGN_IN_START_MINOR;
  }
  if (
    request.antigravityMethod !== undefined &&
    request.antigravityMethod !== null
  ) {
    minor =
      minor === null
        ? PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR
        : Math.max(minor, PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR);
  }
  return minor;
}

// Spawns the provider CLI's browser-OAuth login on the (local) host. The CLI
// self-completes via a localhost loopback, so there's nothing to invalidate
// here - the re-auth card awaits the honest completion edge via
// `providers.awaitLogin` (the host blocks until the login child closes, then
// re-probes), not by polling `providers.list`.
export function useProvidersStartLogin(
  ...[admitDispatch]:
    | []
    | [HostDispatchAdmissionFor<StartLoginRequest> | undefined]
): StartLoginMutationResult {
  return useProvidersStartLoginForClient(useHostClient(), admitDispatch);
}

/** Client-scoped variant - lets a caller outside `HostRuntimeContext` (e.g.
 *  the picker's tab-scoped "Add a profile" flow) target an explicit
 *  host instead of the app-wide default. */
export function useProvidersStartLoginForClient(
  client: HostClient<HostRpcRegistry> | null,
  ...[admitDispatch]:
    | []
    | [HostDispatchAdmissionFor<StartLoginRequest> | undefined]
): StartLoginMutationResult {
  return useHostScopedMutationForClient(client, {
    method: "providers.startLogin",
    admitDispatch,
    requiredHostMethodVersion: (request) => {
      const minor = requiredStartLoginMinor(request);
      if (minor === null) return null;
      return {
        method: "providers.startLogin",
        version: { major: 1, minor },
      };
    },
    mutationKey: providersMutationKeys.startLogin(),
    errorMessage: "Couldn't start the sign-in flow.",
    invalidateMethods: [],
  });
}
