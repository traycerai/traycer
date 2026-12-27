import { useMemo } from "react";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import { dropCommGraphRowOpenKeys } from "@/stores/epics/comm-graph-row-open-store";

const DETACHED_CLOUD_MANAGER_LIMIT = 3;
export type CommGraphCloudSubscriptionClaim = object;

/**
 * A task as one account reads it. The cloud keeps a feed of the task for each
 * account and numbers it for itself, so neither its rows nor the place it was
 * read up to mean anything to another.
 */
export interface CommGraphCloudTask {
  /** `null` while nobody is signed in. */
  readonly accountId: string | null;
  readonly epicId: string;
}

/** The task as the account on this device reads it. */
export function useCommGraphCloudTask(epicId: string): CommGraphCloudTask {
  const accountId = useAuthStore(accountUserId);
  return useMemo(() => ({ accountId, epicId }), [accountId, epicId]);
}

interface CloudRegistryEntry {
  readonly accountId: string | null;
  readonly manager: CommGraphCloudSubscriptionManager;
  readonly openersByClaim: Map<
    CommGraphCloudSubscriptionClaim,
    CommGraphCloudSubscriptionOpener
  >;
  claimByRelayHostId: Map<string, CommGraphCloudSubscriptionClaim>;
  /** Claim-free readers - see the local registry's `observers`. */
  readonly observers: Set<object>;
}

/** By `keyOf` the task, as the two below. */
const entriesByKey = new Map<string, CloudRegistryEntry>();
const detachedKeys: string[] = [];
const pendingEvictionsByKey = new Map<string, object>();

function keyOf({ accountId, epicId }: CommGraphCloudTask): string {
  return JSON.stringify([accountId, epicId]);
}

function isOfSignedInAccount(entry: CloudRegistryEntry): boolean {
  return entry.accountId === accountUserId(useAuthStore.getState());
}

function disposeEntry(key: string, entry: CloudRegistryEntry): void {
  pendingEvictionsByKey.delete(key);
  entry.manager.dispose();
  entriesByKey.delete(key);
}

/**
 * Lets go of what was read as another account. A feed that a surface still
 * reads goes with its last reader, as that surface turns to the new account's.
 */
function dropOtherAccounts(): void {
  for (const [key, entry] of Array.from(entriesByKey)) {
    if (isOfSignedInAccount(entry)) continue;
    const detachedIndex = detachedKeys.indexOf(key);
    if (detachedIndex >= 0) detachedKeys.splice(detachedIndex, 1);
    if (entry.openersByClaim.size > 0 || entry.observers.size > 0) continue;
    disposeEntry(key, entry);
  }
}
clearOnAccountChange(dropOtherAccounts);

function newestLiveClaim(
  epicId: string,
  entry: CloudRegistryEntry,
): CommGraphCloudSubscriptionClaim {
  const claim = Array.from(entry.openersByClaim.keys()).at(-1);
  if (claim === undefined) {
    throw new Error(
      `comm-graph cloud subscription for "${epicId}" dialed with no live claim`,
    );
  }
  return claim;
}

export function getCommGraphCloudSubscriptionManager(
  task: CommGraphCloudTask,
): CommGraphCloudSubscriptionManager {
  const key = keyOf(task);
  const existing = entriesByKey.get(key);
  if (existing !== undefined) return existing.manager;
  const { accountId, epicId } = task;
  const entry: CloudRegistryEntry = {
    accountId,
    manager: new CommGraphCloudSubscriptionManager(
      epicId,
      (request) => {
        const claim = newestLiveClaim(epicId, entry);
        entry.claimByRelayHostId.set(request.hostId, claim);
        const opener = entry.openersByClaim.get(claim);
        if (opener === undefined) {
          throw new Error(
            `comm-graph cloud subscription for "${epicId}" lost its claim mid-dial`,
          );
        }
        return opener(request);
      },
      (rowKeys) => dropCommGraphRowOpenKeys(epicId, rowKeys),
      commGraphDataCommitWindowMs(),
    ),
    openersByClaim: new Map(),
    claimByRelayHostId: new Map(),
    observers: new Set(),
  };
  entriesByKey.set(key, entry);
  return entry.manager;
}

/** Registers a claim-free reader. See the local registry's equivalent. */
export function observeCommGraphCloudSubscription(
  task: CommGraphCloudTask,
  observer: object,
): CommGraphCloudSubscriptionManager {
  const manager = getCommGraphCloudSubscriptionManager(task);
  entriesByKey.get(keyOf(task))?.observers.add(observer);
  return manager;
}

/** Drops a reader, disposing the entry when it was ONLY ever watched. */
export function releaseCommGraphCloudObserver(
  task: CommGraphCloudTask,
  observer: object,
): void {
  const key = keyOf(task);
  const entry = entriesByKey.get(key);
  if (entry === undefined) return;
  entry.observers.delete(observer);
  if (entry.observers.size > 0) return;
  if (entry.openersByClaim.size > 0) return;
  if (detachedKeys.includes(key)) return;
  disposeEntry(key, entry);
}

export function acquireCommGraphCloudSubscription(
  task: CommGraphCloudTask,
  claim: CommGraphCloudSubscriptionClaim,
  opener: CommGraphCloudSubscriptionOpener,
  relayHostIds: ReadonlyArray<string>,
): void {
  const key = keyOf(task);
  const entry = entriesByKey.get(key);
  if (entry === undefined) return;
  pendingEvictionsByKey.delete(key);
  const detachedIndex = detachedKeys.indexOf(key);
  if (detachedIndex >= 0) detachedKeys.splice(detachedIndex, 1);
  entry.openersByClaim.set(claim, opener);
  entry.manager.setRelayHostIds(relayHostIds);
  entry.manager.attach();
}

export function releaseCommGraphCloudSubscription(
  task: CommGraphCloudTask,
  claim: CommGraphCloudSubscriptionClaim,
): void {
  const key = keyOf(task);
  const entry = entriesByKey.get(key);
  if (entry === undefined) return;
  entry.openersByClaim.delete(claim);
  if (entry.openersByClaim.size > 0) {
    const orphaned = Array.from(entry.claimByRelayHostId.entries()).flatMap(
      ([hostId, owner]) => (owner === claim ? [hostId] : []),
    );
    for (const hostId of orphaned) entry.claimByRelayHostId.delete(hostId);
    // Whoever else reads another account's feed is leaving it too, and a dial
    // now would be made as the new one.
    if (isOfSignedInAccount(entry)) entry.manager.redialHosts(orphaned);
    return;
  }
  entry.manager.detach();
  entry.claimByRelayHostId.clear();
  if (!isOfSignedInAccount(entry)) {
    if (entry.observers.size === 0) disposeEntry(key, entry);
    return;
  }
  detachedKeys.push(key);
  while (detachedKeys.length > DETACHED_CLOUD_MANAGER_LIMIT) {
    const evictedKey = detachedKeys.shift();
    if (evictedKey === undefined) break;
    const evictionToken = {};
    pendingEvictionsByKey.set(evictedKey, evictionToken);
    queueMicrotask(() => {
      if (pendingEvictionsByKey.get(evictedKey) !== evictionToken) {
        return;
      }
      pendingEvictionsByKey.delete(evictedKey);
      const evicted = entriesByKey.get(evictedKey);
      // An observed entry is live even with no claim: the header's feed-health
      // dot is reading it, and disposing underneath that reader would strand it
      // on a dead manager.
      if (
        evicted === undefined ||
        evicted.openersByClaim.size > 0 ||
        evicted.observers.size > 0
      ) {
        return;
      }
      disposeEntry(evictedKey, evicted);
    });
  }
}

export function __resetCommGraphCloudRegistryForTests(): void {
  for (const entry of entriesByKey.values()) entry.manager.dispose();
  entriesByKey.clear();
  detachedKeys.length = 0;
  pendingEvictionsByKey.clear();
}
