import {
  useQueryClient,
  type Query,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import {
  useMutationStateOf,
  selectMutationVariables,
} from "@/hooks/use-mutation-state-of";
import {
  useHostMutation,
  type HostDispatchAdmission,
} from "@/hooks/host/use-host-query";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { patchSuccessfulProvidersList } from "@/hooks/providers/commit-authoritative-providers-list";
import { toastFromHostError } from "@/lib/host-error-toast";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hostQueryKeys,
  providersListQueryKey,
  providersMutationKeys,
} from "@/lib/query-keys";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useIsKept } from "@/hooks/environment/use-kept-saves";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { keptProfileRow } from "@/hooks/providers/kept-provider-changes";

interface SetProfileEnabledContext {
  readonly hostId: string | null;
  readonly previousEnabled: boolean | undefined;
  readonly query: Query<ProvidersListResponse> | undefined;
}

export function useProvidersSetProfileEnabledForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
  admitDispatch: (() => Promise<HostDispatchAdmission>) | undefined,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.setProfileEnabled">,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, "providers.setProfileEnabled">,
  SetProfileEnabledContext
> {
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  return useHostMutation<
    HostRpcRegistry,
    "providers.setProfileEnabled",
    SetProfileEnabledContext
  >({
    client,
    method: "providers.setProfileEnabled",
    admitDispatch,
    mapVariables: (variables) => variables,
    options: {
      mutationKey: providersMutationKeys.setProfileEnabled(hostId, providerId),
      onMutate: async (variables) => {
        const capturedHostId = client?.getActiveHostId() ?? null;
        if (capturedHostId === null) {
          return { hostId: null, previousEnabled: undefined, query: undefined };
        }
        const queryKey = providersListQueryKey(capturedHostId);
        if (queryClient.getQueryState(queryKey)?.status === "success")
          await queryClient.cancelQueries({ queryKey, exact: true });
        const query = queryClient
          .getQueryCache()
          .find<ProvidersListResponse>({ queryKey, exact: true });
        const previous = patchSuccessfulProvidersList(
          queryClient,
          capturedHostId,
          (current) => setProfileEnabled(current, variables, variables.enabled),
        );
        const previousEnabled = previous?.providers
          .find((provider) => provider.providerId === variables.providerId)
          ?.profiles.find(
            (profile) => profile.profileId === variables.profileId,
          )?.enabled;
        return { hostId: capturedHostId, previousEnabled, query };
      },
      onError: (error, variables, context) => {
        const previousEnabled = context?.previousEnabled;
        const query = context?.query;
        const current = query?.state.data;
        if (
          query !== undefined &&
          current !== undefined &&
          previousEnabled !== undefined &&
          queryClient
            .getQueryCache()
            .find({ queryKey: query.queryKey, exact: true }) === query
        ) {
          // A local rollback changes the optimistic value while preserving the read verdict.
          query.setState({
            data: setProfileEnabled(current, variables, previousEnabled),
          });
        }
        toastFromHostError(error, "Couldn't update profile availability.");
      },
      onSettled: async (_data, _error, _variables, context) => {
        if (context?.hostId === null || context?.hostId === undefined) return;
        await Promise.all(
          PROVIDER_INVALIDATIONS.map((method) =>
            queryClient.invalidateQueries({
              queryKey: hostQueryKeys.methodScope(context.hostId, method),
            }),
          ),
        );
      },
    },
  });
}

/** Whether a profile's row takes no press: its last one is the computer's own. */
export function useProviderProfileSwitchHeld(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
): (profileId: string | null) => boolean {
  const hostId = useRequesterHostId(client);
  return usePendingProfiles(
    providersMutationKeys.setProfileEnabled(hostId, providerId),
  );
}

/**
 * Whether the computer may still have a profile's switch where it was: for
 * whatever it refuses until it has the change.
 */
export function useProviderProfileEnablementPending(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
): (profileId: string | null) => boolean {
  const hostId = useRequesterHostId(client);
  const held = useProviderProfileSwitchHeld(client, providerId);
  const switching = usePendingRecordSwitches(hostId, providerId);
  const kept = useIsKept(keptProviderSaves, hostId);
  return (profileId) =>
    held(profileId) ||
    switching(profileId) ||
    kept(keptProfileRow(providerId, profileId ?? "ambient", "enabled"));
}

function usePendingProfiles(
  mutationKey: readonly unknown[],
): (profileId: string | null) => boolean {
  const pendingVariables = useMutationStateOf(
    { mutationKey, status: "pending", exact: true },
    selectMutationVariables,
  );
  const pendingProfileIds = new Set(
    pendingVariables.flatMap((variables) =>
      isSetProfileEnabledRequest(variables) ? [variables.profileId] : [],
    ),
  );
  return (profileId) => pendingProfileIds.has(profileId ?? "ambient");
}

function usePendingRecordSwitches(
  hostId: string | null,
  providerId: string | null,
): (profileId: string | null) => boolean {
  const pendingVariables = useMutationStateOf(
    {
      mutationKey: providersMutationKeys.switchProfileRecord(),
      status: "pending",
      exact: true,
    },
    selectMutationVariables,
  );
  const pendingProfileIds = new Set(
    pendingVariables.flatMap((variables) =>
      isRecordSwitchFor(variables, hostId, providerId)
        ? [variables.profileId]
        : [],
    ),
  );
  return (profileId) => pendingProfileIds.has(profileId ?? "ambient");
}

function isRecordSwitchFor(
  variables: unknown,
  hostId: string | null,
  providerId: string | null,
): variables is RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
> {
  if (!isSetProfileEnabledRequest(variables)) return false;
  if (hostId === null || providerId === null) return false;
  if (!("providerId" in variables) || variables.providerId !== providerId)
    return false;
  if (!("on" in variables) || typeof variables.on !== "object") return false;
  const target = variables.on;
  return target !== null && "hostId" in target && target.hostId === hostId;
}

function isSetProfileEnabledRequest(
  variables: unknown,
): variables is RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
> {
  return (
    typeof variables === "object" &&
    variables !== null &&
    "profileId" in variables &&
    typeof variables.profileId === "string"
  );
}

function setProfileEnabled(
  current: ProvidersListResponse,
  variables: RequestOfMethod<HostRpcRegistry, "providers.setProfileEnabled">,
  enabled: boolean,
): ProvidersListResponse {
  return {
    ...current,
    providers: current.providers.map((provider) =>
      provider.providerId !== variables.providerId
        ? provider
        : {
            ...provider,
            profiles: provider.profiles.map((profile) =>
              profile.profileId === variables.profileId
                ? { ...profile, enabled }
                : profile,
            ),
          },
    ),
  };
}
