import type { Query } from "@tanstack/react-query";
import {
  needsFacetRead,
  UnaskedFirstPageReadError,
} from "@/lib/cloud-epic-tasks-query/unasked-first-page-read";

// Holds belong to one window. Demand follows the exact cached query through
// observer changes and vanishes with that query on account or peer removal.
const selections = new Map<string, Set<symbol>>();
const cursors = new Map<string, Set<symbol>>();
const observers = new Map<string, Set<() => void>>();
const owed = new WeakSet<object>();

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
function wakeFirstPage(identity: string): void {
  queueMicrotask(() => {
    if (firstPageHeld(identity, true)) return;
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
    wakeFirstPage(identity);
  };
}

export type RefreshReason = "tick" | "filters" | "list" | "resume";

/** A picker can inherit young rows with old counts. Joining a full read,
 * superseding a tick, and waiting for paging all leave the demand intact. */
export function requestedFirstPage(
  identity: string,
  query: Pick<Query, "state">,
  reason: RefreshReason,
  minAgeMs: number,
): "tick" | "list" | null {
  const state = query.state;
  const idle = state.fetchStatus === "idle";
  const due =
    Date.now() - Math.max(state.dataUpdatedAt, state.errorUpdatedAt) >=
    minAgeMs;
  if (reason === "filters" && (due || needsFacetRead(query, idle)))
    owed.add(query);
  const full = owed.has(query);
  if (full && firstPageHeld(identity, true)) return null;
  if (!idle && !(full && needsFacetRead(query, false))) return null;
  if (full) return "list";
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
  if (firstPageHeld(identity, true)) owed.add(query);
  else if (owed.has(query)) wakeFirstPage(identity);
  throw new UnaskedFirstPageReadError(
    new Error(
      "Task selection or paging prevented the first page from changing.",
    ),
    query.state.isInvalidated,
  );
}

export function deferHeldFirstPage(identity: string, query: object): boolean {
  if (!firstPageHeld(identity, true)) return false;
  owed.add(query);
  return true;
}

export function completeFirstPageRefresh(query: object): void {
  owed.delete(query);
}
