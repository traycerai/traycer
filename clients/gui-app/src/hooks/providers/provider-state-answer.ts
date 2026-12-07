import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import {
  toHostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderMutationCliStateV21,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";

interface ProviderStateAnswer {
  readonly state: ProviderMutationCliStateV21;
}

/** The provider's row in `providers`, with its enabled profiles, as a provider mutation answers it. */
function stateAnswerOf(
  providers: ProvidersListResponse["providers"],
  providerId: string,
  method: string,
): ProviderStateAnswer {
  const state = providers.find((row) => row.providerId === providerId);
  if (state === undefined)
    throw toHostRpcError(
      new Error("The saved provider is not listed."),
      method,
    );
  return {
    state: {
      ...state,
      profiles: state.profiles.filter((profile) => profile.enabled),
    },
  };
}

/**
 * A provider save the service took, answered as the host answers one it
 * saved: the provider's row as this computer lists it once it holds the
 * service's value, with its enabled profiles.
 */
export async function providerStateAnswer(
  client: HostRequester<HostRpcRegistry>,
  providerId: string,
  method: string,
): Promise<ProviderStateAnswer> {
  const { providers } = await client.request("providers.list", {
    native: null,
  });
  return stateAnswerOf(providers, providerId, method);
}

/**
 * An account's Remove the service took. Once this computer holds the removal,
 * an account it still lists is a folder of its own, which `send` removes as
 * the computer's own act, no longer an item of the environment's.
 */
export async function profileRemovalAnswer(
  client: HostRequester<HostRpcRegistry>,
  request: RequestOfMethod<HostRpcRegistry, "providers.setEnabled">,
  send: () => Promise<ProviderStateAnswer>,
): Promise<ProviderStateAnswer> {
  const { providers } = await client.request("providers.list", {
    native: null,
  });
  const action = request.profileAction;
  const removed = action?.type === "remove" ? action.profileId : null;
  const listed = providers
    .find((row) => row.providerId === request.providerId)
    ?.profiles.some((profile) => profile.profileId === removed);
  if (listed === true) return send();
  return stateAnswerOf(providers, request.providerId, "providers.setEnabled");
}
