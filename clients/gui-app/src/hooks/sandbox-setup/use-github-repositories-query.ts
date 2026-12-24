import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import {
  readGithubRepositoryPage,
  type GithubRepositoryCursor,
  type GithubRepositoryPage,
} from "@/lib/sandboxes/github-repository-source";

/**
 * The GitHub repositories the viewer can pick for this environment, a page at
 * a time. It reads whenever it is mounted, so a caller mounts it only while
 * its list is shown, and keeps nothing after.
 */
export function useGithubRepositoriesQuery(
  environmentId: string,
): UseInfiniteQueryResult<InfiniteData<GithubRepositoryPage>> {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  return useInfiniteQuery(
    infiniteQueryOptions({
      queryKey: sandboxSetupQueryKeys.githubRepositories(
        auth,
        userId,
        environmentId,
      ),
      meta: signInReadMeta(userId, null),
      initialPageParam: null as GithubRepositoryCursor | null,
      queryFn: ({ pageParam, signal }) => {
        if (auth === null) throw new Error("Could not load repositories.");
        return readGithubRepositoryPage(
          auth.environmentCloud(),
          environmentId,
          pageParam,
          signal,
        );
      },
      getNextPageParam: (page) => page.next,
      enabled: reads && auth !== null && userId !== null,
      gcTime: 0,
      staleTime: Number.POSITIVE_INFINITY,
    }),
  );
}
