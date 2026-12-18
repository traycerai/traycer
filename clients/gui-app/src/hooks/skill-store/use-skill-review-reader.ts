import { useEffect, useMemo, useState } from "react";
import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type Query,
  type UseQueryResult,
} from "@tanstack/react-query";
import { environmentDirectoryRows } from "@traycer-clients/shared/environment/environment-list";
import {
  isWindowAttended,
  useWindowAttended,
} from "@/hooks/ui/use-window-attended";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import {
  isSkillActivityOf,
  isSkillListOf,
  skillStoreQueryKeys,
} from "@/lib/query-keys";
import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import { changedWithoutApproval } from "@/lib/skill-store/skill-activity";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  useSkillChangeLinesStore,
  type SkillChangeLine,
} from "@/stores/notifications/skill-change-lines-store";
import {
  useSkillReviewRequestsStore,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import {
  skillActivitySeenQueryOptions,
  skillListQueryOptions,
  useSkillStoreViewer,
  type SkillActivityAnswer,
  type SkillListAnswer,
} from "./use-skill-store-reads";

/** How long a round stays current, and how often one runs while the person is at the window. */
const REVIEW_ROUND_MS = 3 * 60 * 1000;

/** Configurations read at once in a round, so a person in many teams does not ask for every one together. */
const CONFIGURATIONS_READ_AT_ONCE = 4;

/** Whether a round sent every configuration's reads, or left some unsent. */
type RoundReach = "every" | "some";

/**
 * The bell's skill requests and changed-without-approval lines, read once per
 * window and published for every surface (`useSkillReviewRequests`,
 * `useSkillChangeLines`), with each environment's seen moment, which hides a
 * waiting row the person has read (`useBellSkillReviewRows`).
 *
 * A round reads every configuration's list, and what changed there after the
 * person's seen moment, into the entries the Skills page reads, so a read by
 * either is the other's. A round runs at each verified
 * sign-in, when the person comes back to the window and the last round is
 * three minutes old, and every three minutes while they stay. Nothing is
 * read in a hidden or unfocused window, nor signed out, a configuration still
 * queued in a round included. A list that fails keeps its last answer and
 * says nothing; one the store refuses because the person left that team has
 * none. A write on a skill starts a round at once (`useSkillStoreWrite`).
 */
export function useSkillReviewReader(): void {
  const { auth, userId } = useSkillStoreViewer();
  const attended = useWindowAttended();
  // Each verified sign-in starts the bell afresh, the same person back within
  // three minutes included. A refreshed token keeps the person, so it is not
  // one.
  const [signIn, setSignIn] = useState({ userId, count: 0 });
  if (signIn.userId !== userId) setSignIn({ userId, count: signIn.count + 1 });
  const queryClient = useQueryClient();
  // A list or activity read still out from before this sign-in belongs to the
  // session that sent it: it is dropped before this sign-in's first round,
  // which would otherwise join it. Within a sign-in, reads still join each
  // other. Declared before the round so it runs first.
  useEffect(() => {
    // The window's first sign-in has no earlier session to detach from.
    if (signIn.userId === null || signIn.count === 0) return;
    const isRoundRead = (query: Query): boolean =>
      isSkillListOf(signIn.userId, query.queryKey) ||
      isSkillActivityOf(signIn.userId, query.queryKey);
    void queryClient
      .cancelQueries({ predicate: isRoundRead })
      // A read a screen shows was waiting on one of them: it reads again,
      // joining this sign-in's first round where that has already begun.
      .then(() =>
        queryClient.invalidateQueries(
          { predicate: isRoundRead },
          { cancelRefetch: false },
        ),
      );
  }, [queryClient, signIn]);
  const configurations = useReviewConfigurations(
    auth,
    userId,
    signIn.count,
    attended,
  );
  const environmentIds = configurations.map(
    (configuration) => configuration.environmentId,
  );
  useQuery(
    // `auth` sends as the person the key already names, and `queryClient` is
    // the window's one cache.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: skillStoreQueryKeys.reviewRound(
        userId,
        signIn.count,
        environmentIds,
      ),
      queryFn: async ({ signal }): Promise<RoundReach> => {
        // Asked as each configuration is sent, not once for the round: one
        // still queued when the person leaves the window or signs out, or
        // when a newer round replaces this one, is not sent.
        const mayRead = (): boolean =>
          !signal.aborted &&
          isWindowAttended() &&
          signedInUserId(useAuthStore.getState()) === userId;
        let unsent: readonly string[] = environmentIds;
        // Coming back while the round still runs joins it rather than
        // starting another, so what it skipped meanwhile is sent before it
        // ends. Each pass sends at least one configuration, or ends the round.
        while (unsent.length > 0 && mayRead()) {
          // Each read keeps its own answer or failure in its own entry, so a
          // round never fails: it only asks again. A bell read that fails
          // waits for the next round rather than trying again later, when the
          // person may have left.
          const sent = await mapWithConcurrency(
            unsent,
            CONFIGURATIONS_READ_AT_ONCE,
            async (environmentId) => {
              if (!mayRead()) return false;
              await Promise.all([
                queryClient.prefetchQuery({
                  ...skillListQueryOptions(auth, userId, environmentId),
                  staleTime: 0,
                  retry: false,
                }),
                queryClient.prefetchQuery({
                  ...skillActivitySeenQueryOptions(auth, userId, environmentId),
                  staleTime: 0,
                  retry: false,
                }),
              ]);
              return true;
            },
          );
          unsent = unsent.filter((_, index) => !sent[index]);
        }
        return unsent.length === 0 ? "every" : "some";
      },
      enabled:
        attended &&
        auth !== null &&
        userId !== null &&
        environmentIds.length > 0,
      // A round that left a list unsent is due again as soon as the person is
      // back, not three minutes later.
      staleTime: (query) =>
        query.state.data === "every" ? REVIEW_ROUND_MS : 0,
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
  const activities = useQueries({
    queries: configurations.map((configuration) => ({
      ...skillActivitySeenQueryOptions(
        auth,
        userId,
        configuration.environmentId,
      ),
      enabled: false,
    })),
    combine: activitiesHeld,
  });
  const seenUpTo = useMemo(
    () => seenMoments(configurations, activities),
    [configurations, activities],
  );
  useEffect(() => {
    useSkillReviewRequestsStore.setState({ userId, requests, seenUpTo });
  }, [userId, requests, seenUpTo]);
  const lines = useMemo(
    () => changeLines(configurations, activities),
    [configurations, activities],
  );
  useEffect(() => {
    useSkillChangeLinesStore.setState({ userId, lines });
  }, [userId, lines]);
}

interface ReviewConfiguration {
  readonly configurationId: ConfigurationId;
  readonly environmentId: string;
  /** "Personal", or the team's name. */
  readonly environmentName: string;
}

/**
 * Personal and each team the signed-in person is in, from the account's raw
 * directory: the bell needs which configurations there are and whose, not
 * the computers and roles Settings reads beside them. Read once per sign-in
 * and set of teams, and retry failures while the person is at the window.
 */
function useReviewConfigurations(
  auth: AuthService | null,
  userId: string | null,
  signIn: number,
  attended: boolean,
): readonly ReviewConfiguration[] {
  const teamIds = useAuthStore((state) => state.shareableTeams)
    .map((team) => team.teamId)
    .sort((a, b) => a.localeCompare(b));
  const directory = useQuery(
    // `auth` sends as the person the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: skillStoreQueryKeys.directory(userId, signIn, teamIds),
      meta: signInReadMeta(userId, null),
      queryFn: async () => {
        if (auth === null) throw new Error();
        return environmentDirectoryRows(await auth.listEnvironments());
      },
      enabled: attended && auth !== null && userId !== null,
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
      refetchInterval: (query) =>
        query.state.status === "error" ? REVIEW_ROUND_MS : false,
    }),
  );
  return useMemo(
    () =>
      directory.data?.map((environment) => ({
        configurationId:
          environment.ownerKind === "user"
            ? PERSONAL_CONFIGURATION_ID
            : environment.environmentId,
        environmentId: environment.environmentId,
        environmentName: environment.label,
      })) ?? [],
    [directory.data],
  );
}

// Module-level so its identity is stable: `useQueries` re-runs `combine`
// whenever the function changes, and structurally shares what it returns.
function listsHeld(
  results: Array<UseQueryResult<SkillListAnswer>>,
): ReadonlyArray<SkillListAnswer> {
  return results.map((result) => result.data ?? null);
}

function activitiesHeld(
  results: Array<UseQueryResult<SkillActivityAnswer>>,
): ReadonlyArray<SkillActivityAnswer> {
  return results.map((result) => result.data ?? null);
}

/** Each read configuration's seen moment, which the bell's waiting rows are read against too. */
function seenMoments(
  configurations: readonly ReviewConfiguration[],
  activities: ReadonlyArray<SkillActivityAnswer>,
): ReadonlyMap<string, number | null> {
  const seen = new Map<string, number | null>();
  configurations.forEach((configuration, index) => {
    const activity = activities[index];
    if (activity !== null)
      seen.set(configuration.environmentId, activity.seenUpTo);
  });
  return seen;
}

/** One line for each configuration where a change counts for the person since they last looked. */
function changeLines(
  configurations: readonly ReviewConfiguration[],
  activities: ReadonlyArray<SkillActivityAnswer>,
): readonly SkillChangeLine[] {
  return configurations.flatMap((configuration, index) => {
    const line = changedWithoutApproval(
      activities[index]?.skills ?? [],
      configuration.environmentName,
    );
    return line === null ? [] : [{ ...configuration, ...line }];
  });
}

/**
 * The changes on skills this person reviews, once each, newest first. A
 * reviewer is sent every environment's waiting change, so a team's skill that
 * reaches Personal lists it there too; the team's page is where its strip is.
 */
function reviewRequests(
  configurations: readonly ReviewConfiguration[],
  lists: ReadonlyArray<SkillListAnswer>,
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
            environmentName: configuration.environmentName,
            skill,
            change,
          });
      }
    }
  });
  return [...byChange.values()].sort((a, b) => b.change.at - a.change.at);
}
