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
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  markSignIn,
  signInMovedSince,
  signInSwitchedSince,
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

/** Where the person's sign-in stood when each team's claim read was last sent. */
const claimReadsSent = new WeakMap<AuthService, Map<string, SignInMark>>();

function sentClaimReads(auth: AuthService): Map<string, SignInMark> {
  let sent = claimReadsSent.get(auth);
  if (sent === undefined) {
    sent = new Map();
    claimReadsSent.set(auth, sent);
  }
  return sent;
}

function claimReadKey(userId: string, environmentId: string): string {
  return `${userId}\u0000${environmentId}`;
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
    // Fetched by the state, never by a mounted read, so the app's re-asker
    // does not reach it: a read that did not get through while the person's
    // sign-in moved under it is read again here, under the new one. Sent only
    // under `userId`'s own sign-in, and one that was someone else's while it
    // was out is read again.
    queryFn: async ({ signal }): Promise<ClaimedComputersResult> => {
      if (auth === null) return { kind: "unauthorized" };
      for (;;) {
        if (userId === null || auth.currentAuthEra().identity !== userId)
          return { kind: "unauthorized" };
        const mark = markSignIn(auth);
        sentClaimReads(auth).set(claimReadKey(userId, environmentId), mark);
        let answer: ClaimedComputersResult;
        try {
          answer = await auth.listClaimedComputers(environmentId, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          if (signInSwitchedSince(auth, mark)) continue;
          if (!signInMovedSince(auth, mark, userId)) throw error;
          continue;
        }
        if (signal.aborted) return answer;
        if (signInSwitchedSince(auth, mark)) continue;
        if (!isFailedClaimRead(answer) || !signInMovedSince(auth, mark, userId))
          return answer;
      }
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
  const query = queryClient.getQueryCache().build(queryClient, options);
  if (queryClient.isFetching(exact) > 0)
    await untilNoReadInFlight(queryClient, options.queryKey);
  for (;;) {
    if (!isLive()) return false;
    joinRead(query, reads);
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
  void readTeamForState(target, environmentId).then(
    (answered) => {
      if (answered) settleRead(target, environmentId, "finished");
      else reads.pending.delete(environmentId);
    },
    (error: unknown) => {
      if (error instanceof CancelledError) reads.pending.delete(environmentId);
      else settleRead(target, environmentId, "failed");
    },
  );
}

/**
 * A move that came while the read was out finds it pending and leaves it, so
 * a failure is read again here when the sign-in moved after its last send:
 * the query function itself reads again for a move before it answers.
 */
function settleRead(
  target: TeamReadTarget,
  environmentId: string,
  outcome: "finished" | "failed",
): void {
  settle(target.reads, outcome, environmentId);
  const sent = sentClaimReads(target.auth).get(
    claimReadKey(target.userId, environmentId),
  );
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
  hostId: string,
  answers: ReadonlyArray<{
    readonly teamName: string;
    readonly result: ClaimedComputersResult | undefined;
  }>,
): HostClaimFacts | null {
  let newest: (HostClaimFacts & { readonly at: number }) | null = null;
  for (const { teamName, result } of answers) {
    if (result?.kind !== "ok") continue;
    for (const claim of result.claims) {
      if (claim.hostId !== hostId) continue;
      const at = Date.parse(claim.claimedAt);
      if (newest === null || at > newest.at)
        newest = { claimantName: claim.claimantName, teamName, at };
    }
  }
  return newest === null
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
    return subscribeSignInMoved(auth, () => {
      // Another person's sign-in reads nothing for this one.
      if (auth.currentAuthEra().identity !== userId) return;
      for (const { environmentId } of teams)
        if (heldFailure(target, environmentId))
          rereadTeam(target, environmentId);
    });
  }, [auth, claimedState, queryClient, reads, teams, userId]);

  if (claimedState === null || reads === null) return null;
  // Today's cover until every team's read under this state has settled.
  const settled = teams.every(
    (team) =>
      reads.finished.has(team.environmentId) ||
      reads.failed.has(team.environmentId),
  );
  if (!settled) return null;
  return newestClaim(
    claimedState.hostId,
    teams.map((team, index) => ({
      teamName: team.label,
      result: reads.finished.has(team.environmentId)
        ? answers[index]?.data
        : undefined,
    })),
  );
}
