import { useMemo } from "react";
import { create } from "zustand";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudPorts,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { mergeHeldRanges } from "@/lib/comm-graph/held-feed-merge";
import { compareCommGraphSortKeys } from "@/lib/comm-graph/comm-graph-events";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { dropCommGraphRowOpenKeys } from "@/stores/epics/comm-graph-row-open-store";
import {
  commGraphEpicIdsWithPendingSteps,
  dropCommGraphPendingSteps,
  readCommGraphTimelineEpicState,
  reconcileCommGraphCloudAuthorityCursor,
  returnCommGraphToLive,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

const DETACHED_CLOUD_MANAGER_LIMIT = 3;
export type CommGraphCloudSubscriptionClaim = object;

/**
 * The time from one change of account to the next, told apart by the object
 * itself: the same account signing in again begins a new one.
 */
interface AccountEra {
  /** `null` while nobody is signed in. */
  readonly userId: string | null;
}

const useAccountEra = create<AccountEra>(() => ({
  userId: accountUserId(useAuthStore.getState()),
}));

/**
 * A task as one account reads it. The cloud keeps a feed of the task for each
 * account and numbers it for itself, so neither its rows nor the place it was
 * read up to mean anything to another.
 */
export interface CommGraphCloudTask {
  readonly era: AccountEra;
  readonly epicId: string;
}

/** The task as the account on this device reads it. */
export function useCommGraphCloudTask(epicId: string): CommGraphCloudTask {
  const era = useAccountEra();
  return useMemo(() => ({ era, epicId }), [era, epicId]);
}

interface CloudRegistryEntry {
  readonly manager: CommGraphCloudSubscriptionManager;
  readonly portsByClaim: Map<
    CommGraphCloudSubscriptionClaim,
    CommGraphCloudPorts
  >;
  stopSeeking: (() => void) | null;
  claimByRelayHostId: Map<string, CommGraphCloudSubscriptionClaim>;
  /** Claim-free readers - see the local registry's `observers`. */
  readonly observers: Set<object>;
}

/** Of the era that is running, as the two below. */
const entriesByEpicId = new Map<string, CloudRegistryEntry>();
const detachedEpicIds: string[] = [];
const pendingEvictionsByEpicId = new Map<string, object>();

/** Nothing for a task of an ended era, whatever is open for the task now. */
function entryOf(task: CommGraphCloudTask): CloudRegistryEntry | undefined {
  if (task.era !== useAccountEra.getState()) return undefined;
  return entriesByEpicId.get(task.epicId);
}

function disposeEveryEntry(): void {
  for (const entry of entriesByEpicId.values()) {
    entry.stopSeeking?.();
    entry.manager.dispose();
  }
  entriesByEpicId.clear();
  detachedEpicIds.length = 0;
  pendingEvictionsByEpicId.clear();
}

/**
 * Every feed ends with its era, whoever still has it open. One that waited for
 * its last reader could dial its next host with the new account's sign-in, from
 * the place the old account had read up to. A step that waited for its messages
 * is not one through the new account's.
 */
useAuthStore.subscribe((state) => {
  const userId = accountUserId(state);
  if (userId === useAccountEra.getState().userId) return;
  disposeEveryEntry();
  commGraphEpicIdsWithPendingSteps().forEach(dropCommGraphPendingSteps);
  useAccountEra.setState({ userId }, true);
});

function newestLiveClaim(
  epicId: string,
  entry: CloudRegistryEntry,
): CommGraphCloudSubscriptionClaim {
  const claim = Array.from(entry.portsByClaim.keys()).at(-1);
  if (claim === undefined) {
    throw new Error(
      `comm-graph cloud subscription for "${epicId}" dialed with no live claim`,
    );
  }
  return claim;
}

function portsForRelay(
  epicId: string,
  entry: CloudRegistryEntry,
  hostId: string,
): CommGraphCloudPorts {
  const claim =
    entry.claimByRelayHostId.get(hostId) ?? newestLiveClaim(epicId, entry);
  const ports = entry.portsByClaim.get(claim);
  if (ports === undefined)
    throw new Error(`The graph for "${epicId}" lost its relay claim`);
  entry.claimByRelayHostId.set(hostId, claim);
  return ports;
}

function seekWithTimeline(
  epicId: string,
  manager: CommGraphCloudSubscriptionManager,
): () => void {
  let previous = readCommGraphTimelineEpicState(epicId);
  manager.seek(
    previous.cursor,
    previous.playing && previous.cursor !== null ? "newer" : null,
  );
  const stopRecovering = manager.subscribe(() =>
    recoverGraphPlace(epicId, manager),
  );
  const stopSeeking = useCommGraphTimelineStore.subscribe((state, before) => {
    if (state.stateByEpicId[epicId] === before.stateByEpicId[epicId]) return;
    const next = readCommGraphTimelineEpicState(epicId);
    if (next.cursor === previous.cursor && next.playing === previous.playing) {
      const changed = next.pendingSteps !== previous.pendingSteps;
      previous = next;
      if (changed) recoverGraphPlace(epicId, manager);
      return;
    }
    const last = previous.cursor;
    previous = next;
    const { cursor, playing } = next;
    if (cursor === null) manager.seek(null, null);
    else if (playing) manager.seek(cursor, "newer");
    else if (last === null || last === cursor) manager.seek(cursor, null);
    else
      manager.seek(
        cursor,
        compareCommGraphSortKeys(cursor, last) < 0 ? "older" : "newer",
      );
  });
  return () => {
    stopSeeking();
    stopRecovering();
  };
}

/** Resolve an old or deleted place once per feed, however many tiles read it. */
function recoverGraphPlace(
  epicId: string,
  manager: CommGraphCloudSubscriptionManager,
): void {
  const place = manager.composeRecovery;
  if (place === null) return;
  const { asked, window, arms, beforeFirst, armsSettled } = place;
  const current = readCommGraphTimelineEpicState(epicId);
  if (current.cursor !== asked) return;
  const canFallback = armsSettled && current.pendingSteps.length === 0;
  if (asked.eventId === undefined) {
    reconcileCommGraphCloudAuthorityCursor(epicId, window.rows, false);
    if (readCommGraphTimelineEpicState(epicId).cursor === asked) {
      reconcileCommGraphCloudAuthorityCursor(
        epicId,
        mergeHeldRanges(arms.map(({ stretch }) => stretch)).rows,
        canFallback,
      );
    }
  }
  if (
    beforeFirst &&
    canFallback &&
    readCommGraphTimelineEpicState(epicId).cursor === asked
  ) {
    returnCommGraphToLive(epicId);
  }
}

/** For a task of an ended era, a manager that is disposed already. */
export function getCommGraphCloudSubscriptionManager(
  task: CommGraphCloudTask,
): CommGraphCloudSubscriptionManager {
  const existing = entryOf(task);
  if (existing !== undefined) return existing.manager;
  const { era, epicId } = task;
  const entry: CloudRegistryEntry = {
    manager: new CommGraphCloudSubscriptionManager(
      epicId,
      {
        open: (request) =>
          portsForRelay(epicId, entry, request.hostId).open(request),
        read: (hostId, request, signal) =>
          portsForRelay(epicId, entry, hostId).read(hostId, request, signal),
        isKnownChat: (chatId) =>
          Array.from(entry.portsByClaim.values()).at(-1)?.isKnownChat(chatId) ??
          false,
      },
      (rowKeys) => dropCommGraphRowOpenKeys(epicId, rowKeys),
      commGraphDataCommitWindowMs(),
    ),
    portsByClaim: new Map(),
    stopSeeking: null,
    claimByRelayHostId: new Map(),
    observers: new Set(),
  };
  if (era === useAccountEra.getState()) entriesByEpicId.set(epicId, entry);
  else entry.manager.dispose();
  return entry.manager;
}

/** Registers a claim-free reader. See the local registry's equivalent. */
export function observeCommGraphCloudSubscription(
  task: CommGraphCloudTask,
  observer: object,
): CommGraphCloudSubscriptionManager {
  const manager = getCommGraphCloudSubscriptionManager(task);
  const entry = entryOf(task);
  if (entry !== undefined) {
    entry.observers.add(observer);
    entry.stopSeeking ??= seekWithTimeline(task.epicId, manager);
  }
  return manager;
}

/** Drops a reader, disposing the entry when it was ONLY ever watched. */
export function releaseCommGraphCloudObserver(
  task: CommGraphCloudTask,
  observer: object,
): void {
  const entry = entryOf(task);
  if (entry === undefined) return;
  const { epicId } = task;
  entry.observers.delete(observer);
  if (entry.observers.size > 0) return;
  if (entry.portsByClaim.size > 0) return;
  entry.stopSeeking?.();
  entry.stopSeeking = null;
  if (detachedEpicIds.includes(epicId)) return;
  pendingEvictionsByEpicId.delete(epicId);
  entry.manager.dispose();
  entriesByEpicId.delete(epicId);
}

export function acquireCommGraphCloudSubscription(
  task: CommGraphCloudTask,
  claim: CommGraphCloudSubscriptionClaim,
  ports: CommGraphCloudPorts,
  relayHostIds: ReadonlyArray<string>,
): void {
  const entry = entryOf(task);
  if (entry === undefined) return;
  const { epicId } = task;
  pendingEvictionsByEpicId.delete(epicId);
  const detachedIndex = detachedEpicIds.indexOf(epicId);
  if (detachedIndex >= 0) detachedEpicIds.splice(detachedIndex, 1);
  entry.portsByClaim.set(claim, ports);
  entry.stopSeeking ??= seekWithTimeline(epicId, entry.manager);
  entry.manager.setRelayHostIds(relayHostIds);
  entry.manager.attach();
  entry.manager.refreshKnownChats(null);
}

export function releaseCommGraphCloudSubscription(
  task: CommGraphCloudTask,
  claim: CommGraphCloudSubscriptionClaim,
): void {
  const entry = entryOf(task);
  if (entry === undefined) return;
  const { epicId } = task;
  entry.portsByClaim.delete(claim);
  if (entry.portsByClaim.size > 0) {
    const orphaned = Array.from(entry.claimByRelayHostId.entries()).flatMap(
      ([hostId, owner]) => (owner === claim ? [hostId] : []),
    );
    for (const hostId of orphaned) entry.claimByRelayHostId.delete(hostId);
    entry.manager.redialHosts(orphaned);
    entry.manager.refreshKnownChats(null);
    return;
  }
  if (entry.observers.size === 0) {
    entry.stopSeeking?.();
    entry.stopSeeking = null;
  }
  entry.manager.detach();
  entry.claimByRelayHostId.clear();
  detachedEpicIds.push(epicId);
  while (detachedEpicIds.length > DETACHED_CLOUD_MANAGER_LIMIT) {
    const evictedEpicId = detachedEpicIds.shift();
    if (evictedEpicId === undefined) break;
    const evictionToken = {};
    pendingEvictionsByEpicId.set(evictedEpicId, evictionToken);
    queueMicrotask(() => {
      if (pendingEvictionsByEpicId.get(evictedEpicId) !== evictionToken) {
        return;
      }
      pendingEvictionsByEpicId.delete(evictedEpicId);
      const evicted = entriesByEpicId.get(evictedEpicId);
      // An observed entry is live even with no claim: the header's feed-health
      // dot is reading it, and disposing underneath that reader would strand it
      // on a dead manager.
      if (
        evicted === undefined ||
        evicted.portsByClaim.size > 0 ||
        evicted.observers.size > 0
      ) {
        return;
      }
      evicted.manager.dispose();
      entriesByEpicId.delete(evictedEpicId);
    });
  }
}

export function __resetCommGraphCloudRegistryForTests(): void {
  disposeEveryEntry();
}
