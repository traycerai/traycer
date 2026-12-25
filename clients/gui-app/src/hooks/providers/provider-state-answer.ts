import type { QueryClient } from "@tanstack/react-query";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderMutationCliStateV21,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import type { KeptChange } from "@/lib/environment/kept-saves";
import { providersListQueryKey } from "@/lib/query-keys";

/**
 * A provider save the service took, answered as the host answers one it
 * saved: the provider's row with its enabled profiles, as the computer listed
 * it last with the save in it.
 */
export async function savedProviderAnswer(
  queryClient: QueryClient,
  client: HostRequester<HostRpcRegistry>,
  save: {
    readonly providerId: string;
    readonly method: string;
    /** Null for a save the computer already has: its own list is asked. */
    readonly change: KeptChange<ProvidersListResponse> | null;
  },
): Promise<{ readonly state: ProviderMutationCliStateV21 }> {
  const { providerId, method, change } = save;
  const hostId = client.getActiveHostId();
  const listed =
    change === null || hostId === null
      ? undefined
      : queryClient.getQueryData<ProvidersListResponse>(
          providersListQueryKey(hostId),
        );
  const list =
    listed ?? (await client.request("providers.list", { native: null }));
  const { providers } = change === null ? list : change.show(list);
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
