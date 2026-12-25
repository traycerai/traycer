import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  readGithubPersonLink,
  unlinkGithubPerson,
} from "@traycer-clients/shared/environment/configuration-connectors";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubPersonLink } from "@traycer/protocol/environment/connector-installs";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { invalidateGithubPersonReads } from "@/hooks/environment/use-github-connect";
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

/** The cloud on the sign-in current now, for one operation. */
export function openCloud(
  source: EnvironmentCloudSource | null,
): EnvironmentCloud {
  if (source === null)
    throw new EnvironmentCloudError(
      "no_response",
      NEEDS_CONNECTION_MESSAGE.settings,
    );
  return source();
}

/** The person's own GitHub link; null when they have none. */
export function useGithubPersonLinkQuery(
  viewerId: string,
): UseQueryResult<GithubPersonLink | null> {
  const source = useEnvironmentCloud();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useQuery(
    // `source` is the sign-in of the viewer the key already names; adding it
    // would refetch on its identity alone.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<GithubPersonLink | null>({
      queryKey: environmentQueryKeys.githubPersonLink(viewerId),
      meta: signInReadMeta(viewerId, null),
      queryFn: ({ signal }) => readGithubPersonLink(openCloud(source), signal),
      enabled: source !== null && viewerId.length > 0 && authorized,
      // Linking happens on other pages and in the browser.
      staleTime: 0,
    }),
  );
}

/** Ends the link the given version names, on the sign-in that pressed. */
export function useGithubPersonUnlinkMutation(
  viewerId: string,
): UseMutationResult<void, Error, string> {
  const source = useEnvironmentCloud();
  const queries = useQueryClient();
  const queryKey = environmentQueryKeys.githubPersonLink(viewerId);
  return usePressCapturedMutation<void, Error, string, EnvironmentCloud>(
    () => openCloud(source),
    {
      mutationKey: environmentMutationKeys.githubPersonUnlink(),
      mutationFn: (version, cloud) => unlinkGithubPerson(cloud, version),
      onSuccess: async () => {
        await queries.cancelQueries({ queryKey });
        queries.setQueryData<GithubPersonLink | null>(queryKey, null);
        void invalidateGithubPersonReads(queries, viewerId);
      },
      onSettled: () => queries.invalidateQueries({ queryKey }),
    },
  );
}
