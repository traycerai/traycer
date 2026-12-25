import { replaceEqualDeep } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ViewReplicaAddress } from "@traycer-clients/shared/view-replica/identity";
import {
  listTasksSortSchema,
  type ListTasksResponse,
  type TaskFilters,
} from "@traycer/protocol/host/epic/unary-schemas";
import { z } from "zod";
import type { HostRpcRegistry } from "@/lib/host";
import {
  composeHistoryPage,
  type HistoryHostContribution,
} from "@/lib/history-composition/compose-history-page";
import { withHistoryRowPeer, type HistoryListedPage } from "./history-row-peer";

/**
 * The host's contribution to the UNFILTERED History listing, as this client
 * last learned it, per account and host. A cached History page paints only
 * through it (`historyReplicaService`'s paint gate): `pending` holds the
 * paint, because a page painted before the host said which tasks it deleted
 * could show one of them.
 */
export type HistoryHostContributionState =
  | { readonly kind: "pending" }
  | HistoryHostContribution;

/**
 * Reads the host's contribution for `filters`. A host whose local store may
 * still open answers `complete: false, willComplete: true`; the read then
 * asks again with `awaitComplete`, which the host holds until the store has
 * opened or settled as unavailable, so nothing here waits on a timer.
 * `onIncomplete` hears that first answer, for a caller that holds a paint on
 * it.
 *
 * Everything that is not a complete answer - no client, a host that predates
 * the method, a transport failure, a store that cannot be read - is `absent`:
 * the page is composed as the pool's alone and states reduced coverage. Only
 * the caller's own abort rejects.
 */
export async function readHistoryHostContribution(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly filters: TaskFilters | null;
  readonly signal: AbortSignal | undefined;
  readonly onIncomplete: (() => void) | null;
}): Promise<HistoryHostContribution> {
  const { client, signal } = input;
  if (client === null) return ABSENT;
  let awaitComplete = false;
  for (;;) {
    const read = await client
      .requestWithSignal(
        "epic.localHistory.read",
        { filters: input.filters, awaitComplete },
        signal,
      )
      .catch((error: unknown) => {
        if (signal?.aborted === true) throw error;
        return null;
      });
    if (read === null) return ABSENT;
    if (read.complete) return { kind: "contributed", read };
    if (!read.willComplete) return ABSENT;
    if (!awaitComplete) input.onIncomplete?.();
    awaitComplete = true;
  }
}

const ABSENT: HistoryHostContribution = { kind: "absent" };

/** A computer's answer, with the start of the read it came from. */
export interface SettledHistoryContribution {
  readonly contribution: HistoryHostContribution;
  /**
   * From {@link startUnfilteredHistoryContributionRead}, in any window; a
   * whole millisecond once handed to another.
   */
  readonly readStartedAt: number;
}

/** The last answer learned for each (account, host) scope. */
const settled = new Map<string, SettledHistoryContribution>();
/** The newest read start this window has seen, its own or another window's. */
let latestReadStart = 0;
/**
 * Orders this window's reads within a millisecond without reaching the next.
 * A power of two, so adding it to a clock time is exact.
 */
const READ_START_STEP = 1 / 1024;
/**
 * The reads of each scope still in flight. A scope is `pending` while any is,
 * so one reader giving up never releases the paint another still holds, in
 * whichever order they finish.
 */
const holds = new Map<string, Set<symbol>>();
const listeners = new Set<() => void>();

function scopeKey(
  accountId: string,
  hostId: string,
  filters: TaskFilters | null,
): string {
  return JSON.stringify([accountId, hostId, filters]);
}

function isEqualDeep(
  held: HistoryHostContribution,
  next: HistoryHostContribution,
): boolean {
  return replaceEqualDeep(held, next) === held;
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Stamps an unfiltered read as it starts, for
 * {@link noteUnfilteredHistoryContribution}: two reads of a scope can finish
 * in either order, and only their start says which snapshot is newer. The
 * windows of one computer hand answers to each other, so the stamp is on the
 * clock they share, and always after every start this window has seen.
 */
export function startUnfilteredHistoryContributionRead(): number {
  latestReadStart = Math.max(latestReadStart + READ_START_STEP, Date.now());
  return latestReadStart;
}

/**
 * Records what the host contributes to the unfiltered listing. An answer
 * supersedes every read still in flight for the scope: the paint has what it
 * waited for. Dropped like any other in {@link noteHistoryContribution}.
 */
export function noteUnfilteredHistoryContribution(
  accountId: string,
  hostId: string,
  contribution: HistoryHostContribution,
  readStartedAt: number,
): void {
  noteHistoryContribution(accountId, hostId, {
    filters: null,
    contribution,
    readStartedAt,
  });
}

/**
 * Records a computer's contribution independently of the account listing, and
 * says whether it did. An answer whose read did not start after the settled
 * one's is dropped: it can predate a local delete the settled answer
 * tombstones. An equal start is another window's, and which came first is not
 * known.
 */
export function noteHistoryContribution(
  accountId: string,
  hostId: string,
  input: SettledHistoryContribution & {
    readonly filters: TaskFilters | null;
  },
): boolean {
  const { filters, contribution, readStartedAt } = input;
  latestReadStart = Math.max(latestReadStart, readStartedAt);
  const key = scopeKey(accountId, hostId, filters);
  const held = settled.get(key);
  if (held !== undefined && readStartedAt <= held.readStartedAt) return false;
  settled.set(key, {
    // An equal answer keeps its identity, so it wakes no list.
    contribution:
      held !== undefined && isEqualDeep(held.contribution, contribution)
        ? held.contribution
        : contribution,
    readStartedAt,
  });
  holds.delete(key);
  notify();
  return true;
}

/**
 * Holds the paint while a read of the unfiltered contribution is in flight,
 * and returns how to abandon it: an abandoned read (its caller aborted, or it
 * failed) releases only its own hold, so a `pending` nobody will answer never
 * outlives its readers.
 */
export function noteUnfilteredHistoryContributionPending(
  accountId: string,
  hostId: string,
): () => void {
  const key = scopeKey(accountId, hostId, null);
  const hold = Symbol("history-contribution-read");
  const scopeHolds = holds.get(key) ?? new Set<symbol>();
  scopeHolds.add(hold);
  holds.set(key, scopeHolds);
  notify();
  return () => {
    const current = holds.get(key);
    if (current === undefined || !current.delete(hold)) return;
    if (current.size === 0) holds.delete(key);
    notify();
  };
}

export function unfilteredHistoryContribution(
  accountId: string,
  hostId: string,
): HistoryHostContributionState | undefined {
  return historyContribution(accountId, hostId, null);
}

export function historyContribution(
  accountId: string,
  hostId: string,
  filters: TaskFilters | null,
): HistoryHostContributionState | undefined {
  const key = scopeKey(accountId, hostId, filters);
  return holds.has(key) ? PENDING : settled.get(key)?.contribution;
}

/** What the computer last contributed, whatever is being read since. */
export function lastHistoryContribution(
  accountId: string,
  hostId: string,
  filters: TaskFilters | null,
): HistoryHostContribution | undefined {
  return settled.get(scopeKey(accountId, hostId, filters))?.contribution;
}

/** The answer to hand to another window; `null` while there is none to give. */
export function settledHistoryContribution(
  accountId: string,
  hostId: string,
  filters: TaskFilters | null,
): SettledHistoryContribution | null {
  const key = scopeKey(accountId, hostId, filters);
  const held = settled.get(key);
  if (held === undefined || holds.has(key)) return null;
  // The fraction orders this window's reads only; it says nothing in another.
  const readStartedAt = Math.floor(held.readStartedAt);
  // Ahead of the clock, which was set back: no other window can place it.
  return readStartedAt > Date.now() ? null : { ...held, readStartedAt };
}

const PENDING: HistoryHostContributionState = { kind: "pending" };

export function subscribeUnfilteredHistoryContributions(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test-only: forget every recorded contribution and read start. */
export function __resetHistoryContributionsForTests(): void {
  settled.clear();
  holds.clear();
  latestReadStart = 0;
}

const cachedRequestScopeSchema = z.object({
  sort: listTasksSortSchema.optional(),
});

/**
 * The paint gate's application of the contribution to a cached first page
 * (`historyReplicaService` keeps only the unfiltered listing, one per sort).
 * `null` holds the paint: the host's contribution has not been learned, or
 * may still complete. A host that cannot contribute paints the pool's page
 * with its reduced coverage stated.
 */
export function applyHistoryContributionToCachedPage(
  page: ListTasksResponse,
  address: ViewReplicaAddress,
  hostId: string | null,
): HistoryListedPage | null {
  const state =
    hostId === null
      ? ABSENT
      : unfilteredHistoryContribution(address.accountId, hostId);
  if (state === undefined || state.kind === "pending") return null;
  return composeHistoryPage({
    page: {
      ...page,
      tasks: page.tasks.map((row) =>
        withHistoryRowPeer(row, address.servingTier),
      ),
    },
    contribution: state,
    contributingPeerId: hostId,
    sort: cachedRequestSort(address.requestScope),
    query: undefined,
    placement: "admit",
  });
}

function cachedRequestSort(
  requestScope: string,
): z.infer<typeof listTasksSortSchema> | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(requestScope);
  } catch {
    return undefined;
  }
  const parsed = cachedRequestScopeSchema.safeParse(raw);
  return parsed.success ? parsed.data.sort : undefined;
}
