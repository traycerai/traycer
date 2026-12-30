import {
  CancelledError,
  type Query,
  type QueryCache,
} from "@tanstack/react-query";
import {
  hasCarriedFacets,
  needsFacetRead,
  UnaskedFirstPageReadError,
  type UnaskedReader,
} from "@/lib/cloud-epic-tasks-query/unasked-first-page-read";

// Holds belong to one window. Demand follows the exact cached query through
// observer changes and vanishes with that query on account or peer removal.
const selections = new Map<string, Set<symbol>>();
const cursors = new Map<string, Set<symbol>>();
const observers = new Map<string, Set<() => void>>();
// While a visible, unheld list owes counts, an idle query starts exactly
// one full read. Only failure of that very fallback, with no replacement,
// can leave the demand idle. A full commit alone discharges it.
interface Demand {
  readonly identity: string;
  readonly fallback?: Promise<unknown>;
  failed?: boolean;
}
const owed = new WeakMap<object, Demand>();
const watched = new WeakSet<QueryCache>();

// An activity read reconciles the cursor itself. It still cannot replace
// the rows being selected, even when another list requested the read.
export function firstPageHeld(
  identity: string,
  yieldsToCursor: boolean,
): boolean {
  return selections.has(identity) || (yieldsToCursor && cursors.has(identity));
}

export function observeFirstPage(
  identity: string,
  onRelease: () => void,
): () => void {
  const listeners = observers.get(identity) ?? new Set<() => void>();
  observers.set(identity, listeners);
  listeners.add(onRelease);
  return () => {
    listeners.delete(onRelease);
    if (listeners.size === 0) observers.delete(identity);
  };
}

// Recheck after layout cleanup and registration. A selection can move to a
// different list in the same commit, or the last observer can disappear.
function wakeFirstPage(
  identity: string,
  stillOwed: (() => boolean) | null,
): void {
  queueMicrotask(() => {
    if (firstPageHeld(identity, true) || stillOwed?.() === false) return;
    for (const listener of observers.get(identity) ?? []) listener();
  });
}

export function holdFirstPage(
  identity: string,
  kind: "selection" | "cursor",
): () => void {
  const holds = kind === "selection" ? selections : cursors;
  const token = Symbol();
  const owners = holds.get(identity) ?? new Set<symbol>();
  holds.set(identity, owners);
  owners.add(token);
  return () => {
    if (!owners.delete(token) || owners.size > 0) return;
    holds.delete(identity);
    wakeFirstPage(identity, null);
  };
}

export type RefreshReason = "tick" | "filters" | "list" | "resume";

/** TanStack can replace a read without leaving fetching. Observe the
 * query returning to idle, even if the observer that started it has gone.
 * Cancellation reverts state. A stale transport reply has no cache event. */
function watchSettlements(cache: QueryCache): void {
  if (watched.has(cache)) return;
  watched.add(cache);
  cache.subscribe((event) => {
    if (event.type !== "updated") return;
    const { query, action } = event;
    const demand = owed.get(query);
    if (!demand || query.state.fetchStatus !== "idle") return;
    if (action.type === "error") {
      if (
        demand.fallback &&
        demand.fallback === query.promise &&
        !(action.error instanceof CancelledError)
      ) {
        demand.failed = true;
        return;
      }
    } else if (
      !(action.type === "setState" && action.state.fetchStatus === "idle") &&
      !(action.type === "success" && !action.manual)
    ) {
      return;
    }
    wakeFirstPage(
      demand.identity,
      () =>
        cache.get(query.queryHash) === query &&
        owed.get(query) === demand &&
        query.state.fetchStatus === "idle",
    );
  });
}

/** Called at dispatch, when the exact promise is available. An opening
 * over an existing read never changes who dispatched that read. */
export function trackFirstPageRead(
  cache: QueryCache,
  query: Query,
  reader: UnaskedReader | null,
): void {
  watchSettlements(cache);
  const demand = owed.get(query);
  if (!demand) return;
  const fallback = reader === "list" ? query.promise : undefined;
  owed.set(
    query,
    fallback
      ? { identity: demand.identity, fallback }
      : { identity: demand.identity },
  );
}

function requestCounts(
  identity: string,
  query: object,
  idle: boolean,
  due: boolean,
): void {
  if (!idle && owed.has(query)) return;
  if (due || hasCarriedFacets(query) || needsFacetRead(query, idle))
    owed.set(query, { identity });
}

/** A picker can inherit young rows with old counts. Joining a full read,
 * superseding a tick, and waiting for paging all leave the demand intact. */
export function requestedFirstPage(
  identity: string,
  query: Pick<Query, "state" | "promise">,
  reason: RefreshReason,
  minAgeMs: number,
): "tick" | "list" | null {
  const state = query.state;
  const idle = state.fetchStatus === "idle";
  const due =
    Date.now() - Math.max(state.dataUpdatedAt, state.errorUpdatedAt) >=
    minAgeMs;
  if (reason === "filters") requestCounts(identity, query, idle, due);
  const demand = owed.get(query);
  if (demand && firstPageHeld(identity, true)) return null;
  if (!idle && !(demand && needsFacetRead(query, false))) return null;
  if (demand) {
    if (
      demand.failed &&
      demand.fallback === query.promise &&
      (reason === "resume" || !due)
    )
      return null;
    return "list";
  }
  if (reason === "resume" || !due) return null;
  return reason === "tick" ? "tick" : "list";
}

/** Last check in the synchronous cache write, before any bookkeeping.
 * Returning the old value here would still advance TanStack's freshness. */
export function checkFirstPageCommit(
  identity: string,
  query: Query,
  blocked: boolean,
): void {
  if (!blocked && !selections.has(identity)) return;
  // If paging began AND finished inside a timer read, keep the cursor
  // rows until the next tick. Only an explicit demand needs a wake after
  // the release has already passed.
  if (firstPageHeld(identity, true) || owed.has(query))
    owed.set(query, { identity });
  throw new UnaskedFirstPageReadError(
    new Error(
      "Task selection or paging prevented the first page from changing.",
    ),
    query.state.isInvalidated,
  );
}

export function deferHeldFirstPage(identity: string, query: object): boolean {
  if (!firstPageHeld(identity, true)) return false;
  owed.set(query, { identity });
  return true;
}

export function completeFirstPageRefresh(query: object): void {
  owed.delete(query);
}
