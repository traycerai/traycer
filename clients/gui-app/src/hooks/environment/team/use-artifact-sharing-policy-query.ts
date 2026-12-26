import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentArtifactSharingPolicy } from "@traycer/protocol/host/environment/configuration-contracts";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentCloudQuery,
  useEnvironmentCloudMutation,
  useEnvironmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";

/** Read again after a screening policy write too: the mode decides the verdict. */
export const ARTIFACT_SHARING_POLICY_READ_METHOD =
  "environment.configuration.artifactSharingPolicy.get";

/** A team environment's artifact sharing setting, polled while shown. */
export function useArtifactSharingPolicyQuery(
  environmentId: string,
): UseQueryResult<EnvironmentArtifactSharingPolicy, HostRpcError> {
  return useEnvironmentCloudQuery({
    method: ARTIFACT_SHARING_POLICY_READ_METHOD,
    params: { environmentId },
    cacheKeyIdentity: [],
    mapResponse: (policy) => policy,
    enabled: true,
    poll: true,
  });
}

/**
 * Turns artifact sharing on or off. The policy a write answers, saved or
 * stale, goes into the read at once, so the switch and the question asked
 * before Auto never act on the setting from before it.
 */
export function useArtifactSharingPolicyMutation() {
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  return useEnvironmentCloudMutation({
    method: "environment.configuration.artifactSharingPolicy.put",
    mutationKey:
      environmentMutationKeys.configurationArtifactSharingPolicyPut(),
    errorMessage: "Couldn't save artifact sharing.",
    invalidateMethods: [ARTIFACT_SHARING_POLICY_READ_METHOD],
    captureContext: () => viewerId,
    onSuccess: (answer, { environmentId }, _hostId, pressedBy) => {
      if (answer.outcome !== "saved" && answer.outcome !== "stale") return;
      queryClient.setQueryData<EnvironmentArtifactSharingPolicy>(
        environmentCloudQuery(
          ARTIFACT_SHARING_POLICY_READ_METHOD,
          { environmentId },
          pressedBy,
          [],
        ).queryKey,
        answer.outcome === "saved" ? answer.policy : answer.current,
      );
    },
  });
}
