import { ANTIGRAVITY_USAGE_REQUIREMENT } from "@/lib/rate-limits/antigravity-usage-capability";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hostQueryKeys,
  providersListQueryKey,
  providersMutationKeys,
} from "@/lib/query-keys";
import {
  buildProviderRateLimitEnvelopeFromSnapshot,
  type ProviderRateLimitEnvelope,
} from "@/lib/rate-limits/rate-limit-envelope";
import {
  beginProfileUsageRefresh,
  profileUsageGeneration,
} from "@/lib/rate-limits/retire-profile-usage";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";

interface RefreshProfileStatusContext {
  readonly hostId: string | null;
  readonly usageGeneration: number;
  readonly releaseUsageRefresh: () => void;
}

export function useProvidersRefreshProfileStatusForClient(
  client: HostClient<HostRpcRegistry> | null,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.refreshProfileStatus">,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, "providers.refreshProfileStatus">,
  RefreshProfileStatusContext
> {
  const queryClient = useQueryClient();
  const requesterHostId = useRequesterHostId(client);
  return useHostMutation<
    HostRpcRegistry,
    "providers.refreshProfileStatus",
    RefreshProfileStatusContext
  >({
    client,
    method: "providers.refreshProfileStatus",
    mapVariables: (variables) => variables,
    requiredHostMethodVersion: (variables) =>
      variables.providerId === "antigravity"
        ? ANTIGRAVITY_USAGE_REQUIREMENT
        : null,
    options: {
      mutationKey: providersMutationKeys.refreshProfileStatus(requesterHostId),
      onMutate: (variables) => {
        const hostId = client?.getActiveHostId() ?? null;
        return {
          hostId,
          releaseUsageRefresh:
            hostId === null
              ? () => undefined
              : beginProfileUsageRefresh(
                  queryClient,
                  hostId,
                  variables.providerId,
                  variables.profileId,
                ),
          usageGeneration:
            hostId === null
              ? 0
              : profileUsageGeneration(
                  queryClient,
                  hostId,
                  variables.providerId,
                  variables.profileId,
                ),
        };
      },
      onSuccess: async (data, variables, context) => {
        if (context.hostId === null) return;
        const hostId = context.hostId;
        const isCurrent = (): boolean =>
          profileUsageGeneration(
            queryClient,
            hostId,
            variables.providerId,
            variables.profileId,
          ) === context.usageGeneration;
        if (!isCurrent()) return;
        const rateLimitKey = hostQueryKeys.method<
          HostRpcRegistry,
          "host.getRateLimitUsage"
        >(context.hostId, "host.getRateLimitUsage", {
          accountContext: DEFAULT_ACCOUNT_CONTEXT,
          providerId: variables.providerId,
          profileId:
            variables.profileId === "ambient" ? null : variables.profileId,
        });
        await queryClient.cancelQueries({
          queryKey: rateLimitKey,
          exact: true,
        });
        if (!isCurrent()) return;
        queryClient.setQueryData<ProviderRateLimitEnvelope>(
          rateLimitKey,
          (previous) =>
            buildProviderRateLimitEnvelopeFromSnapshot(
              previous,
              data.providerRateLimits,
              Date.now(),
            ),
        );
        await queryClient.invalidateQueries({
          queryKey: providersListQueryKey(context.hostId),
          exact: true,
        });
      },
      onSettled: (_data, _error, _variables, context) =>
        context?.releaseUsageRefresh(),
      onError: (error) =>
        toastFromHostError(error, "Couldn't refresh this profile."),
    },
  });
}
