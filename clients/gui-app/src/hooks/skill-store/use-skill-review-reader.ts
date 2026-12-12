import { useEffect, useMemo, useState } from "react";
import {
  CancelledError,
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
import { isSkillListOf, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  useSkillReviewRequestsStore,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import {
  skillListQueryOptions,
  useSkillStoreViewer,
  type SkillListAnswer,
} from "./use-skill-store-reads";

/** How long a round stays current, and how often one runs while the person is at the window. */
const REVIEW_ROUND_MS = 3 * 60 * 1000;

/** Lists read at once in a round, so a person in many teams does not ask for every one together. */
const LISTS_READ_AT_ONCE = 4;

/** Whether a round sent every configuration's list, or left some unsent. */
type RoundReach = "every" | "some";

/**
 * The bell's skill requests, read once per window and published for every
 * surface (`useSkillReviewRequests`).
 *
 * A round reads every configuration's list into the entry the Skills page
 * reads, so a read by either is the other's. A round runs at each verified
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
  // A list read still out from before this sign-in belongs to the session
  // that sent it: it is dropped before this sign-in's first round, which
  // would otherwise join it. Within a sign-in, reads still join each other.
  // Declared before the round so it runs first.
  useEffect(() => {
    // The window's first sign-in has no earlier session to detach from.
    if (signIn.userId === null || signIn.count === 0) return;
    const isList = (query: Query): boolean =>
      isSkillListOf(signIn.userId, query.queryKey);
    void queryClient
      .cancelQueries({ predicate: isList })
      // A list a screen shows was waiting on one of them: it reads again,
      // joining this sign-in's first round where that has already begun.
      .then(() =>
        queryClient.invalidateQueries(
          { predicate: isList },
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
        // Asked as each list is sent, not once for the round: one still
        // queued when the person leaves the window or signs out, or when a
        // newer round replaces this one, is not sent.
        const mayRead = (): boolean =>
          !signal.aborted &&
          isWindowAttended() &&
          signedInUserId(useAuthStore.getState()) === userId;
        let unsent: readonly string[] = environmentIds;
        // Coming back while the round still runs joins it rather than
        // starting another, so what it skipped meanwhile is sent before it
        // ends. So is a list whose read was dropped on its way: a write
        // drops the reads sent before it, and the new round it asks for
        // joins this one. Each pass sends every list still unsent, or ends
        // the round.
        while (unsent.length > 0 && mayRead()) {
          const sent = await mapWithConcurrency(
            unsent,
            LISTS_READ_AT_ONCE,
            async (environmentId) => {
              if (!mayRead()) return false;
              return queryClient
                .fetchQuery({
                  ...skillListQueryOptions(auth, userId, environmentId),
                  staleTime: 0,
                  // A bell read that fails waits for the next round rather
                  // than trying again later, when the person may have left.
                  retry: false,
                })
                .then(
                  () => true,
                  // A list that fails keeps its last answer in its own
                  // entry, so a round never fails on one: only a dropped
                  // read goes again.
                  (error: unknown) => !(error instanceof CancelledError),
                );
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
  useEffect(() => {
    useSkillReviewRequestsStore.setState({ userId, requests });
  }, [userId, requests]);
}

interface ReviewConfiguration {
  readonly configurationId: ConfigurationId;
  readonly environmentId: string;
}

/**
 * Personal and each team the signed-in person is in, from the account's raw
 * directory: the bell needs which configurations there are and whose, not
 * the computers and roles Settings reads beside them. Read once per sign-in
 * and set of teams, and only while the person is at the window.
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
      // Read again at the next sign-in or change of teams, never later on
      // its own, when the person may have left the window.
      retry: false,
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
            skill,
            change,
          });
      }
    }
  });
  return [...byChange.values()].sort((a, b) => b.change.at - a.change.at);
}
