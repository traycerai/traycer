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
  SkillPlacesKind,
} from "@/lib/skill-store/skills-pick";
import { useSkillStoreViewer } from "./use-skill-store-reads";

export type SkillPlacesPages = InfiniteData<SkillPlacesAnswer, string | null>;

/**
 * The search for the places skills apply to, as the person signed in: the
 * environments, tasks and bots whose name holds `query`, one page at a time,
 * in `environmentId` or, when it is null, in every environment the person
 * belongs to; `taskId` keeps the rows to one task and its bots. It reads
 * whenever it is mounted, so a caller mounts it only while its list is shown.
 * Nothing is kept once no list shows it: a task or bot removed meanwhile, or
 * one the person can no longer open, is never offered from an earlier answer.
 */
export function useSkillPlacesQuery(
  query: string,
  kind: SkillPlacesKind,
  environmentId: string | null,
  taskId: string | null,
): UseInfiniteQueryResult<SkillPlacesPages> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  // A read still on its way when its list goes would otherwise keep the
  // entry past `gcTime`, and the next opening would show its old rows.
  useEffect(
    () => () => {
      const queryKey = skillStoreQueryKeys.places(
        userId,
        query,
        kind,
        environmentId,
        taskId,
      );
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    },
    [queryClient, userId, query, kind, environmentId, taskId],
  );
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
      queryKey: skillStoreQueryKeys.places(
        userId,
        query,
        kind,
        environmentId,
        taskId,
      ),
      meta: signInReadMeta(userId, null),
      queryFn: ({ pageParam }) => {
        if (auth === null || userId === null) throw new Error();
        return readSkillPlaces(
          auth,
          userId,
          query,
          kind,
          environmentId,
          taskId,
          pageParam,
        );
      },
      initialPageParam: null,
      getNextPageParam: (lastPage) => lastPage.nextCursor,
      enabled: auth !== null && userId !== null,
      gcTime: 0,
    }),
  );
}
