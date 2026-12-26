import { useEffect } from "react";
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { readSkillPlaces } from "@/lib/skill-store/skill-store-call";
import type {
  SkillPlacesAnswer,
  SkillPlacesSearch,
} from "@/lib/skill-store/skills-pick";
import { useSkillStoreViewer } from "./use-skill-store-reads";

/** One page of a search, with the words it answers. */
interface SkillPlacesPage extends SkillPlacesAnswer {
  readonly query: string;
}

export type SkillPlacesPages = InfiniteData<SkillPlacesPage, string | null>;

/**
 * The search for the places skills apply to, as the person signed in: the
 * environments, tasks and bots whose name holds `search.query`, one page at a
 * time. While another search is on its way, the pages of the one before stay,
 * but not when it is tried again after a failure. So a caller is made afresh for
 * another account or environment. It reads whenever it is mounted, so a caller
 * mounts it only while its list is shown. Nothing is kept once no list shows it:
 * a task or bot removed meanwhile, or one the person can no longer open, is
 * never offered from an earlier opening's answer.
 */
export function useSkillPlacesQuery(
  search: SkillPlacesSearch,
): UseInfiniteQueryResult<SkillPlacesPages> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const queryKey = skillStoreQueryKeys.places(userId, search);
  const { query, kind, environmentId, taskId } = search;
  // A read still on its way when its list goes would otherwise keep the
  // entry past `gcTime`, and the next opening would show its old rows.
  useEffect(
    () => () => {
      const goneKey = skillStoreQueryKeys.places(userId, {
        query,
        kind,
        environmentId,
        taskId,
      });
      void queryClient.cancelQueries({ queryKey: goneKey, exact: true });
      queryClient.removeQueries({ queryKey: goneKey, exact: true });
    },
    [queryClient, userId, query, kind, environmentId, taskId],
  );
  return useInfiniteQuery(
    infiniteQueryOptions<
      SkillPlacesPage,
      Error,
      SkillPlacesPages,
      readonly unknown[],
      string | null
    >(
      // `auth` only sends as the person the key already names. The user id goes
      // with the call so a retry cannot leave as whoever is signed in now.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      {
        queryKey,
        meta: signInReadMeta(userId, null),
        queryFn: async ({ pageParam }) => {
          if (auth === null || userId === null) throw new Error();
          const page = await readSkillPlaces(auth, userId, search, pageParam);
          return { ...page, query };
        },
        initialPageParam: null,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        enabled: auth !== null && userId !== null,
        placeholderData: (before) =>
          queryClient.getQueryState(queryKey)?.errorUpdateCount
            ? undefined
            : before,
        gcTime: 0,
      },
    ),
  );
}
