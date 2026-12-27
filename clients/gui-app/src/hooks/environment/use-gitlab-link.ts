import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  readGitlabLink,
  removeGitlabLink,
} from "@traycer-clients/shared/environment/configuration-gitlab-projects";
import type { GitlabLinkResponse } from "@traycer/protocol/environment/gitlab-projects";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  environmentMutationKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

function openCloud(source: EnvironmentCloudSource | null): EnvironmentCloud {
  if (source === null)
    throw new EnvironmentCloudError(
      "no_response",
      NEEDS_CONNECTION_MESSAGE.settings,
    );
  return source();
}

/**
 * The person's own GitLab account in an environment, by which its bots know
 * them. Null data: they linked none, or this server has no such read.
 */
export function useGitlabLinkQuery(
  environmentId: string | null,
): UseQueryResult<GitlabLinkResponse | null> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: environmentQueryKeys.gitlabLink(environmentId ?? "", viewerId),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      // Linking happens in the browser.
      staleTime: 0,
      enabled:
        environmentId !== null &&
        source !== null &&
        viewerId.length > 0 &&
        authorized,
      queryFn: () => readGitlabLink(openCloud(source), environmentId ?? ""),
    }),
  );
}

export function useGitlabUnlinkMutation(
  environmentId: string,
): UseMutationResult<void, Error, void> {
  const source = useEnvironmentCloud();
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const queryKey = environmentQueryKeys.gitlabLink(environmentId, viewerId);
  return usePressCapturedMutation<void, Error, void, EnvironmentCloud>(
    () => openCloud(source),
    {
      mutationKey: environmentMutationKeys.gitlabUnlink(),
      mutationFn: (_none, cloud) => removeGitlabLink(cloud, environmentId),
      onSuccess: async () => {
        // A read sent before the write would bring the name back.
        await queries.cancelQueries({ queryKey });
        queries.setQueryData(queryKey, null);
      },
      onError: () => void queries.invalidateQueries({ queryKey }),
    },
  );
}
