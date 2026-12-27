import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useCallback } from "react";
import {
  CancelledError,
  queryOptions,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderId,
  ProviderManagedInstallState,
} from "@traycer/protocol/host/provider-schemas";
import { guiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import { providerPackErrorDetail } from "@/components/providers/provider-pack-readiness";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProvidersRefreshPackDiscoveryForClient } from "@/hooks/providers/use-providers-refresh-pack-discovery-mutation";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { providersListQueryKey, providersMutationKeys } from "@/lib/query-keys";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";

export interface ProviderUpdate {
  /** Updates the harness's provider on the host; `null` where the host cannot. */
  readonly update: ((harnessId: string) => void) | null;
  /** `true` from the press until the host's install of the update settles. */
  readonly pending: boolean;
  /** Why the last update did not take, for the row to say; `null` otherwise. */
  readonly failure: string | null;
}

/** One press: the provider, on the host its client answers for. */
interface UpdatePress {
  readonly providerId: ProviderId;
  readonly hostId: string;
}

type ProvidersList = ResponseOfMethod<HostRpcRegistry, "providers.list">;

/** The row's words for a press whose sign-in ended; any other failure keeps the host's. */
const UPDATE_FAILED = "Couldn't update provider.";

/** Tells one press's own list reads from every other press's. */
let pressCount = 0;

/**
 * Update for a provider whose command-line tool its service refused as out of
 * date (Tracy Bots T71), on `hostId` through `client`: the host checks for the
 * provider's newest version (`providers.refreshPackDiscovery`), then moves its
 * managed copy to it (`providers.ensurePack`, the gesture Settings' retry
 * makes); the next run uses it. The host decided the update can help before
 * the row offered it, so this only asks whether the host has the method.
 * Pressed by a person only: `ensurePack` marks the request user-initiated.
 *
 * A press is one mutation. The check names the provider's pack, which only
 * `providers.list` carries: read from its cache, or, when none is cached,
 * fetched through `client` under a key of its own, so a provider change that
 * replaces the shared list's first read cannot take the lookup's answer with
 * it. The host only starts the install, so the press then
 * reads the list once more under a key of its own, which no other read joins
 * or cancels: sent after the host answered the update, it is answered after
 * the host took it. That answer goes into the list's cache, and from there
 * this reports the provider's install state as the host's list presents it:
 * pending while it downloads, the host's reason when the install is in error,
 * and done otherwise. That read retries as the app's queries do, and is
 * asked again if a sweep of the host's queries cancels it; a read that still
 * fails is the press's failure, in the host's words. It infers nothing about versions. The list says an install
 * is in error only while no copy of the provider is runnable: a replacement
 * that fails beside a runnable old copy reads as installed, so it settles
 * here, and the next refused turn offers Update again. A press belongs to the
 * host it was made on: once `client` answers for another, it no longer shows.
 */
export function useProviderUpdateForClient(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): ProviderUpdate {
  const queryClient = useQueryClient();
  const canEnsure =
    useHostSupportsMethod(hostId, "providers.ensurePack") && client !== null;
  const canRefresh = useHostSupportsMethod(
    hostId,
    "providers.refreshPackDiscovery",
  );
  const refresh = useProvidersRefreshPackDiscoveryForClient(client, null);
  const ensure = useProvidersEnsurePackForClient(client, undefined);
  const capturePress = useWritePress();
  const press = usePressCapturedMutation<
    UpdatePress,
    Error,
    UpdatePress,
    WritePress
  >(capturePress, {
    mutationKey: providersMutationKeys.updateProvider(hostId),
    mutationFn: (variables, write): Promise<UpdatePress> =>
      failedOnPress(write, "providers.ensurePack", UPDATE_FAILED, () => {
        if (client === null) {
          return Promise.reject(
            new Error("No host to update the provider on."),
          );
        }
        // The check and the update each wait for what came before them, so
        // both go out only on the press's sign-in.
        return runPress(
          {
            client,
            queryClient,
            canRefresh,
            refresh: (packId) =>
              sendOnPress(
                write,
                "providers.refreshPackDiscovery",
                UPDATE_FAILED,
                () => refresh.mutateAsync({ packId }),
              ),
            ensure: (providerId) =>
              sendOnPress(write, "providers.ensurePack", UPDATE_FAILED, () =>
                ensure.mutateAsync({ providerId }),
              ),
          },
          variables,
        );
      }),
  });
  // A press belongs to the host it was made on.
  const ours = press.variables?.hostId === useRequesterHostId(client);
  const following = (ours ? press.data?.providerId : undefined) ?? null;
  const listed = useProvidersListForClient(client, {
    enabled: following !== null,
    subscribed: following !== null,
  });
  const { mutate } = press;
  const update = useCallback(
    (harnessId: string) => {
      const harness = guiHarnessIdSchema.safeParse(harnessId);
      if (!harness.success || client === null) return;
      const providerId = providerCliIdForHarness(harness.data);
      const pressHostId = client.getActiveHostId();
      if (providerId === null || pressHostId === null) return;
      mutate({ providerId, hostId: pressHostId });
    },
    [client, mutate],
  );
  return {
    update: canEnsure ? update : null,
    ...presentPress(
      ours && press.isPending,
      ours && press.error !== null
        ? (reportedSaveFailure(press.error, UPDATE_FAILED)?.message ?? null)
        : null,
      installSlot(listed.data, following),
    ),
  };
}

/** What a press calls on: the host's client, the cache, and the two updates. */
interface PressDeps {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly canRefresh: boolean;
  readonly refresh: (packId: string) => Promise<unknown>;
  readonly ensure: (providerId: ProviderId) => Promise<unknown>;
}

/**
 * One press: the check, the update, then one list read under a key of its
 * own, sent after the host answered the update and written into the list's
 * cache. A refused update rejects, as does a list read that keeps failing.
 */
async function runPress(
  deps: PressDeps,
  variables: UpdatePress,
): Promise<UpdatePress> {
  const { client, queryClient } = deps;
  // Filed under the host that answers it, as `useHostQuery` files it.
  const listKey = providersListQueryKey(variables.hostId);
  const queryFn = (): Promise<ProvidersList> =>
    client.request("providers.list", { native: null });
  // A cached list names the pack as well as a fresh one.
  const readList = (): Promise<ProvidersList | null> => {
    pressCount += 1;
    return queryClient
      .fetchQuery(
        queryOptions({
          queryKey: [...listKey, "pack-lookup", pressCount],
          queryFn,
          staleTime: 0,
          gcTime: 0,
          retry: false,
        }),
      )
      .catch(() => null);
  };
  const listed = deps.canRefresh
    ? (queryClient.getQueryData<ProvidersList>(listKey) ?? (await readList()))
    : null;
  const packId =
    listed?.providers.find(
      (candidate) => candidate.providerId === variables.providerId,
    )?.packId ?? null;
  // A refused or failed check is toasted by its hook; the update still runs,
  // on whatever the host already knows.
  if (packId !== null) await deps.refresh(packId).catch(() => undefined);
  await deps.ensure(variables.providerId);
  const readAfterUpdate = async (): Promise<ProvidersList> => {
    pressCount += 1;
    try {
      // No other read shares the key, so none joins or cancels it; it
      // retries as the app's queries do.
      return await queryClient.fetchQuery(
        queryOptions({
          queryKey: [...listKey, "post-ensure", pressCount],
          queryFn,
          staleTime: 0,
          gcTime: 0,
        }),
      );
    } catch (error) {
      // A sweep of the host's queries cancelled it before it settled.
      if (error instanceof CancelledError) return readAfterUpdate();
      throw error;
    }
  };
  queryClient.setQueryData(listKey, await readAfterUpdate());
  return variables;
}

function installSlot(
  list: ProvidersList | undefined,
  providerId: ProviderId | null,
): ProviderManagedInstallState | null {
  if (providerId === null) return null;
  return (
    list?.providers.find((candidate) => candidate.providerId === providerId)
      ?.managedInstallState ?? null
  );
}

/**
 * The row's view of a press: its requests, or the list read after them, in
 * flight; the update refused (`refusal`); or the pressed provider's install
 * slot as the host's list presents it.
 */
function presentPress(
  inFlight: boolean,
  refusal: string | null,
  slot: ProviderManagedInstallState | null,
): Omit<ProviderUpdate, "update"> {
  if (inFlight || slot?.status === "downloading") {
    return { pending: true, failure: null };
  }
  if (refusal !== null) return { pending: false, failure: refusal };
  if (slot?.status === "error") {
    return {
      pending: false,
      failure: `The update failed: ${providerPackErrorDetail(slot.reason)}`,
    };
  }
  return { pending: false, failure: null };
}
