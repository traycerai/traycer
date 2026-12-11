import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderMutationCliStateV21 } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * A provider save the service took, answered as the host answers one it
 * saved: the provider's row as this computer lists it once it holds the
 * service's value, with its enabled profiles.
 */
export async function providerStateAnswer(
  client: HostRequester<HostRpcRegistry>,
  providerId: string,
  method: string,
): Promise<{ readonly state: ProviderMutationCliStateV21 }> {
  const { providers } = await client.request("providers.list", {
    native: null,
  });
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
