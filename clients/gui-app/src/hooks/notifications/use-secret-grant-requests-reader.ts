import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { environmentDirectoryRows } from "@traycer-clients/shared/environment/environment-list";
import {
  isWindowAttended,
  useWindowAttended,
} from "@/hooks/ui/use-window-attended";
import type { AuthService } from "@/lib/auth/auth-service";
import type { PendingGrantRequestsFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { SandboxPendingRequestProjectionRow } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { projectionRowWarrantsInboxAttention } from "@/lib/notifications/secret-grant-inbox-attention";
import type { SecretRequestPermittedAction } from "@/lib/sandboxes/secret-request-view-model";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { notificationsQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  signedInUserId,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import {
  projectedSecretRequestFeedId,
  publishProjectedSecretGrantRequests,
  recordSecretGrantRequestSettled,
  useSecretGrantRequestsStore,
  type ProjectedSecretGrantRequest,
  type SecretEnvironmentAccessVerdict,
} from "@/stores/notifications/secret-grant-requests-store";

/** Steady-state background refresh cadence while attended with no action list open. */
const BACKGROUND_ROUND_MS = 3 * 60 * 1000;
/** Bounded refetch cadence while an actionable notifications or Home surface is open. */
const OPEN_SURFACE_ROUND_MS = 15_000;
/** Maximum environment pending-request lists queried concurrently in one round. */
const LISTS_READ_AT_ONCE = 4;

type RoundReach = "every" | "some";

interface SecretRequestEnvironmentTarget {
  readonly environmentId: string;
  readonly ownerKind: "organization" | "user";
  readonly teamName: string | null;
}

/** One environment's decision projection, as the person last read it. */
interface EnvironmentRequestsListAnswer {
  /** `null` when the read said nothing about the person's access there. */
  readonly verdict: SecretEnvironmentAccessVerdict | null;
  readonly requests: readonly SandboxPendingRequestProjectionRow[];
}

const UNKNOWN_ANSWER: EnvironmentRequestsListAnswer = {
  verdict: null,
  requests: [],
};

const EMPTY_ACCESS_RECORD: Readonly<
  Record<string, SecretEnvironmentAccessVerdict>
> = {};

function classifyPendingFetchResult(
  result: PendingGrantRequestsFetchResult,
): EnvironmentRequestsListAnswer {
  if (result.kind === "ok") {
    return {
      verdict: result.body.canDecide ? "decider" : "read-only",
      requests: result.body.requests,
    };
  }
  if (result.kind === "not-found") {
    return { verdict: "not-member", requests: [] };
  }
  if (result.kind === "unauthorized" && result.status === 403) {
    return { verdict: "read-only", requests: [] };
  }
  return UNKNOWN_ANSWER;
}

/** One environment's list, read as `userId` through `auth`. */
function listQueryOptions(
  auth: AuthService | null,
  userId: string | null,
  environmentId: string,
) {
  return queryOptions({
    queryKey: notificationsQueryKeys.secretRequestsEnvironment(
      userId,
      auth,
      environmentId,
    ),
    meta: signInReadMeta(userId, null),
    queryFn: async (): Promise<EnvironmentRequestsListAnswer> =>
      auth === null
        ? UNKNOWN_ANSWER
        : classifyPendingFetchResult(
            await auth.fetchPendingGrantRequests(environmentId),
          ),
  });
}

function answersHeld(
  results: Array<UseQueryResult<EnvironmentRequestsListAnswer>>,
): ReadonlyArray<EnvironmentRequestsListAnswer | null> {
  return results.map((result) => result.data ?? null);
}

function nonEmptyOrNull(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function buildProjectedState(
  targets: readonly SecretRequestEnvironmentTarget[],
  answers: ReadonlyArray<EnvironmentRequestsListAnswer | null>,
  now: number,
): {
  readonly requests: readonly ProjectedSecretGrantRequest[];
  readonly environmentAccessById: Readonly<
    Record<string, SecretEnvironmentAccessVerdict>
  >;
} {
  const accessById: Record<string, SecretEnvironmentAccessVerdict> = {};
  const byIdentity = new Map<string, ProjectedSecretGrantRequest>();

  targets.forEach((target, index) => {
    const answer = answers[index] ?? null;
    if (answer === null) return;
    if (answer.verdict !== null) {
      accessById[target.environmentId] = answer.verdict;
    }
    if (answer.verdict !== "decider") {
      return;
    }
    for (const row of answer.requests) {
      const requestId = row.requestId;
      if (!projectionRowWarrantsInboxAttention(row, now)) {
        continue;
      }
      const feedId = projectedSecretRequestFeedId(
        target.environmentId,
        requestId,
      );
      const taskTitle = nonEmptyOrNull(row.origin.taskRef);
      const agentTitle = nonEmptyOrNull(row.origin.requesterDisplayName);
      byIdentity.set(feedId, {
        feedId,
        environmentId: target.environmentId,
        ownerKind: target.ownerKind,
        teamName: target.teamName,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        detail: {
          kind: "grant-request",
          requestId,
          hostId: row.hostId,
          secretName: nonEmptyOrNull(row.secretName),
          destination: nonEmptyOrNull(row.destinationHost),
          port: row.port ?? null,
          protocol: nonEmptyOrNull(row.protocol),
          reason: row.redacted ? "" : (row.reason ?? ""),
          reasonRedacted: row.redacted,
          sandboxName: nonEmptyOrNull(row.hostName),
          environmentId: target.environmentId,
          teamName: target.teamName,
          decision: null,
          decidedBy: null,
          canDecide: true,
          ...(row.origin.agentId === null
            ? {}
            : { agentId: row.origin.agentId }),
          ...(row.origin.epicId === null ? {} : { epicId: row.origin.epicId }),
          ...(row.origin.chatId === null ? {} : { chatId: row.origin.chatId }),
          ...(taskTitle === null ? {} : { taskTitle }),
          ...(agentTitle === null ? {} : { agentTitle }),
        },
        permittedActions: [
          ...row.permittedActions,
        ] as readonly SecretRequestPermittedAction[],
      });
    }
  });

  return {
    requests: [...byIdentity.values()].sort(
      (left, right) => right.createdAt - left.createdAt,
    ),
    environmentAccessById: accessById,
  };
}

/**
 * The person's personal and team environments, from the account's raw
 * directory. Read once per sign-in and set of teams while `readable`, and
 * read again after a failure.
 */
function useSecretRequestEnvironmentTargets(
  auth: AuthService | null,
  userId: string | null,
  signIn: number,
  readable: boolean,
): readonly SecretRequestEnvironmentTarget[] {
  const shareableTeams = useAuthStore((state) => state.shareableTeams);
  const teamIds = useMemo(
    () =>
      shareableTeams
        .map((team) => team.teamId)
        .sort((left, right) => left.localeCompare(right)),
    [shareableTeams],
  );
  const directory = useQuery(
    queryOptions({
      queryKey: notificationsQueryKeys.secretRequestsDirectory(
        userId,
        auth,
        signIn,
        teamIds,
      ),
      meta: signInReadMeta(userId, null),
      queryFn: async () => {
        if (auth === null) throw new Error("Auth unavailable");
        return environmentDirectoryRows(await auth.listEnvironments());
      },
      enabled: readable && auth !== null && userId !== null,
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
      refetchInterval: (query) =>
        query.state.status === "error" ? BACKGROUND_ROUND_MS : false,
    }),
  );
  return useMemo(() => {
    const teamSlugById = new Map(
      shareableTeams.map((team) => [team.teamId, team.slug]),
    );
    return (
      directory.data?.map((environment): SecretRequestEnvironmentTarget => ({
        environmentId: environment.environmentId,
        ownerKind: environment.ownerKind,
        teamName:
          environment.ownerKind === "organization"
            ? (nonEmptyOrNull(environment.label) ??
              teamSlugById.get(environment.ownerId) ??
              null)
            : null,
      })) ?? []
    );
  }, [directory.data, shareableTeams]);
}

export function invalidateSecretGrantRequests(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: notificationsQueryKeys.secretRequestsAll(),
  });
}

/**
 * Window-wide reader for decision-authorized pending secret grant requests
 * across the signed-in person's team and personal environments. Mounted once,
 * at the app root beside the skill review reader, so badges and Needs you
 * count team requests while the inbox is closed; no surface mounts another.
 *
 * Reads nothing signed out, in a hidden or unfocused window, or with no
 * environment to read. Refreshes on sign-in, window focus return, terminal
 * request settlement, every three minutes, and every 15s while an actionable
 * notifications or Home surface is open. Clears on sign-out, identity change,
 * or lost membership.
 */
export function useSecretGrantRequestsReader(): void {
  const auth = useHostBinding()?.auth ?? null;
  const authStatus = useAuthStore((state) => state.status);
  const userId = useAuthStore(signedInUserId);
  const signedIn = authorizesCloudCapability(authStatus) && userId !== null;
  const attended = useWindowAttended();
  const popoverOpen = useNotificationsPopoverStore((state) => state.open);
  const openActionSurfaces = useSecretGrantRequestsStore(
    (state) => state.openActionSurfaces,
  );
  const openSurface = popoverOpen || openActionSurfaces > 0;

  const [signIn, setSignIn] = useState({ userId, count: 0 });
  if (signIn.userId !== userId) {
    setSignIn({ userId, count: signIn.count + 1 });
  }
  const queryClient = useQueryClient();

  // A list read still out from before this sign-in belongs to the session
  // that sent it: it is dropped before this sign-in's first round.
  useEffect(() => {
    if (!signedIn || signIn.userId === null || signIn.count === 0) return;
    const isPriorQuery = (query: Query): boolean =>
      notificationsQueryKeys.isSecretRequestsQueryOf(
        signIn.userId,
        query.queryKey,
      );
    void queryClient
      .cancelQueries({ predicate: isPriorQuery })
      .then(() =>
        queryClient.invalidateQueries(
          { predicate: isPriorQuery },
          { cancelRefetch: false },
        ),
      );
  }, [queryClient, signIn, signedIn]);

  // Refresh on focus return when previously unattended.
  const wasAttendedRef = useRef(attended);
  useEffect(() => {
    const regainedFocus = !wasAttendedRef.current && attended;
    wasAttendedRef.current = attended;
    if (regainedFocus && signedIn) {
      invalidateSecretGrantRequests(queryClient);
    }
  }, [attended, queryClient, signedIn]);

  const targets = useSecretRequestEnvironmentTargets(
    auth,
    userId,
    signIn.count,
    attended && signedIn,
  );
  const environmentIds = useMemo(
    () => targets.map((target) => target.environmentId),
    [targets],
  );
  const roundInterval = openSurface
    ? OPEN_SURFACE_ROUND_MS
    : BACKGROUND_ROUND_MS;

  useQuery(
    queryOptions({
      queryKey: notificationsQueryKeys.secretRequestsRound({
        userId,
        auth,
        signIn: signIn.count,
        environmentIds,
        openSurface,
      }),
      queryFn: async ({ signal }): Promise<RoundReach> => {
        const mayRead = (): boolean =>
          !signal.aborted &&
          isWindowAttended() &&
          authorizesCloudCapability(useAuthStore.getState().status) &&
          signedInUserId(useAuthStore.getState()) === userId;
        let unsent: readonly string[] = environmentIds;
        while (unsent.length > 0 && mayRead()) {
          const sent = await mapWithConcurrency(
            unsent,
            LISTS_READ_AT_ONCE,
            async (environmentId) => {
              if (!mayRead()) return false;
              await queryClient.prefetchQuery({
                ...listQueryOptions(auth, userId, environmentId),
                staleTime: 0,
                retry: false,
              });
              return true;
            },
          );
          unsent = unsent.filter((_, index) => !sent[index]);
        }
        return unsent.length === 0 ? "every" : "some";
      },
      enabled:
        attended && signedIn && auth !== null && environmentIds.length > 0,
      staleTime: (query) => (query.state.data === "every" ? roundInterval : 0),
      refetchInterval: attended && signedIn ? roundInterval : false,
    }),
  );

  const answers = useQueries({
    queries: targets.map((target) => ({
      ...listQueryOptions(auth, userId, target.environmentId),
      enabled: false,
    })),
    combine: answersHeld,
  });

  useEffect(() => {
    if (!signedIn) {
      publishProjectedSecretGrantRequests({
        userId: null,
        requests: [],
        environmentAccessById: EMPTY_ACCESS_RECORD,
      });
      return;
    }
    // Expiry is judged as the answers publish; render reads no clock.
    const projected = buildProjectedState(targets, answers, Date.now());
    publishProjectedSecretGrantRequests({
      userId,
      requests: projected.requests,
      environmentAccessById: projected.environmentAccessById,
    });
  }, [answers, signedIn, targets, userId]);
}

/**
 * Shared `onSettled` callback for `SecretGrantRequestCard` across every inbox
 * and Activity surface: records terminal outcome monotonically and refreshes
 * pending-request projections and sandbox grant summaries.
 */
export function useSecretGrantRequestSettledHandler(): (info: {
  readonly requestId: string;
  readonly environmentId: string | null;
  readonly status: string;
  readonly decidedBy: string | null;
}) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (info: {
      readonly requestId: string;
      readonly environmentId: string | null;
      readonly status: string;
      readonly decidedBy: string | null;
    }) => {
      const userId = signedInUserId(useAuthStore.getState());
      recordSecretGrantRequestSettled({
        userId,
        requestId: info.requestId,
        environmentId: info.environmentId,
        status: info.status,
        decidedBy: info.decidedBy,
        resolutionKind: null,
        secretName: null,
        settledAt: Date.now(),
      });
      invalidateSecretGrantRequests(queryClient);
    },
    [queryClient],
  );
}
