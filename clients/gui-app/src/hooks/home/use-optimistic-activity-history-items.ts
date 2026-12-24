import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  buildHistoryItemsFromTasks,
  formatUpdatedLabel,
  sortHistoryItems,
  toHistoryRecencyBucket,
  withHistoryContextLocalHome,
} from "@/components/home/data/home-page.data";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  useEpicGetTaskContexts,
  type EpicTaskContextRefetchBatch,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useOwnTurnEpicIds } from "@/stores/use-own-turn-epic-ids";

const MAX_ACTIVE_ROWS = 64;
const MAX_KNOWN_DURABLE_KEYS = MAX_ACTIVE_ROWS * 4;
const MAX_ACTIVE_EDGE_LATCHES = MAX_ACTIVE_ROWS * 4;
const MAX_SETTLED_REFRESH_SCOPES = 64;
const STAMP_TTL_MS = 10 * 60_000;
const REFRESH_DEBOUNCE_MS = 750;
const REFRESH_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/**
 * How long a delivered list read serves further activity on listed tasks. Its
 * stamp already shows such a row at its new place and time, so another read
 * changes nothing on screen, while working agents save their chats every few
 * seconds in every open window.
 */
const LISTED_ACTIVITY_REFRESH_MS = 30_000;
/**
 * List reads one removal buys: the debounced read and the first two retries.
 * A removal names no owner and no time, so no read can prove it reached the
 * cloud; the count bounds it instead.
 */
const REMOVAL_REFRESH_READS = 3;
const EMPTY_ITEMS: readonly HistoryItem[] = [];
const EMPTY_EPIC_IDS: readonly string[] = [];
const EMPTY_HOME_PINS: ReadonlyMap<string, boolean | undefined> = new Map();
const listeners = new Set<() => void>();
const activeSeen = new Set<string>();
interface ActivityStamp {
  readonly at: number;
  readonly expiresAt: number;
  /** Durable key observed before this edge, in the server's clock domain. */
  readonly baselineAt: number | null;
  /** The first durable key arrived while this stamp was already pending. */
  readonly baselineFromPendingRead: boolean;
  /** Own-record timestamp from the host stream, when one is available. */
  readonly acceptedAt: number | null;
  /** A later turn still needs activity beyond this earlier accepted record. */
  readonly turnAfterAcceptedAt: number | null;
  /** Context acknowledged this key; retain its row until the list sees it. */
  readonly awaitingListAt: number | null;
}
const stamps = new Map<string, ActivityStamp>();
const knownDurableAt = new Map<string, number>();
/**
 * The tasks on the list page read last, by {@link keyFor}. One without a title
 * is left out: its host names it after the first message, and only a read
 * brings that name here.
 */
let listedKeys: ReadonlySet<string> = new Set();
interface ActivitySnapshot {
  readonly revision: number;
  readonly stamps: ReadonlyMap<string, ActivityStamp>;
  readonly localHomes: ActivityLocalHomes | null;
}
interface ActivityLocalHomes {
  readonly userId: string;
  readonly computerId: string;
  readonly pins: ReadonlyMap<string, boolean | undefined>;
}
const EMPTY_SNAPSHOT: ActivitySnapshot = {
  revision: 0,
  stamps: new Map(),
  localHomes: null,
};
let currentSnapshot: ActivitySnapshot = EMPTY_SNAPSHOT;
let stopWatchingLocalHomeAuthority: (() => void) | null = null;
/**
 * `unlisted` is a change only a list read can show: a task the page does not
 * hold, or a fact of its row other than its time. `removal` is one too.
 */
type ActivityChange = "listed" | "unlisted" | "removal";
interface ViewerGenerations {
  readonly latest: number;
  /** The generation of the latest `unlisted` change or removal. */
  readonly unlisted: number;
  /** The generation of the latest ownerless removal. */
  readonly removal: number;
}
const NO_GENERATIONS: ViewerGenerations = {
  latest: 0,
  unlisted: 0,
  removal: 0,
};
const generations = new Map<string, ViewerGenerations>();
const scheduledGenerations = new Map<string, number>();
const settledGenerations = new Map<string, number>();
interface ScopeSubscriber {
  listRefetch: () => Promise<unknown>;
  contextBatches: readonly EpicTaskContextRefetchBatch[];
}
const scopeSubscribers = new Map<string, Map<symbol, ScopeSubscriber>>();
interface RefreshState {
  readonly scope: string;
  readonly userId: string;
  timer: number | null;
  /** When the timer fires. */
  dueAt: number;
  /**
   * Began soon after a delivered read, for changes already on screen, so its
   * reads keep {@link LISTED_ACTIVITY_REFRESH_MS} apart.
   */
  paced: boolean;
  inFlight: boolean;
  attempts: number;
  deadline: number;
  /** Reads still owed to an ownerless removal. */
  removalReadsOwed: number;
  /**
   * This scope's page is known to hold every settled key: its own rows
   * settled the last pending stamp, or its last read began with none pending.
   * A filtered scope settles nothing itself, so a stamp another scope settled
   * leaves its earlier read unproven and it reads once more.
   */
  readAfterSettle: boolean;
  /**
   * Another scope settled a stamp since this scope's last read began, so this
   * scope's own rows settling the rest proves nothing about that one.
   */
  settledElsewhere: boolean;
  newEdgeInFlight: boolean;
}
const refreshes = new Map<string, RefreshState>();
/** When each scope's last delivered list read began. */
const deliveredReadAt = new Map<string, number>();

function keyFor(userId: string, epicId: string): string {
  return JSON.stringify([userId, epicId]);
}

function rememberDurableKey(key: string, at: number): void {
  const previous = knownDurableAt.get(key);
  if (previous !== undefined && previous >= at) return;
  setNewest(knownDurableAt, key, at, MAX_KNOWN_DURABLE_KEYS);
}

function latestDurableBaseline(
  key: string,
  previous: ActivityStamp | undefined,
): number | null {
  const latest = Math.max(
    previous?.baselineAt ?? -Infinity,
    previous?.awaitingListAt ?? -Infinity,
    knownDurableAt.get(key) ?? -Infinity,
  );
  return latest === -Infinity ? null : latest;
}

function contextAlreadyAcknowledged(
  previous: ActivityStamp | undefined,
  at: number,
): boolean {
  const acknowledgedAt = previous?.awaitingListAt;
  return (
    acknowledgedAt !== null &&
    acknowledgedAt !== undefined &&
    at <= acknowledgedAt
  );
}

function pendingBaselineForNewRecord(
  previous: ActivityStamp | undefined,
): boolean {
  if (
    previous?.awaitingListAt !== null &&
    previous?.awaitingListAt !== undefined
  )
    return false;
  return previous?.baselineFromPendingRead ?? false;
}

/** Sets the key as the newest one and drops the oldest past the limit. */
function setNewest<Value>(
  map: Map<string, Value>,
  key: string,
  value: Value,
  limit: number,
): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

function changed(userId: string, change: ActivityChange): void {
  const previous = generations.get(userId) ?? NO_GENERATIONS;
  const latest = previous.latest + 1;
  generations.set(userId, {
    latest,
    unlisted: change === "listed" ? previous.unlisted : latest,
    removal: change === "removal" ? latest : previous.removal,
  });
  publish();
}

function publish(): void {
  currentSnapshot = {
    ...currentSnapshot,
    revision: currentSnapshot.revision + 1,
    stamps: new Map(stamps),
  };
  for (const listener of listeners) listener();
}

function liveLocalHomeAuthority(userId: string, computerId: string): boolean {
  const peer = useSelectionAuthorityStore.getState().servingPeer;
  return (
    peer?.kind === "computer" &&
    peer.hostId === computerId &&
    useAuthStore.getState().contextMetadata?.userId === userId
  );
}

type LocalHomeObservation = { readonly pinned: boolean | undefined } | null;

function applyLocalHomeObservations(
  prior: ReadonlyMap<string, boolean | undefined>,
  observations: ReadonlyMap<string, LocalHomeObservation>,
): ReadonlyMap<string, boolean | undefined> {
  let updated: Map<string, boolean | undefined> | null = null;
  for (const [id, observation] of observations) {
    if (observation === null) {
      if (prior.has(id)) (updated ??= new Map(prior)).delete(id);
    } else if (!prior.has(id) || prior.get(id) !== observation.pinned) {
      (updated ??= new Map(prior)).set(id, observation.pinned);
    }
  }
  return updated ?? prior;
}

function localPinsFor(
  homes: ActivityLocalHomes | null,
  userId: string | null,
  computerId: string | null,
): ReadonlyMap<string, boolean | undefined> {
  return homes !== null &&
    homes.userId === userId &&
    homes.computerId === computerId
    ? homes.pins
    : EMPTY_HOME_PINS;
}

function publishLocalHomes(localHomes: ActivityLocalHomes | null): void {
  currentSnapshot = { ...currentSnapshot, localHomes };
  if (localHomes === null) {
    stopWatchingLocalHomeAuthority?.();
    stopWatchingLocalHomeAuthority = null;
  }
  for (const listener of listeners) listener();
}

function rememberLocalHomes(
  userId: string,
  computerId: string,
  observations: ReadonlyMap<string, LocalHomeObservation>,
): void {
  if (!liveLocalHomeAuthority(userId, computerId)) return;
  const prior = localPinsFor(currentSnapshot.localHomes, userId, computerId);
  const pins = applyLocalHomeObservations(prior, observations);
  if (prior === pins) return;
  if (stopWatchingLocalHomeAuthority === null) {
    const clearAfterRepoint = (): void => {
      const homes = currentSnapshot.localHomes;
      if (
        homes !== null &&
        !liveLocalHomeAuthority(homes.userId, homes.computerId)
      )
        publishLocalHomes(null);
    };
    const stopSelection =
      useSelectionAuthorityStore.subscribe(clearAfterRepoint);
    const stopAuth = useAuthStore.subscribe(clearAfterRepoint);
    stopWatchingLocalHomeAuthority = () => {
      stopSelection();
      stopAuth();
    };
  }
  publishLocalHomes(pins.size === 0 ? null : { userId, computerId, pins });
}

function withRememberedLocalHomes(
  items: readonly HistoryItem[],
  pins: ReadonlyMap<string, boolean | undefined>,
): readonly HistoryItem[] {
  return pins.size === 0
    ? items
    : items.map((item) =>
        pins.has(item.epicId)
          ? withHistoryContextLocalHome(item, pins.get(item.epicId))
          : item,
      );
}

/** Home facts come from the current computer, even on a pool-listed row. */
export function useRecentLocalHomes(
  items: readonly HistoryItem[],
  userId: string | null,
  computerId: string | null,
): readonly HistoryItem[] {
  const homes = useSyncExternalStore(
    subscribe,
    () => currentSnapshot.localHomes,
    () => null,
  );
  const pins = localPinsFor(homes, userId, computerId);
  return useMemo(() => withRememberedLocalHomes(items, pins), [items, pins]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): ActivitySnapshot {
  return currentSnapshot;
}

function removeExpiredStamps(at: number): boolean {
  let removed = false;
  for (const [key, stamp] of stamps) {
    if (stamp.expiresAt > at) continue;
    stamps.delete(key);
    removed = true;
  }
  return removed;
}

function capStamps(): void {
  if (stamps.size <= MAX_ACTIVE_ROWS) return;
  // Preserve an accepted record (including a context-acknowledged row) ahead
  // of an active-only edge when the shared overlay reaches its fixed cap.
  const activeOnly = [...stamps].find(
    ([, stamp]) => stamp.acceptedAt === null && stamp.awaitingListAt === null,
  )?.[0];
  const oldest = activeOnly ?? stamps.keys().next().value;
  if (oldest !== undefined) stamps.delete(oldest);
}

function stampActiveHistoryEdge(key: string, at: number): void {
  // A record delta can precede the turn projection. Its exact accepted time
  // settles that record, but the later turn still needs a further durable key.
  const previous = stamps.get(key);
  const acceptedAt = previous?.acceptedAt ?? null;
  const priorTurnBarrier = previous?.turnAfterAcceptedAt ?? null;
  stamps.set(key, {
    at: Math.max(previous?.at ?? 0, at),
    expiresAt: Math.max(previous?.expiresAt ?? 0, at + STAMP_TTL_MS),
    baselineAt: latestDurableBaseline(key, previous),
    // A fresh turn makes any already-observed key its pre-edge baseline.
    baselineFromPendingRead: false,
    acceptedAt,
    turnAfterAcceptedAt:
      acceptedAt === null
        ? priorTurnBarrier
        : Math.max(priorTurnBarrier ?? acceptedAt, acceptedAt),
    awaitingListAt: null,
  });
  capStamps();
}

/**
 * Records only a new active edge; a durable catch-up does not re-arm it.
 *
 * Idempotent for an unchanged active set, at capacity too: a latch whose id
 * is still active keeps its slot, because evicting it would admit it again as
 * a new edge on the next observation, and every observation would publish. An
 * id past the cap waits, in sorted order, until an active latch frees.
 */
export function observeActiveHistoryEdges(
  userId: string,
  workingEpicIds: ReadonlySet<string>,
  at: number,
): boolean {
  const evictable: string[] = [];
  for (const key of [...activeSeen]) {
    const pair = JSON.parse(key) as [string, string];
    if (pair[0] !== userId) evictable.push(key);
    else if (!workingEpicIds.has(pair[1])) activeSeen.delete(key);
  }
  const expired = removeExpiredStamps(at);
  const admissions = [...workingEpicIds]
    .map((epicId) => keyFor(userId, epicId))
    .filter((key) => !activeSeen.has(key))
    .sort();
  let added = false;
  let unlisted = false;
  for (const key of admissions) {
    if (activeSeen.size >= MAX_ACTIVE_EDGE_LATCHES) {
      // Only another viewer's latch may give up its slot; this viewer's
      // remaining latches are all still active.
      const evicted = evictable.shift();
      if (evicted === undefined) break;
      activeSeen.delete(evicted);
    }
    activeSeen.add(key);
    unlisted ||= !listedKeys.has(key);
    stampActiveHistoryEdge(key, at);
    added = true;
  }
  if (added) changed(userId, unlisted ? "unlisted" : "listed");
  else if (expired) publish();
  return added;
}

/** An own record delta can arrive while the task is idle or already active. */
export function observeOwnHistoryRecordChange(
  userId: string,
  epicId: string,
  at: number,
): void {
  const key = keyFor(userId, epicId);
  const previous = stamps.get(key);
  if (contextAlreadyAcknowledged(previous, at)) return;
  const priorTurnBarrier = previous?.turnAfterAcceptedAt ?? null;
  stamps.delete(key);
  stamps.set(key, {
    at: Math.max(previous?.at ?? 0, at),
    expiresAt: Date.now() + STAMP_TTL_MS,
    baselineAt: latestDurableBaseline(key, previous),
    baselineFromPendingRead: pendingBaselineForNewRecord(previous),
    acceptedAt: Math.max(previous?.acceptedAt ?? 0, at),
    turnAfterAcceptedAt:
      priorTurnBarrier !== null && at <= priorTurnBarrier
        ? priorTurnBarrier
        : null,
    awaitingListAt: null,
  });
  capStamps();
  changed(userId, listedKeys.has(key) ? "listed" : "unlisted");
}

/** An own chat gave its task's row a fact that only a list read can show. */
export function requestHistoryListRead(userId: string): void {
  changed(userId, "unlisted");
}

/**
 * Removes have no owner on the old stream wire, so only reconcile the page,
 * through {@link REMOVAL_REFRESH_READS} reads.
 */
export function requestHistoryActivityRefresh(userId: string): void {
  changed(userId, "removal");
}

/** Settles in the durable clock domain; the browser clock only places the row. */
function durableKeyCatchesUp(stamp: ActivityStamp, durableAt: number): boolean {
  // A matching accepted record can confirm a key learned during this edge.
  // An unchanged key already known before the edge cannot confirm it.
  const exactAcceptedRecord =
    stamp.acceptedAt !== null &&
    stamp.turnAfterAcceptedAt === null &&
    durableAt === stamp.acceptedAt &&
    (stamp.baselineAt === null || stamp.baselineFromPendingRead);
  if (stamp.baselineAt === null) return exactAcceptedRecord;
  if (stamp.acceptedAt === null) return durableAt > stamp.baselineAt;
  return (
    exactAcceptedRecord ||
    (durableAt >= stamp.acceptedAt &&
      durableAt > stamp.baselineAt &&
      (stamp.turnAfterAcceptedAt === null ||
        durableAt > stamp.turnAfterAcceptedAt))
  );
}

function reconcileDurableHistoryActivity(
  userId: string,
  items: readonly HistoryItem[],
  source: "list" | "context",
): boolean {
  let removed = false;
  let acknowledged = false;
  for (const item of items) {
    // Older negotiated peers omit the activity key. An edit timestamp cannot
    // prove that the viewer's own chat or turn activity was persisted.
    if (item.recentAtMs === undefined) continue;
    const key = keyFor(userId, item.epicId);
    const durableAt = item.recentAtMs;
    const stamp = stamps.get(key);
    if (stamp !== undefined) {
      if (source === "list") {
        if (
          stamp.awaitingListAt !== null
            ? durableAt >= stamp.awaitingListAt
            : durableKeyCatchesUp(stamp, durableAt)
        ) {
          stamps.delete(key);
          removed = true;
        }
      } else if (
        stamp.awaitingListAt !== null &&
        durableAt > stamp.awaitingListAt
      ) {
        stamps.set(key, { ...stamp, awaitingListAt: durableAt });
        acknowledged = true;
      } else if (
        stamp.awaitingListAt === null &&
        durableKeyCatchesUp(stamp, durableAt)
      ) {
        stamps.set(key, { ...stamp, awaitingListAt: durableAt });
        acknowledged = true;
      }
      if (
        stamps.get(key) === stamp &&
        stamp.awaitingListAt === null &&
        stamp.baselineAt === null
      ) {
        // The first off-page key may predate the edge even when its server
        // clock is ahead of the browser. Only a later change can settle it.
        stamps.set(key, {
          ...stamp,
          baselineAt: durableAt,
          baselineFromPendingRead: true,
        });
      }
    }
    rememberDurableKey(key, durableAt);
  }
  if (removed) publish();
  else if (acknowledged) changed(userId, "unlisted");
  return removed;
}

/**
 * A list key proves both timestamp and page membership. Answers whether a
 * stamp settled.
 */
export function settleHistoryActivity(
  userId: string,
  items: readonly HistoryItem[],
): boolean {
  listedKeys = new Set(
    items
      .filter((item) => item.title.trim() !== "")
      .map((item) => keyFor(userId, item.epicId)),
  );
  return reconcileDurableHistoryActivity(userId, items, "list");
}

/** A context key settles the timestamp but cannot prove page membership. */
function settleBackfilledHistoryActivity(
  userId: string,
  items: readonly HistoryItem[],
): void {
  reconcileDurableHistoryActivity(userId, items, "context");
}

interface ProjectedHistoryRow {
  readonly item: HistoryItem;
  readonly stampAt: number | null;
}

function compareLegacyProjectedRows(
  left: ProjectedHistoryRow,
  right: ProjectedHistoryRow,
): number {
  const pinned = Number(right.item.isPinned) - Number(left.item.isPinned);
  if (pinned !== 0) return pinned;
  if (left.item.isPinned) {
    return (
      Number(left.item.isLocalHome === true) -
      Number(right.item.isLocalHome === true)
    );
  }
  const stamped =
    Number(right.stampAt !== null) - Number(left.stampAt !== null);
  if (stamped !== 0) return stamped;
  // Older peers do not expose the server's activity key. Lift only rows with
  // a local edge, then retain the server's order for every unstamped row.
  return (right.stampAt ?? 0) - (left.stampAt ?? 0);
}

/** Loaded-row projection shared by the panel, drawer, and tray. */
export function projectOptimisticHistoryItems(
  userId: string,
  pageItems: readonly HistoryItem[],
  backfilled: readonly HistoryItem[],
  nowMs: number,
): readonly HistoryItem[] {
  const byEpic = new Map(pageItems.map((item) => [item.epicId, item]));
  for (const item of backfilled) {
    const pageItem = byEpic.get(item.epicId);
    if (pageItem === undefined) {
      byEpic.set(item.epicId, item);
      continue;
    }
    const withHome =
      item.isLocalHome === true
        ? withHistoryContextLocalHome(pageItem, item.isPinned)
        : pageItem;
    if (
      item.recentAtMs !== undefined &&
      item.recentAtMs > (pageItem.recentAtMs ?? -Infinity)
    ) {
      // A stale page can contain the row before its activity key catches up.
      byEpic.set(item.epicId, {
        ...withHome,
        recentAtMs: item.recentAtMs,
        recentLabel: item.recentLabel,
        recentBucket: item.recentBucket,
      });
    } else if (withHome !== pageItem) {
      byEpic.set(item.epicId, withHome);
    }
  }
  const sourceItems = [...byEpic.values()];
  const missingDurableKey = sourceItems.some(
    (item) => item.recentAtMs === undefined,
  );
  const projected: ProjectedHistoryRow[] = sourceItems.map((item) => {
    const stamp = stamps.get(keyFor(userId, item.epicId));
    if (
      stamp === undefined ||
      stamp.expiresAt <= nowMs ||
      stamp.awaitingListAt !== null
    ) {
      return { item, stampAt: null };
    }
    const recentAtMs = Math.max(item.recentAtMs ?? item.updatedAtMs, stamp.at);
    return {
      item: {
        ...item,
        recentAtMs,
        recentLabel: formatUpdatedLabel(recentAtMs),
        recentBucket: toHistoryRecencyBucket(recentAtMs, nowMs),
      },
      stampAt: stamp.at,
    };
  });
  if (missingDurableKey) {
    return projected
      .toSorted(compareLegacyProjectedRows)
      .map((row) => row.item);
  }
  return sortHistoryItems(
    projected.map((row) => row.item),
    "recent",
  );
}

function hasUnsettledStamps(userId: string, now: number): boolean {
  for (const [key, stamp] of stamps) {
    if (
      stamp.expiresAt > now &&
      (JSON.parse(key) as [string, string])[0] === userId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * One list read per scope plus each distinct, mounted context obligation.
 * Answers whether the list read delivered a page: a refused dispatch resolves
 * with nothing and a failed one with its error.
 */
async function refetchActivityScope(scope: string): Promise<boolean> {
  const subscribers = scopeSubscribers.get(scope);
  if (subscribers === undefined || subscribers.size === 0) return false;
  const eligible = [...subscribers.values()];
  const listRefetch = eligible[0].listRefetch;
  // Query caches are keyed by the exact request ids. Only identical batches
  // share a cache entry; a partially overlapping batch must refresh its own.
  const contextRefetches = new Map<string, () => Promise<void>>();
  for (const subscriber of eligible) {
    for (const batch of subscriber.contextBatches) {
      if (batch.taskIds.length === 0) continue;
      const key = JSON.stringify(batch.taskIds);
      if (!contextRefetches.has(key)) contextRefetches.set(key, batch.refetch);
    }
  }
  const [listRead] = await Promise.all([
    Promise.resolve().then(listRefetch),
    ...[...contextRefetches.values()].map((refetch) =>
      Promise.resolve().then(refetch),
    ),
  ]);
  return (
    typeof listRead === "object" &&
    listRead !== null &&
    "status" in listRead &&
    listRead.status === "success"
  );
}

/** Whether another list read could still change what this scope shows. */
function refreshOwed(state: RefreshState, now: number): boolean {
  return (
    hasUnsettledStamps(state.userId, now) ||
    state.removalReadsOwed > 0 ||
    !state.readAfterSettle
  );
}

function scheduleActivityRefresh(state: RefreshState, delay: number): void {
  if (state.timer !== null || state.inFlight) return;
  state.dueAt = Date.now() + delay;
  state.timer = window.setTimeout(() => {
    state.timer = null;
    const startedAt = Date.now();
    // The rows a read delivered settle their stamps after its promise does,
    // so the retry it armed asks again here before it spends a request.
    if (startedAt >= state.deadline || !refreshOwed(state, startedAt)) {
      refreshes.delete(state.scope);
      return;
    }
    state.inFlight = true;
    state.attempts += 1;
    state.readAfterSettle = !hasUnsettledStamps(state.userId, startedAt);
    state.settledElsewhere = false;
    void refetchActivityScope(state.scope)
      .catch(() => false)
      .then((delivered) => {
        state.inFlight = false;
        if (refreshes.get(state.scope) !== state) return;
        const now = Date.now();
        // A read that delivered no page pays for nothing and proves nothing.
        if (!delivered) state.readAfterSettle = false;
        else {
          setNewest(
            deliveredReadAt,
            state.scope,
            startedAt,
            MAX_SETTLED_REFRESH_SCOPES,
          );
        }
        if (state.newEdgeInFlight) {
          // This read began before the new edge, so it pays for none of it.
          state.newEdgeInFlight = false;
          state.attempts = 1;
        } else if (delivered && state.removalReadsOwed > 0) {
          state.removalReadsOwed -= 1;
        }
        if (now >= state.deadline || !refreshOwed(state, now)) {
          refreshes.delete(state.scope);
          return;
        }
        const retryIndex = Math.min(
          state.attempts - 1,
          REFRESH_RETRY_DELAYS_MS.length - 1,
        );
        const retryDelay = REFRESH_RETRY_DELAYS_MS[retryIndex];
        scheduleActivityRefresh(
          state,
          state.paced
            ? Math.max(retryDelay, pacedDelay(state.scope))
            : retryDelay,
        );
      });
  }, delay);
}

/** Until the last delivered read is {@link LISTED_ACTIVITY_REFRESH_MS} old. */
function pacedDelay(scope: string): number {
  const readAt = deliveredReadAt.get(scope) ?? -Infinity;
  return Math.max(
    REFRESH_DEBOUNCE_MS,
    readAt + LISTED_ACTIVITY_REFRESH_MS - Date.now(),
  );
}

interface QueuedChange {
  readonly generation: number;
  readonly removed: boolean;
  /** The scope's rows show it already, so its read keeps the pace. */
  readonly alreadyShown: boolean;
}

function queueActivityRefresh(
  scope: string,
  userId: string,
  { generation, removed, alreadyShown }: QueuedChange,
): void {
  const removalReadsOwed = removed ? REMOVAL_REFRESH_READS : 0;
  const existing = refreshes.get(scope);
  scheduledGenerations.set(scope, generation);
  if (existing !== undefined) {
    existing.deadline = Date.now() + STAMP_TTL_MS;
    existing.removalReadsOwed = Math.max(
      existing.removalReadsOwed,
      removalReadsOwed,
    );
    existing.readAfterSettle = false;
    if (alreadyShown) {
      // The running schedule ends in a read that covers this change. A late
      // retry comes forward to the pace.
      const delay = pacedDelay(scope);
      if (existing.timer === null || existing.dueAt <= Date.now() + delay)
        return;
      window.clearTimeout(existing.timer);
      existing.timer = null;
      scheduleActivityRefresh(existing, delay);
      return;
    }
    existing.paced = false;
    if (existing.inFlight) {
      existing.newEdgeInFlight = true;
      return;
    }
    if (existing.timer !== null) window.clearTimeout(existing.timer);
    existing.timer = null;
    existing.attempts = 0;
    scheduleActivityRefresh(existing, REFRESH_DEBOUNCE_MS);
    return;
  }
  const delay = alreadyShown ? pacedDelay(scope) : REFRESH_DEBOUNCE_MS;
  const state: RefreshState = {
    scope,
    userId,
    timer: null,
    dueAt: 0,
    paced: delay > REFRESH_DEBOUNCE_MS,
    inFlight: false,
    attempts: 0,
    deadline: Date.now() + STAMP_TTL_MS,
    removalReadsOwed,
    readAfterSettle: false,
    settledElsewhere: false,
    newEdgeInFlight: false,
  };
  refreshes.set(scope, state);
  scheduleActivityRefresh(state, delay);
}

export interface OptimisticActivityHistoryInput {
  readonly items: readonly HistoryItem[];
  readonly userId: string | null;
  readonly hostId: string | null;
  readonly enabled: boolean;
  /** Refresh the durable page even when filters disable row injection. */
  readonly refreshEnabled?: boolean;
  /** The actual list request key; distinct filters own distinct retries. */
  readonly refreshScope?: string;
  readonly refetch: () => Promise<unknown>;
}

function useActivityLocalHomeBackfill(
  input: OptimisticActivityHistoryInput,
  candidates: {
    readonly missing: readonly string[];
    readonly poolCandidates: readonly string[];
  },
  cloudAuthorized: boolean,
  localHomes: ActivityLocalHomes | null,
) {
  const { missing, poolCandidates } = candidates;
  const servingComputerId = useSelectionAuthorityStore((state) =>
    state.servingPeer?.kind === "computer" ? state.servingPeer.hostId : null,
  );
  const authorizedComputerId = cloudAuthorized ? servingComputerId : null;
  const backfillHostId =
    readProcessHostRpcTierPlan().pool === null
      ? undefined
      : authorizedComputerId;
  const evidenceScope =
    input.userId !== null &&
    input.hostId === POOL_HOST_ID &&
    servingComputerId !== null
      ? JSON.stringify([input.userId, servingComputerId])
      : null;
  const retainedPins = localPinsFor(
    localHomes,
    input.userId,
    servingComputerId,
  );
  const [requested, rememberRequested] = useState({
    scope: evidenceScope,
    ids: EMPTY_EPIC_IDS,
  });
  const previousIds =
    requested.scope === evidenceScope ? requested.ids : EMPTY_EPIC_IDS;
  const contextIds = useMemo(() => {
    if (evidenceScope === null || !input.enabled) return missing;
    const stillListed = input.items.filter(
      (item) =>
        item.listedByPeerId === POOL_HOST_ID && retainedPins.has(item.epicId),
    );
    // Keep a started context read mounted when a pool refresh retires the
    // activity stamp. The next activity cohort can reuse these bounded slots.
    return [
      ...new Set([
        ...missing,
        ...poolCandidates,
        ...stillListed.map((item) => item.epicId),
        ...previousIds,
      ]),
    ]
      .slice(0, MAX_ACTIVE_ROWS)
      .sort();
  }, [
    evidenceScope,
    input.enabled,
    input.items,
    missing,
    poolCandidates,
    previousIds,
    retainedPins,
  ]);
  if (
    evidenceScope !== requested.scope ||
    (evidenceScope !== null &&
      input.enabled &&
      (contextIds.length !== previousIds.length ||
        contextIds.some((id, index) => id !== previousIds[index])))
  ) {
    rememberRequested({
      scope: evidenceScope,
      ids: evidenceScope === null ? EMPTY_EPIC_IDS : contextIds,
    });
  }
  const backfill = useEpicGetTaskContexts(contextIds, input.userId, {
    enabled: cloudAuthorized && backfillHostId !== null,
    hostId: backfillHostId,
  });
  const observations = useMemo(() => {
    const answers = new Map<string, LocalHomeObservation>();
    if (authorizedComputerId === null || evidenceScope === null) return answers;
    for (const id of backfill.taskIdsWithHomeAnswer) {
      const task = backfill.tasksById.get(id);
      if (task === undefined || task.listedByPeerId === authorizedComputerId) {
        answers.set(
          id,
          backfill.localHomedTaskIds.has(id) && task !== undefined
            ? { pinned: task.pinned }
            : null,
        );
      }
    }
    return answers;
  }, [
    authorizedComputerId,
    backfill.localHomedTaskIds,
    backfill.taskIdsWithHomeAnswer,
    backfill.tasksById,
    evidenceScope,
  ]);
  useEffect(() => {
    if (
      input.userId === null ||
      authorizedComputerId === null ||
      observations.size === 0
    )
      return;
    rememberLocalHomes(input.userId, authorizedComputerId, observations);
  }, [authorizedComputerId, input.userId, observations]);
  const missingIds = new Set(missing);
  const contextBatches =
    evidenceScope === null
      ? backfill.refetchBatches
      : backfill.refetchBatches.filter((batch) =>
          batch.taskIds.some((id) => missingIds.has(id)),
        );
  const pageItems = withRememberedLocalHomes(
    input.items,
    applyLocalHomeObservations(retainedPins, observations),
  );
  return { backfill, pageItems, contextBatches };
}

/**
 * Active edges can outrun the cloud outbox. Keep at most 64 stamped rows in a
 * shared, ten-minute overlay; one batched context request supplies missing
 * active rows and one scoped refresh re-reads the first page.
 */
export function useOptimisticActivityHistoryItems(
  input: OptimisticActivityHistoryInput,
): readonly HistoryItem[] {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [subscriberId] = useState(() => Symbol("history-activity-subscriber"));
  const refreshEnabled = input.refreshEnabled ?? input.enabled;
  const refreshScope = input.refreshScope ?? "";
  const scope = JSON.stringify([input.hostId, input.userId, refreshScope]);
  const workingEpicIds = useOwnTurnEpicIds(input.userId);
  const activitySnapshot = useSyncExternalStore(
    subscribe,
    snapshot,
    () => EMPTY_SNAPSHOT,
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const candidates = useMemo(() => {
    if (!input.enabled || input.userId === null)
      return { missing: EMPTY_EPIC_IDS, poolCandidates: EMPTY_EPIC_IDS };
    const userId = input.userId;
    const onPage = new Map(input.items.map((item) => [item.epicId, item]));
    const stamped = [...activitySnapshot.stamps]
      .filter(
        ([key]) => (JSON.parse(key) as [string, string])[0] === input.userId,
      )
      .map(([key]) => (JSON.parse(key) as [string, string])[1]);
    // Every retained stamp fits the 64-row cap. Prioritize those obligations
    // before filling any remaining context slots with unstamped active ids.
    const stampedSet = new Set(stamped);
    const candidates = [
      ...stamped.sort(),
      ...[...workingEpicIds].filter((epicId) => !stampedSet.has(epicId)).sort(),
    ];
    const missing = candidates
      .filter((epicId) => {
        const pageItem = onPage.get(epicId);
        const awaitingListAt = activitySnapshot.stamps.get(
          keyFor(userId, epicId),
        )?.awaitingListAt;
        return (
          pageItem === undefined ||
          (awaitingListAt !== null &&
            awaitingListAt !== undefined &&
            (pageItem.recentAtMs ?? -Infinity) < awaitingListAt)
        );
      })
      .slice(0, MAX_ACTIVE_ROWS)
      .sort();
    // A pool page can catch up before the computer's context reply. Keep
    // that reply eligible even if the activity key itself is already current.
    const poolCandidates =
      input.hostId === POOL_HOST_ID
        ? candidates.filter(
            (id) => onPage.get(id)?.listedByPeerId === POOL_HOST_ID,
          )
        : EMPTY_EPIC_IDS;
    return { missing, poolCandidates };
  }, [
    activitySnapshot.stamps,
    input.enabled,
    input.hostId,
    input.items,
    input.userId,
    workingEpicIds,
  ]);
  const { backfill, pageItems, contextBatches } = useActivityLocalHomeBackfill(
    input,
    candidates,
    cloudAuthorized,
    activitySnapshot.localHomes,
  );
  const { missing } = candidates;
  const backfilled = useMemo(() => {
    const missingSet = new Set(missing);
    return buildHistoryItemsFromTasks(
      [...backfill.tasksById.values()],
      nowMs,
      input.userId,
      backfill.localHomedTaskIds,
    ).filter((item) => missingSet.has(item.epicId));
  }, [
    backfill.localHomedTaskIds,
    backfill.tasksById,
    input.userId,
    missing,
    nowMs,
  ]);
  const refetchList = input.refetch;
  useEffect(() => {
    if (!refreshEnabled || input.userId === null) return;
    const subscriber = subscriberId;
    const subscribers =
      scopeSubscribers.get(scope) ?? new Map<symbol, ScopeSubscriber>();
    subscribers.set(subscriber, {
      listRefetch: () => Promise.resolve(),
      contextBatches: [],
    });
    scopeSubscribers.set(scope, subscribers);
    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size > 0) return;
      scopeSubscribers.delete(scope);
      const state = refreshes.get(scope);
      const generation = scheduledGenerations.get(scope);
      // A completed cycle has already consumed this generation. Keep its
      // watermark across navigation, but let a canceled cycle restart when
      // the scope remounts. Bound the inactive watermarks independently of
      // the number of scopes that are currently mounted.
      if (state === undefined && generation !== undefined) {
        setNewest(
          settledGenerations,
          scope,
          generation,
          MAX_SETTLED_REFRESH_SCOPES,
        );
      }
      scheduledGenerations.delete(scope);
      if (state?.timer !== null && state?.timer !== undefined) {
        window.clearTimeout(state.timer);
      }
      refreshes.delete(scope);
    };
  }, [refreshEnabled, scope, input.userId, subscriberId]);
  useEffect(() => {
    if (!refreshEnabled || input.userId === null) return;
    const subscriber = scopeSubscribers.get(scope)?.get(subscriberId);
    if (subscriber === undefined) return;
    subscriber.listRefetch = refetchList;
    subscriber.contextBatches = contextBatches;
  }, [
    refreshEnabled,
    scope,
    input.userId,
    refetchList,
    contextBatches,
    subscriberId,
  ]);
  useEffect(() => {
    if (input.userId === null) return;
    observeActiveHistoryEdges(input.userId, workingEpicIds, Date.now());
    if (!refreshEnabled) return;
    const viewer = generations.get(input.userId) ?? NO_GENERATIONS;
    const consumedGeneration = Math.max(
      scheduledGenerations.get(scope) ?? 0,
      settledGenerations.get(scope) ?? 0,
    );
    if (viewer.latest > consumedGeneration) {
      settledGenerations.delete(scope);
      queueActivityRefresh(scope, input.userId, {
        generation: viewer.latest,
        removed: viewer.removal > consumedGeneration,
        // Only an enabled scope puts the stamps on its rows.
        alreadyShown: input.enabled && viewer.unlisted <= consumedGeneration,
      });
    }
  }, [
    activitySnapshot,
    refreshEnabled,
    scope,
    input.userId,
    input.enabled,
    workingEpicIds,
  ]);
  useEffect(() => {
    // A filtered page may contain the task while the unfiltered Recent page
    // still omits it; only the latter can retire an off-page context row.
    if (input.userId === null || !input.enabled) return;
    const settled = settleHistoryActivity(input.userId, input.items);
    settleBackfilledHistoryActivity(input.userId, backfilled);
    if (!settled) return;
    for (const other of refreshes.values()) {
      if (other.userId === input.userId && other.scope !== scope) {
        other.settledElsewhere = true;
      }
    }
    const state = refreshes.get(scope);
    if (
      state !== undefined &&
      !state.settledElsewhere &&
      !hasUnsettledStamps(input.userId, Date.now())
    ) {
      state.readAfterSettle = true;
    }
  }, [backfilled, input.enabled, input.items, input.userId, scope]);
  useEffect(() => {
    if (!refreshEnabled || input.userId === null || stamps.size === 0) return;
    const earliestExpiry = Math.min(
      ...[...stamps.values()].map((stamp) => stamp.expiresAt),
    );
    const timer = window.setTimeout(
      () => {
        if (removeExpiredStamps(Date.now())) publish();
        setNowMs(Date.now());
      },
      Math.max(0, earliestExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [activitySnapshot, refreshEnabled, input.userId]);
  if (!input.enabled || input.userId === null) return pageItems;
  if (pageItems.length === 0 && backfilled.length === 0) return EMPTY_ITEMS;
  return projectOptimisticHistoryItems(
    input.userId,
    pageItems,
    backfilled,
    nowMs,
  );
}
