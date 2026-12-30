import {
  claimDisposition,
  useMoveActivities,
} from "@/stores/settings/move-activity";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  CancelledError,
  queryOptions,
  useQueries,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { ClaimedComputersResult } from "@traycer-clients/shared/auth/claimed-computers";
import type { HostDoorState } from "@traycer-clients/shared/host-transport/host-door-state";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  markSignIn,
  signInMovedSince,
  subscribeSignInMoved,
  type SignInMark,
} from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import type { HostClaimFacts } from "@/lib/host/window-narration";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostDoorStateStore } from "@/stores/host/host-door-state-store";

/** A state raised again is a new object and reads every team again; the same state remounted reads nothing more. */
interface StateReads {
  readonly pending: Set<string>;
  readonly finished: Set<string>;
  readonly failed: Set<string>;
  /** Where the sign-in stood when this state last sent each team's read. */
  readonly sentAt: Map<string, SignInMark>;
  readonly listeners: Set<() => void>;
  version: number;
}

const readsByState = new WeakMap<
  HostDoorState,
  WeakMap<AuthService, Map<string, StateReads>>
>();

function readsOf(
  state: HostDoorState,
  auth: AuthService,
  userId: string,
): StateReads {
  let byAuth = readsByState.get(state);
  if (byAuth === undefined) {
    byAuth = new WeakMap();
    readsByState.set(state, byAuth);
  }
  let byUser = byAuth.get(auth);
  if (byUser === undefined) {
    byUser = new Map();
    byAuth.set(auth, byUser);
  }
  const known = byUser.get(userId);
  if (known !== undefined) return known;
  const reads: StateReads = {
    pending: new Set(),
    finished: new Set(),
    failed: new Set(),
    sentAt: new Map(),
    listeners: new Set(),
    version: 0,
  };
  byUser.set(userId, reads);
  return reads;
}

/** A state's end cancels the read only when no other state is on it. */
const statesOnRead = new WeakMap<object, Set<StateReads>>();

function joinRead(query: object, reads: StateReads): void {
  let states = statesOnRead.get(query);
  if (states === undefined) {
    states = new Set();
    statesOnRead.set(query, states);
  }
  states.add(reads);
}

function leaveRead(query: object, reads: StateReads): void {
  statesOnRead.get(query)?.delete(reads);
}

function aloneOnRead(query: object, reads: StateReads): boolean {
  const states = statesOnRead.get(query);
  return states !== undefined && states.size === 1 && states.has(reads);
}

/** A read cancelled with the state that started it is reverted, so nothing it saw is kept. */
function claimedComputersOptions(
  auth: AuthService | null,
  userId: string | null,
  environmentId: string,
) {
  return queryOptions({
    queryKey: authQueryKeys.claimedComputers(auth, userId, environmentId),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
    // Sent only under `userId`'s own sign-in. A read still out when the
    // sign-in becomes someone else's is abandoned, so it answers as one that
    // did not get through, never with their claims, and the state that sent
    // it reads again once the sign-in is theirs (`rereadIfMoved`). The
    // answer is handed on as the service gives it: a step added after it
    // lets an earlier state's answer draw before a later one lands.
    queryFn: ({ signal }): Promise<ClaimedComputersResult> => {
      if (
        auth === null ||
        userId === null ||
        auth.currentAuthEra().identity !== userId
      )
        return Promise.resolve({ kind: "unauthorized" });
      const out = new AbortController();
      const abandon = (): void => out.abort();
      signal.addEventListener("abort", abandon, { once: true });
      // Only a new sign-in or sign-out changes whose sign-in it is.
      const stopWatching = auth
        .getRequestContextProvider()
        .onChange((_context, era) => {
          if (era.identity !== userId) abandon();
        });
      const read = auth.listClaimedComputers(environmentId, out.signal);
      const settled = (): void => {
        stopWatching();
        signal.removeEventListener("abort", abandon);
      };
      void read.then(settled, settled);
      return read;
    },
  });
}

/** An answer that names no claims because the read did not get through. */
function isFailedClaimRead(answer: ClaimedComputersResult): boolean {
  return answer.kind === "unauthorized" || answer.kind === "failed";
}

function untilNoReadInFlight(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (queryClient.isFetching({ queryKey, exact: true }) > 0) return;
      unsubscribe();
      resolve();
    });
  });
}

/**
 * A read in flight may predate the claim, so the state waits for it and reads
 * after, never cancelling it. A cancelled read that hands back earlier data is not an answer.
 */
interface TeamReadTarget {
  readonly queryClient: QueryClient;
  readonly auth: AuthService;
  readonly userId: string;
  readonly reads: StateReads;
  readonly state: HostDoorState;
}

async function readTeamForState(
  target: TeamReadTarget,
  environmentId: string,
): Promise<boolean> {
  const { queryClient, reads } = target;
  const isLive = (): boolean => isCurrentDoorState(target.state);
  const options = claimedComputersOptions(
    target.auth,
    target.userId,
    environmentId,
  );
  const exact = { queryKey: options.queryKey, exact: true };
  // The defaults carry the app's key hash. Without them this files a second
  // entry that `fetchQuery` never fills.
  const query = queryClient
    .getQueryCache()
    .build(queryClient, queryClient.defaultQueryOptions(options));
  if (queryClient.isFetching(exact) > 0)
    await untilNoReadInFlight(queryClient, options.queryKey);
  for (;;) {
    if (!isLive()) return false;
    joinRead(query, reads);
    // A read this call joins was sent earlier, so its older mark is kept.
    if (queryClient.isFetching(exact) === 0)
      reads.sentAt.set(environmentId, markSignIn(target.auth));
    try {
      const answersBefore = query.state.dataUpdateCount;
      await queryClient.fetchQuery({ ...options, staleTime: 0 });
      // A cancel that reverts hands back the data held before, and the count
      // with it: only an answer that landed during this read counts.
      if (query.state.dataUpdateCount > answersBefore) return isLive();
      if (queryClient.isFetching(exact) === 0) throw new CancelledError();
    } catch (error) {
      // Cancelled with a replacement in flight: that read began after this
      // state asked, so it is followed.
      if (
        !(error instanceof CancelledError) ||
        queryClient.isFetching(exact) === 0
      )
        throw error;
    } finally {
      leaveRead(query, reads);
    }
  }
}

/**
 * A read cancelled with no replacement starts again while the state is current and
 * has a consumer: a remount that cancelled it may have run its effect first.
 */
function startTeamRead(target: TeamReadTarget, environmentId: string): void {
  const { reads } = target;
  if (
    reads.pending.has(environmentId) ||
    reads.finished.has(environmentId) ||
    reads.failed.has(environmentId)
  )
    return;
  reads.pending.add(environmentId);
  const isLive = (): boolean => isCurrentDoorState(target.state);
  void readTeamForState(target, environmentId).then(
    (answered) => {
      if (answered) settleRead(target, environmentId, "finished");
      else reads.pending.delete(environmentId);
    },
    (error: unknown) => {
      if (!(error instanceof CancelledError)) {
        settleRead(target, environmentId, "failed");
        return;
      }
      reads.pending.delete(environmentId);
      if (isLive() && reads.listeners.size > 0)
        startTeamRead(target, environmentId);
    },
  );
}

/**
 * A held failure read again after the sign-in moved. Until its answer lands it
 * stays settled as it was, so the cover does not change in between.
 */
function rereadTeam(target: TeamReadTarget, environmentId: string): void {
  const { reads } = target;
  if (reads.pending.has(environmentId)) return;
  reads.pending.add(environmentId);
  // A read cancelled with no answer asked nothing: the held failure keeps the
  // mark it was read at, so a remount with the sign-in unchanged asks again.
  const failedAt = reads.sentAt.get(environmentId);
  void readTeamForState(target, environmentId).then(
    (answered) => {
      if (answered) settleRead(target, environmentId, "finished");
      else reads.pending.delete(environmentId);
    },
    (error: unknown) => {
      if (!(error instanceof CancelledError)) {
        settleRead(target, environmentId, "failed");
        return;
      }
      reads.pending.delete(environmentId);
      if (failedAt === undefined) reads.sentAt.delete(environmentId);
      else reads.sentAt.set(environmentId, failedAt);
      // A remount that came before this ran found the read pending and asked
      // nothing, so the held failure is asked here while it has a consumer.
      if (isCurrentDoorState(target.state) && reads.listeners.size > 0)
        rereadIfMoved(target, environmentId);
    },
  );
}

/**
 * A move that came while the read was out finds it pending and leaves it, so
 * a failure is read again here when the sign-in moved after this state sent
 * it.
 */
function settleRead(
  target: TeamReadTarget,
  environmentId: string,
  outcome: "finished" | "failed",
): void {
  settle(target.reads, outcome, environmentId);
  rereadIfMoved(target, environmentId);
}

/** A held failure whose sign-in moved after this state sent its read. */
function rereadIfMoved(target: TeamReadTarget, environmentId: string): void {
  const sent = target.reads.sentAt.get(environmentId);
  if (
    sent !== undefined &&
    heldFailure(target, environmentId) &&
    signInMovedSince(target.auth, sent, target.userId)
  )
    rereadTeam(target, environmentId);
}

/** A failed read, or an answer that names no claims because it did not get through. */
function heldFailure(target: TeamReadTarget, environmentId: string): boolean {
  const { reads, queryClient, auth, userId } = target;
  if (reads.failed.has(environmentId)) return true;
  if (!reads.finished.has(environmentId)) return false;
  const answer = queryClient.getQueryData<ClaimedComputersResult>(
    authQueryKeys.claimedComputers(auth, userId, environmentId),
  );
  return answer !== undefined && isFailedClaimRead(answer);
}

function settle(
  reads: StateReads,
  outcome: "finished" | "failed",
  environmentId: string,
): void {
  reads.pending.delete(environmentId);
  reads.finished.delete(environmentId);
  reads.failed.delete(environmentId);
  reads[outcome].add(environmentId);
  reads.version += 1;
  for (const listener of reads.listeners) listener();
}

function isCurrentDoorState(state: HostDoorState): boolean {
  return useHostDoorStateStore.getState().byHost.get(state.hostId) === state;
}

function newestClaim(
  userId: string,
  hostId: string,
  answers: ReadonlyArray<{
    readonly teamName: string;
    readonly environmentId: string;
    readonly result: ClaimedComputersResult | undefined;
  }>,
): HostClaimFacts | null {
  let newest: (HostClaimFacts & { readonly at: number }) | null = null;
  let quiet = false;
  for (const { teamName, environmentId, result } of answers) {
    if (result?.kind !== "ok") continue;
    for (const claim of result.claims) {
      if (claim.hostId !== hostId) continue;
      const at = Date.parse(claim.claimedAt);
      if (newest === null || at > newest.at) {
        newest = { claimantName: claim.claimantName, teamName, at };
        quiet = claimDisposition(userId, environmentId, claim) !== "tell";
      }
    }
  }
  return newest === null || quiet
    ? null
    : { claimantName: newest.claimantName, teamName: newest.teamName };
}

/**
 * `null` until every team's claims are read, once per state; the newest claim
 * naming this computer gives the claimant.
 */
export function useHostClaim(
  hostId: string | null,
  doorState: HostDoorState | null,
): HostClaimFacts | null {
  const claimedState =
    hostId !== null &&
    doorState !== null &&
    doorState.kind === "host-claimed" &&
    doorState.hostId === hostId
      ? doorState
      : null;
  const claimed = claimedState !== null;
  const binding = useHostBinding();
  const auth = binding?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const queryClient = useQueryClient();
  const reads =
    claimedState === null || auth === null || userId === null
      ? null
      : readsOf(claimedState, auth, userId);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (reads === null) return () => undefined;
      reads.listeners.add(listener);
      return () => {
        reads.listeners.delete(listener);
      };
    },
    [reads],
  );
  useSyncExternalStore(subscribe, () => reads?.version ?? 0);
  // Null-tolerant: the window's narration mounts at the app root, where there may be no host runtime.
  const environments = useEnvironmentListQuery(claimed);
  const teams = useMemo(
    () =>
      (environments.data?.environments ?? []).filter(
        (environment) => environment.ownerKind === "organization",
      ),
    [environments.data],
  );
  const answers = useQueries({
    queries: teams.map((team) => ({
      ...claimedComputersOptions(auth, userId, team.environmentId),
      // Read only by the state's own read below, never on mount.
      enabled: false,
    })),
  });

  useEffect(() => {
    if (
      claimedState === null ||
      reads === null ||
      auth === null ||
      userId === null
    )
      return;
    const target: TeamReadTarget = {
      queryClient,
      auth,
      userId,
      reads,
      state: claimedState,
    };
    for (const team of teams) startTeamRead(target, team.environmentId);
    return () => {
      // An unmount or remount keeps the reads; a state the store dropped ends them, unless another needs them.
      if (isCurrentDoorState(claimedState)) return;
      for (const environmentId of reads.pending) {
        const queryKey = authQueryKeys.claimedComputers(
          auth,
          userId,
          environmentId,
        );
        const query = queryClient
          .getQueryCache()
          .find({ queryKey, exact: true });
        if (
          query !== undefined &&
          aloneOnRead(query, reads) &&
          !query.isActive()
        )
          void queryClient.cancelQueries({ queryKey, exact: true });
      }
    };
  }, [auth, claimedState, queryClient, reads, teams, userId]);

  // A team read that failed is held for the state, with nothing to retry it.
  useEffect(() => {
    if (
      claimedState === null ||
      reads === null ||
      auth === null ||
      userId === null
    )
      return;
    const target: TeamReadTarget = {
      queryClient,
      auth,
      userId,
      reads,
      state: claimedState,
    };
    // A move with nothing mounted to hear it is caught here, on mounting.
    const rereadMoved = (): void => {
      for (const { environmentId } of teams)
        rereadIfMoved(target, environmentId);
    };
    const unsubscribe = subscribeSignInMoved(auth, rereadMoved);
    rereadMoved();
    return unsubscribe;
  }, [auth, claimedState, queryClient, reads, teams, userId]);

  useMoveActivities((entries) => (claimedState === null ? null : entries));
  if (claimedState === null || reads === null || userId === null) return null;
  // Today's cover until every team's read under this state has settled.
  const settled = teams.every(
    (team) =>
      reads.finished.has(team.environmentId) ||
      reads.failed.has(team.environmentId),
  );
  if (!settled) return null;
  return newestClaim(
    userId,
    claimedState.hostId,
    teams.map((team, index) => ({
      teamName: team.label,
      environmentId: team.environmentId,
      result: reads.finished.has(team.environmentId)
        ? answers[index]?.data
        : undefined,
    })),
  );
}
