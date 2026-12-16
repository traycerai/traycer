import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { readSkillPlaces } from "@/lib/skill-store/skill-store-call";
import type {
  SkillPlacesAnswer,
  SkillPlacesKind,
} from "@/lib/skill-store/skills-pick";
import { useSkillStoreViewer } from "./use-skill-store-reads";

export type SkillPlacesPages = InfiniteData<SkillPlacesAnswer, string | null>;

/**
 * The search for the places skills apply to, as the person signed in: the
 * environments, tasks and bots whose name holds `query`, one page at a time,
 * in `environmentId` or, when it is null, in every environment the person
 * belongs to. It reads whenever it is mounted, so a caller mounts it only
 * while its list is shown.
 */
export function useSkillPlacesQuery(
  query: string,
  kind: SkillPlacesKind,
  environmentId: string | null,
): UseInfiniteQueryResult<SkillPlacesPages> {
  const { auth, userId } = useSkillStoreViewer();
  return useInfiniteQuery(
    // `auth` only sends as the person the key already names. The user id goes
    // with the call so a retry cannot leave as whoever is signed in now.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    infiniteQueryOptions<
      SkillPlacesAnswer,
      Error,
      SkillPlacesPages,
      readonly unknown[],
      string | null
    >({
      queryKey: skillStoreQueryKeys.places(userId, query, kind, environmentId),
      meta: signInReadMeta(userId, null),
      queryFn: ({ pageParam }) => {
        if (auth === null || userId === null) throw new Error();
        return readSkillPlaces(
          auth,
          userId,
          query,
          kind,
          environmentId,
          pageParam,
        );
      },
      initialPageParam: null,
      getNextPageParam: (lastPage) => lastPage.nextCursor,
      enabled: auth !== null && userId !== null,
    }),
  );
}
