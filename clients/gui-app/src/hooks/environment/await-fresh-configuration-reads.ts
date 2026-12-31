import type { Query, QueryCache, QueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  hostOverrideQueryKeys,
  matchesConnectorNamesRead,
} from "@/lib/query-keys/host-override-keys";

const ITEMS_METHOD = "environment.configuration.items";

interface SavedOutcome {
  readonly outcome: string;
}

/**
 * After a configuration write returns `saved`, wait until each active read
 * of that write has a newer `dataUpdateCount` than the one sampled after
 * cancelling whatever was already in flight. A paused or failed read makes
 * the wait fail. Inactive reads are not fenced. The broad invalidate is
 * started and not awaited: only the fenced queries' in-flight fetches are
 * joined, so a cancelled refetch cannot resolve this as success.
 */
export async function awaitFreshReads(
  queryClient: QueryClient,
  matches: (queryKey: readonly unknown[]) => boolean,
  invalidate: () => void,
): Promise<boolean> {
  const cache = queryClient.getQueryCache();
  await cancelActiveReads(cache, matches);
  const watched = activeReads(cache, matches);
  if (watched.length === 0) {
    invalidate();
    return true;
  }
  const asked = updateCounts(watched);
  const gate = { paused: false };
  const stop = cache.subscribe((event) => {
    if (event.type !== "updated") return;
    const query = cache.get(event.query.queryHash);
    if (query === undefined || !matches(query.queryKey)) return;
    if (query.state.fetchStatus === "paused") gate.paused = true;
  });
  try {
    invalidate();
    await joinInFlightReads(cache, asked);
    await Promise.resolve();
  } finally {
    stop();
  }
  if (gate.paused) return false;
  return countsAdvanced(cache, asked);
}

/**
 * Host-override reads for one environment, under any viewer or host. The
 * connector names are left out: no override or provider item write changes them.
 */
export function matchesHostOverrideRead(
  queryKey: readonly unknown[],
  environmentId: string,
): boolean {
  const prefix = hostOverrideQueryKeys.environment(environmentId);
  return (
    prefix.every((part, index) => queryKey[index] === part) &&
    !matchesConnectorNamesRead(queryKey, environmentId)
  );
}

/** `environment.configuration.items` for one environment, on any host scope. */
export function matchesConfigurationItemsRead(
  queryKey: readonly unknown[],
  environmentId: string,
): boolean {
  if (!hostQueryKeys.matchesMethodOnAnyHost(queryKey, ITEMS_METHOD)) {
    return false;
  }
  return environmentIdAt(queryKey, ITEMS_METHOD) === environmentId;
}

/** Item writes also move the environment's host-override reads. */
export function matchesProviderItemWriteReads(
  queryKey: readonly unknown[],
  environmentId: string,
): boolean {
  return (
    matchesHostOverrideRead(queryKey, environmentId) ||
    matchesConfigurationItemsRead(queryKey, environmentId)
  );
}

/**
 * Refreshes on every settled write. A failed fence after `saved` throws
 * `failedText` so `save()` returns false. A structured conflict, a forbidden
 * answer, or a thrown RPC is returned or rethrown as-is, and still refreshes.
 */
export async function commitFencedWrite<T extends SavedOutcome>(args: {
  readonly run: () => Promise<T>;
  readonly failedText: string;
  readonly refresh: () => void;
  readonly fence: () => Promise<boolean>;
}): Promise<T> {
  let answer: T;
  try {
    answer = await args.run();
  } catch (error) {
    args.refresh();
    throw error;
  }
  if (answer.outcome !== "saved") {
    args.refresh();
    return answer;
  }
  const fresh = await args.fence();
  if (!fresh) throw new Error(args.failedText);
  return answer;
}

function activeReads(
  cache: QueryCache,
  matches: (queryKey: readonly unknown[]) => boolean,
): Query[] {
  return cache
    .getAll()
    .filter((query) => query.isActive() && matches(query.queryKey));
}

async function cancelActiveReads(
  cache: QueryCache,
  matches: (queryKey: readonly unknown[]) => boolean,
): Promise<void> {
  await Promise.all(
    activeReads(cache, matches).map((query) =>
      query.cancel({ revert: true }).then(
        () => undefined,
        () => undefined,
      ),
    ),
  );
}

function updateCounts(queries: readonly Query[]): Map<string, number> {
  return new Map(
    queries.map((query) => [query.queryHash, query.state.dataUpdateCount]),
  );
}

async function joinInFlightReads(
  cache: QueryCache,
  asked: ReadonlyMap<string, number>,
): Promise<void> {
  const joins: Promise<void>[] = [];
  for (const hash of asked.keys()) {
    const query = cache.get(hash);
    if (query === undefined || query.state.fetchStatus !== "fetching") continue;
    joins.push(settledFetch(query));
  }
  await Promise.all(joins);
}

function settledFetch(query: Query): Promise<void> {
  return query.fetch(undefined, { cancelRefetch: false }).then(
    () => undefined,
    () => undefined,
  );
}

function countsAdvanced(
  cache: QueryCache,
  asked: ReadonlyMap<string, number>,
): boolean {
  for (const [hash, count] of asked) {
    const query = cache.get(hash);
    if (query === undefined || !query.isActive()) continue;
    if (query.state.fetchStatus === "paused") return false;
    if (query.state.dataUpdateCount <= count) return false;
  }
  return true;
}

function environmentIdAt(
  queryKey: readonly unknown[],
  method: string,
): string | null {
  const params = queryKey[queryKey.indexOf(method) + 1];
  if (typeof params !== "object" || params === null) return null;
  if (!("environmentId" in params)) return null;
  const environmentId = params.environmentId;
  return typeof environmentId === "string" ? environmentId : null;
}
