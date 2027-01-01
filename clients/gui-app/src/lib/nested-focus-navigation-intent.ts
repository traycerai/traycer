import {
  areNestedFocusTargetsEqual,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import type { EpicFocusSearch } from "@/routes/epic-route-search";

interface PendingNestedFocusNavigation {
  readonly target: NestedFocusTarget;
  readonly expiresAt: number;
}

const PENDING_NAVIGATION_TTL_MS = 2_000;
const pendingByTab = new Map<string, PendingNestedFocusNavigation>();

function pendingKey(epicId: string, tabId: string): string {
  return `${epicId}\u001f${tabId}`;
}

/**
 * Records the locally prepared target before its async router navigation can
 * commit. Route synchronization must not reapply the old URL target during
 * this short optimistic window or it will bounce focus back to the old pane.
 */
export function beginNestedFocusNavigation(
  epicId: string,
  tabId: string,
  target: NestedFocusTarget,
): void {
  pendingByTab.set(pendingKey(epicId, tabId), {
    target,
    expiresAt: Date.now() + PENDING_NAVIGATION_TTL_MS,
  });
}

/**
 * Returns true only while the route still exposes the stale pre-navigation
 * target. Seeing the pending target means the router caught up and clears the
 * optimistic guard; expiration keeps a failed navigation from becoming sticky.
 */
export function shouldDeferNestedRouteApplication(
  epicId: string,
  tabId: string,
  routeTarget: NestedFocusTarget | null,
): boolean {
  return (
    getNestedRouteApplicationDeferralMs(epicId, tabId, routeTarget) !== null
  );
}

/**
 * Returns the remaining optimistic window so route synchronization can wake
 * itself when a router navigation never commits its target.
 */
export function getNestedRouteApplicationDeferralMs(
  epicId: string,
  tabId: string,
  routeTarget: NestedFocusTarget | null,
): number | null {
  const key = pendingKey(epicId, tabId);
  const pending = pendingByTab.get(key);
  if (pending === undefined) return null;
  const remainingMs = pending.expiresAt - Date.now();
  if (remainingMs <= 0) {
    pendingByTab.delete(key);
    return null;
  }
  if (areNestedFocusTargetsEqual(pending.target, routeTarget)) {
    pendingByTab.delete(key);
    return null;
  }
  return remainingMs;
}

/**
 * When a tab last saw an EXPLICIT nested-focus intent, as a position in one
 * session-wide monotonic sequence.
 *
 * Artifact focus may wait for projection long after the two-second pendingByTab
 * guard expires or is consumed. A user choice in this tab should retire that
 * request. Hydration, layout restoration, route auto-open and gestures in
 * another tab should not.
 *
 * ## Why a shared sequence rather than a per-tab count
 *
 * Only a stamp strictly newer than the initial baseline supersedes a request.
 * StrictMode can drop a tab while retaining the baseline, releasing before
 * reacquiring even with reference counting. Missing stamps read zero. A shared
 * increasing counter keeps the next choice newer even after a drop or eviction.
 *
 * Inactive surfaces can navigate with no mounted reader to drop their entries.
 * MAX_TRACKED_TABS bounds the map independently of cleanup.
 */
let explicitIntentSeq = 0;
const tabSignalsByTab = new Map<string, TabFocusSignals>();
const explicitIntentListeners = new Set<() => void>();

type ChosenTile = Pick<NestedFocusTarget, "tileInstanceId">;

/**
 * The two things a tab can learn about a pending artifact-focus request,
 * stamped from the one shared sequence so they can be ORDERED against each
 * other: whichever is higher is what happened last.
 *
 * Separate numbers give useSyncExternalStore stable snapshots. Record returns
 * per request with positive stamps. Absence also follows StrictMode cleanup and
 * must never revive a spent auto-open key.
 */
interface TabFocusSignals {
  /** The person chose a tile in this tab. Retires a waiting request. */
  readonly choseTileSeq: number;
  /**
   * The tile that choice led to: `undefined` for a pane with none. `null`
   * until it is known, and for a choice that led nowhere.
   */
  readonly chosenTile: ChosenTile | null;
  /**
   * The person navigated back to a waiting request's own entry, by request
   * ({@link nestedFocusRequestIdentity}), most recent last. Reverses that
   * request's retirement, so the artifact they asked for is not permanently
   * cancelled by their own Back.
   *
   * Kept per request because the stamp is taken before the router commits the
   * destination: the route the person is leaving reads it too, and a return
   * to another request must neither restore its request nor clear its
   * retirement.
   */
  readonly returnedToRequestSeqs: ReadonlyMap<string, number>;
}

/**
 * How many requests' returns a tab keeps, most recently returned to last. An
 * evicted return reads as `0`, safe for the reason {@link MAX_TRACKED_TABS}
 * gives: it costs a restoration only for a request that has sat through this
 * many returns to other requests in its tab.
 */
const MAX_RETURNED_REQUESTS_PER_TAB = 16;

/**
 * Names the request a route carries: the bare id, which wins when both are
 * present, or the agent's public id, with the click's `focusedAt`. `null` for a
 * route that carries no request.
 */
export function nestedFocusRequestIdentity(
  request: Pick<
    EpicFocusSearch,
    "focusArtifactId" | "focusAgentPublicId" | "focusedAt"
  >,
): string | null {
  const focusedAt = String(request.focusedAt ?? "");
  if (request.focusArtifactId !== undefined) {
    return `artifact:${request.focusArtifactId}|${focusedAt}`;
  }
  if (request.focusAgentPublicId !== undefined) {
    return `agent:${request.focusAgentPublicId}|${focusedAt}`;
  }
  return null;
}

/**
 * Keep the most recently stamped tabs, oldest first.
 *
 * Eviction can lose a retirement after this many other tabs have been stamped.
 * An evicted stamp reads as zero and cannot beat the baseline. The next
 * choice still gets a fresh sequence number.
 */
const MAX_TRACKED_TABS = 128;

/**
 * Watch for any explicit intent. Returns the unsubscribe.
 *
 * A few mounted readers can cheaply check their own snapshots on every
 * notification. Reselecting the focused tile changes no canvas state, so this
 * notification may be the only way to notice the gesture.
 */
export function subscribeExplicitNestedFocusIntents(
  onChange: () => void,
): () => void {
  explicitIntentListeners.add(onChange);
  return () => explicitIntentListeners.delete(onChange);
}

/**
 * Record an explicit nested-focus intent for this tab.
 *
 * Stamp user navigation before preparing the target. Closing the last tile,
 * reselecting the focused tile and navigating without a controller all count
 * even when navigation returns early.
 *
 * Navigation callers declare user provenance explicitly. The history observer
 * also records committed traversals that choose a tile.
 */
export function markExplicitNestedFocusIntent(
  epicId: string,
  tabId: string,
): void {
  stampTabSignal(epicId, tabId, (seq, previous) => ({
    choseTileSeq: seq,
    chosenTile: null,
    returnedToRequestSeqs:
      previous?.returnedToRequestSeqs ?? new Map<string, number>(),
  }));
}

/**
 * Name the tile this tab's last explicit intent led to. It takes no stamp of
 * its own: it is the same gesture, which is stamped before it is carried out.
 */
export function nameExplicitlyChosenTile(
  epicId: string,
  tabId: string,
  chosenTile: ChosenTile,
): void {
  const key = pendingKey(epicId, tabId);
  const signals = tabSignalsByTab.get(key);
  if (signals === undefined) return;
  tabSignalsByTab.set(key, { ...signals, chosenTile });
  notifyExplicitIntentListeners();
}

/**
 * Record that a traversal landed back on a waiting request's OWN entry - the
 * request (`request`, {@link nestedFocusRequestIdentity}) with no tile named.
 *
 * Only `observeNestedFocusTraversals` calls this, because only a committed
 * history destination proves it: the person moved, and where they moved to is
 * the request itself. See {@link TabFocusSignals} for why this is its own
 * stamp rather than the clearing of the other.
 */
export function markReturnedToNestedFocusRequest(
  epicId: string,
  tabId: string,
  request: string,
): void {
  stampTabSignal(epicId, tabId, (seq, previous) => {
    const returns = new Map(previous?.returnedToRequestSeqs);
    returns.delete(request);
    returns.set(request, seq);
    for (const oldest of returns.keys()) {
      if (returns.size <= MAX_RETURNED_REQUESTS_PER_TAB) break;
      returns.delete(oldest);
    }
    return {
      choseTileSeq: previous?.choseTileSeq ?? 0,
      chosenTile: previous?.chosenTile ?? null,
      returnedToRequestSeqs: returns,
    };
  });
}

function stampTabSignal(
  epicId: string,
  tabId: string,
  next: (seq: number, previous: TabFocusSignals | undefined) => TabFocusSignals,
): void {
  explicitIntentSeq += 1;
  const key = pendingKey(epicId, tabId);
  const previous = tabSignalsByTab.get(key);
  // Re-inserted, not updated in place, so the map's iteration order is recency
  // and the eviction below drops the tab stamped longest ago.
  tabSignalsByTab.delete(key);
  tabSignalsByTab.set(key, next(explicitIntentSeq, previous));
  while (tabSignalsByTab.size > MAX_TRACKED_TABS) {
    const oldest = tabSignalsByTab.keys().next();
    if (oldest.done === true) break;
    tabSignalsByTab.delete(oldest.value);
  }
  notifyExplicitIntentListeners();
}

/** Snapshotted, so a listener unsubscribing while being notified cannot
 * mutate the set mid-iteration. */
function notifyExplicitIntentListeners(): void {
  for (const listener of [...explicitIntentListeners]) listener();
}

/**
 * Where this tab's most recent explicit intent sits in the sequence, to sample
 * as a baseline and compare a later sample against with `>`.
 *
 * `0` - no intent recorded for this tab, either because none happened or
 * because {@link forgetExplicitNestedFocusIntents} dropped it - is below every
 * stamp the sequence can issue, so it never reads as newer than a baseline.
 */
export function lastExplicitNestedFocusIntentSeq(
  epicId: string,
  tabId: string,
): number {
  return tabSignalsByTab.get(pendingKey(epicId, tabId))?.choseTileSeq ?? 0;
}

/** The tile this tab's most recent explicit intent led to, once it is known. */
export function lastExplicitlyChosenTile(
  epicId: string,
  tabId: string,
): ChosenTile | null {
  return tabSignalsByTab.get(pendingKey(epicId, tabId))?.chosenTile ?? null;
}

/**
 * Where this tab's most recent return to `request`
 * ({@link nestedFocusRequestIdentity}) sits in the same sequence. Compared
 * against {@link lastExplicitNestedFocusIntentSeq} to order the two against
 * each other, and against a baseline with `>` for the same reason that one is.
 */
export function lastReturnedToNestedFocusRequestSeq(
  epicId: string,
  tabId: string,
  request: string,
): number {
  return (
    tabSignalsByTab
      .get(pendingKey(epicId, tabId))
      ?.returnedToRequestSeqs.get(request) ?? 0
  );
}

/**
 * Drop a tab's stamp when its sampling surface goes, so a stamp is released
 * promptly rather than waiting for {@link MAX_TRACKED_TABS} to evict it.
 *
 * Notify on removal. A missing stamp reads as zero, never above a baseline.
 */
export function forgetExplicitNestedFocusIntents(
  epicId: string,
  tabId: string,
): void {
  if (!tabSignalsByTab.delete(pendingKey(epicId, tabId))) return;
  notifyExplicitIntentListeners();
}

export function resetNestedFocusNavigationIntentsForTests(): void {
  pendingByTab.clear();
  tabSignalsByTab.clear();
  explicitIntentSeq = 0;
}
