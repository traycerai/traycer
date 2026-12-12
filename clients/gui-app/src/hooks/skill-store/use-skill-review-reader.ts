import { useEffect, useMemo, useState } from "react";
import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useWindowAttended } from "@/hooks/ui/use-window-attended";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import { SkillStoreNotAdmittedError } from "@/lib/skill-store/skill-store-call";
import {
  useSkillReviewRequestsStore,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import {
  skillListQueryOptions,
  useSkillStoreViewer,
} from "./use-skill-store-reads";

/** How long a round stays current, and how often one runs while the person is at the window. */
const REVIEW_ROUND_MS = 3 * 60 * 1000;

/** Lists read at once in a round, so a person in many teams does not ask for every one together. */
const LISTS_READ_AT_ONCE = 4;

/**
 * The bell's skill requests, read once per window and published for every
 * surface (`useSkillReviewRequests`).
 *
 * A round reads every configuration's list into the entry the Skills page
 * reads, so a read by either is the other's. A round runs at sign-in, when
 * the person comes back to the window and the last round is three minutes
 * old, and every three minutes while they stay; never in a hidden or
 * unfocused window, nor signed out. A list that fails keeps its last answer
 * and says nothing; one the store refuses because the person left that team
 * has none. A write on a skill starts a round at once (`useSkillStoreWrite`).
 */
export function useSkillReviewReader(): void {
  const { auth, userId } = useSkillStoreViewer();
  const attended = useWindowAttended();
  // The configurations are read once the window has been attended, and not
  // again on each return: who is in which team changes rarely, and a change
  // the app learns of reads them again by its own key.
  const [shown, setShown] = useState(attended);
  if (attended && !shown) setShown(true);
  const configurations = useReviewConfigurations(shown);
  const environmentIds = configurations.map(
    (configuration) => configuration.environmentId,
  );
  const queryClient = useQueryClient();
  useQuery(
    // `auth` sends as the person the key already names, and `queryClient` is
    // the window's one cache.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: skillStoreQueryKeys.reviewRound(userId, environmentIds),
      queryFn: async () => {
        // Each list keeps its own answer or failure in its own entry, so a
        // round never fails: it only asks again.
        await mapWithConcurrency(
          environmentIds,
          LISTS_READ_AT_ONCE,
          (environmentId) =>
            queryClient.prefetchQuery({
              ...skillListQueryOptions(auth, userId, environmentId),
              staleTime: 0,
            }),
        );
        return null;
      },
      enabled:
        attended &&
        auth !== null &&
        userId !== null &&
        environmentIds.length > 0,
      staleTime: REVIEW_ROUND_MS,
      refetchInterval: REVIEW_ROUND_MS,
    }),
  );
  // What the rounds and the Skills page last read; nothing is read from here.
  const lists = useQueries({
    queries: configurations.map((configuration) => ({
      ...skillListQueryOptions(auth, userId, configuration.environmentId),
      enabled: false,
    })),
    combine: listsHeld,
  });
  const requests = useMemo(
    () => reviewRequests(configurations, lists),
    [configurations, lists],
  );
  useEffect(() => {
    useSkillReviewRequestsStore.setState({ userId, requests });
  }, [userId, requests]);
}

interface ReviewConfiguration {
  readonly configurationId: ConfigurationId;
  readonly environmentId: string;
}

/** Personal and each team the signed-in person is in, from the directory Settings reads. */
function useReviewConfigurations(
  reads: boolean,
): readonly ReviewConfiguration[] {
  const directory = environmentReadData(useEnvironmentListQuery(reads));
  return useMemo(
    () =>
      directory?.environments.map((environment) => ({
        configurationId:
          environment.ownerKind === "user"
            ? PERSONAL_CONFIGURATION_ID
            : environment.environmentId,
        environmentId: environment.environmentId,
      })) ?? [],
    [directory],
  );
}

// Module-level so its identity is stable: `useQueries` re-runs `combine`
// whenever the function changes, and structurally shares what it returns.
function listsHeld(
  results: Array<UseQueryResult<SkillList>>,
): ReadonlyArray<SkillList | null> {
  return results.map((result) =>
    result.error instanceof SkillStoreNotAdmittedError
      ? null
      : (result.data ?? null),
  );
}

/**
 * The changes on skills this person reviews, once each, newest first. A
 * reviewer is sent every environment's waiting change, so a team's skill that
 * reaches Personal lists it there too; the team's page is where its strip is.
 */
function reviewRequests(
  configurations: readonly ReviewConfiguration[],
  lists: ReadonlyArray<SkillList | null>,
): readonly SkillReviewRequest[] {
  const byChange = new Map<string, SkillReviewRequest>();
  configurations.forEach((configuration, index) => {
    for (const skill of lists[index]?.skills ?? []) {
      if (!skill.reviewer) continue;
      for (const change of skill.waiting) {
        const key = `${skill.skillId}:${change.version}`;
        const held = byChange.get(key);
        if (
          held === undefined ||
          (held.configurationId === PERSONAL_CONFIGURATION_ID &&
            configuration.configurationId !== PERSONAL_CONFIGURATION_ID)
        )
          byChange.set(key, {
            configurationId: configuration.configurationId,
            environmentId: configuration.environmentId,
            skill,
            change,
          });
      }
    }
  });
  return [...byChange.values()].sort((a, b) => b.change.at - a.change.at);
}
