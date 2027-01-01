import type { Query, QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import {
  attemptInFlightHasNotFailed,
  isActiveRefetchExempt,
} from "@/lib/host/query-invalidator";
import { isTransientCloudFailure } from "@/lib/host/transient-cloud-failure";

/**
 * A read whose last answer was a transient cloud failure. One that holds data
 * stays one while a re-ask is in flight (TanStack keeps `status: "error"`
 * beside the data until an answer lands); one with no data is `pending`
 * meanwhile. The cache-only carve-outs of the recovery sweep are never one.
 */
export function isTransientlyFailedRead(query: Query): boolean {
  return (
    query.state.status === "error" &&
    isTransientCloudFailure(query.state.error) &&
    !isActiveRefetchExempt(query)
  );
}

/**
 * How the attempt a ring met ended, read from that attempt's own settlement:
 * still in flight, failed transiently (the ring is spent), or ended any other
 * way (the ring is dropped).
 */
type AttemptOutcome = "in-flight" | "failed-transiently" | "ended-otherwise";

/** A ring remembered for one attempt of one read. */
interface OwedRing {
  /** The attempt in flight when the ring came (`Query.promise`). */
  readonly attempt: Promise<unknown>;
  /** Set when that attempt settles, never from the read's state. */
  outcome: AttemptOutcome;
}

/** One re-ask of a read by a sweep. */
interface Claim {
  /**
   * The read's latest attempt when this re-ask's cancel began: the one that
   * cancel ends, or the last that ended. Any other is newer.
   */
  after: Promise<unknown> | undefined;
  /** The attempt this re-ask's ask started; none until it starts. */
  attempt: Promise<unknown> | undefined;
  /**
   * A ring found the read failed after that attempt ended, before this re-ask
   * released it: the re-ask asks once more for that ring, unless an attempt
   * has begun since.
   */
  rungAfterEnd: boolean;
}

/**
 * Track claims per client and Query. An owed ring belongs to the attempt in
 * flight when it arrived. Retry only if that attempt itself fails transiently
 * and is still the latest. A newer attempt already answers the ring and must
 * never be cancelled or restarted for it.
 */
interface SweepState {
  /** The reads a sweep has chosen and not finished re-asking. */
  readonly claimed: Map<Query, Claim>;
  /**
   * Drop a ring on success, other failures or cancellation, including reset,
   * removal or replacement. Respect a cancellation even without a refetch.
   */
  readonly owed: Map<Query, OwedRing>;
}

const sweeps = new WeakMap<QueryClient, SweepState>();

function sweepStateOf(client: QueryClient): SweepState {
  const existing = sweeps.get(client);
  if (existing !== undefined) return existing;
  const created: SweepState = { claimed: new Map(), owed: new Map() };
  sweeps.set(client, created);
  return created;
}

/**
 * On each host doorbell ring, including the opening ring, retry eligible
 * transiently failed reads for that host at most once each. The cache bounds
 * the work. Active reads refetch, unobserved reads become stale until mount,
 * and mutations are never replayed.
 *
 * Claim all selected reads synchronously before awaiting cancellation so
 * overlapping sweeps cannot restart them. Release each on its own answer. The
 * sweep waits for all its retries. Query failures do not reject it.
 *
 * Rings and responses travel on separate sockets and can arrive out of order.
 * Coalesce rings during an in-flight attempt under the SweepState rules. A
 * claimed retry that has yet to start already covers the ring.
 *
 * Removing a Query retires its claim and remembered ring. A replacement with
 * the same key must be left alone.
 */
export async function sweepTransientCloudFailures(
  client: QueryClient,
  hostId: string,
): Promise<void> {
  const state = sweepStateOf(client);
  const chosen: Query[] = [];
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: queryKeys.hostScope(hostId) })) {
    // A cache-only carve-out is never re-asked, so a ring neither chooses it
    // nor is owed to an attempt of its own.
    if (isActiveRefetchExempt(query)) continue;
    const claim = state.claimed.get(query);
    if (claim === undefined || supersedes(query, claim)) {
      if (
        isTransientlyFailedRead(query) &&
        !attemptInFlightHasNotFailed(query)
      ) {
        chosen.push(query);
      } else {
        oweRing(client, state, query);
      }
    } else if (claim.attempt !== undefined) {
      if (attemptInFlight(query) !== undefined) {
        oweRing(client, state, query);
      } else if (isTransientlyFailedRead(query)) {
        claim.rungAfterEnd = true;
      }
    }
  }
  const asks = chosen.map((query) => {
    // The ask about to start comes after this ring, and answers any ring owed
    // to the attempt it ends.
    takeOwedRing(state, query, query.promise);
    const claim: Claim = newClaim();
    state.claimed.set(query, claim);
    return { query, claim };
  });
  await Promise.all(
    asks.map(({ query, claim }) => reAsk(client, state, query, claim)),
  );
}

/**
 * Retry the claimed read. A ring during a transiently failed attempt or after
 * that failure can trigger another retry unless a newer attempt intervenes.
 * Check object identity at each step because cancellation and invalidation by
 * key could otherwise affect a replacement.
 */
async function reAsk(
  client: QueryClient,
  state: SweepState,
  query: Query,
  claim: Claim,
): Promise<void> {
  const filters = { queryKey: query.queryKey, exact: true };
  try {
    for (;;) {
      if (!isCurrentEntry(client, query)) return;
      claim.attempt = undefined;
      claim.after = query.promise;
      // A read in TanStack's retry backoff is still `fetching`; invalidating
      // it alone would only mark it stale. Cancel first, as the recovery
      // sweep does.
      await client.cancelQueries(filters);
      if (!isCurrentEntry(client, query)) return;
      // An attempt begun during the cancel began after the ring: it answers
      // the ring, and is not restarted for it.
      if (query.promise !== claim.after) return;
      const asked = client.invalidateQueries(filters);
      claim.attempt = attemptInFlight(query);
      await asked;
      if (!isCurrentEntry(client, query)) return;
      // An attempt begun since answers the rings, and is not cancelled for
      // them.
      if (query.promise !== claim.attempt) return;
      const spent = takeOwedRing(state, query, claim.attempt);
      const rung = claim.rungAfterEnd;
      claim.rungAfterEnd = false;
      if (!spent && !rung) return;
    }
  } finally {
    // Each read's own answer releases it: a read that failed again is the
    // next ring's to ask, however long another read of the sweep takes.
    if (state.claimed.get(query) === claim) state.claimed.delete(query);
    takeOwedRing(state, query, claim.attempt);
  }
}

function isCurrentEntry(client: QueryClient, query: Query): boolean {
  return client.getQueryCache().get(query.queryHash) === query;
}

function newClaim(): Claim {
  return { after: undefined, attempt: undefined, rungAfterEnd: false };
}

/**
 * Whether an attempt newer than `claim`'s re-ask knows about has begun on
 * `query`: one started during its cancel, or after its ask's attempt.
 */
function supersedes(query: Query, claim: Claim): boolean {
  return claim.attempt === undefined
    ? query.promise !== claim.after
    : query.promise !== claim.attempt;
}

function attemptInFlight(query: Query): Promise<unknown> | undefined {
  return query.state.fetchStatus === "fetching" ? query.promise : undefined;
}

/**
 * Takes the ring owed to `attempt` of `query`, if any; never a ring owed to
 * another attempt. True when that attempt failed transiently.
 */
function takeOwedRing(
  state: SweepState,
  query: Query,
  attempt: Promise<unknown> | undefined,
): boolean {
  const owed = state.owed.get(query);
  if (owed === undefined || owed.attempt !== attempt) return false;
  state.owed.delete(query);
  return owed.outcome === "failed-transiently";
}

/**
 * Remember one ring per in-flight attempt, replacing any older attempt's ring.
 */
function oweRing(client: QueryClient, state: SweepState, query: Query): void {
  const attempt = attemptInFlight(query);
  if (attempt === undefined || state.owed.get(query)?.attempt === attempt) {
    return;
  }
  const ring: OwedRing = { attempt, outcome: "in-flight" };
  state.owed.set(query, ring);
  // A cancel rejects the attempt with TanStack's `CancelledError`, which ends
  // it otherwise: the canceller decided not to ask.
  const settle = (outcome: AttemptOutcome): void => {
    ring.outcome = outcome;
    settleOwedRing(client, state, query, ring);
  };
  void attempt.then(
    () => settle("ended-otherwise"),
    (error: unknown) =>
      settle(
        isTransientCloudFailure(error)
          ? "failed-transiently"
          : "ended-otherwise",
      ),
  );
}

/**
 * Let the owning retry handle its ring. Otherwise the query's fetch awaited the
 * attempt first, so its outcome is visible before another retry starts.
 */
function settleOwedRing(
  client: QueryClient,
  state: SweepState,
  query: Query,
  ring: OwedRing,
): void {
  if (state.owed.get(query) !== ring) return;
  // A second re-ask started here would overlap the one that owns the ring,
  // and that one's sweep would resolve before this ask answers.
  if (state.claimed.get(query)?.attempt === ring.attempt) return;
  const failedTransiently = takeOwedRing(state, query, ring.attempt);
  if (!failedTransiently || query.promise !== ring.attempt) return;
  const claim: Claim = newClaim();
  state.claimed.set(query, claim);
  void reAsk(client, state, query, claim);
}
