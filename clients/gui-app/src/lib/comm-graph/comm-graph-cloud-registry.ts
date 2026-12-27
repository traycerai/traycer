import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import type { CommGraphDirectory } from "@/lib/comm-graph/comm-graph-feed";
import {
  EMPTY_COMM_GRAPH_LOG,
  type CommGraphCloudLog,
} from "@/lib/comm-graph/comm-graph-feed-evidence";
import { dropCommGraphRowOpenKeys } from "@/stores/epics/comm-graph-row-open-store";

const DETACHED_CLOUD_MANAGER_LIMIT = 3;
export type CommGraphCloudSubscriptionClaim = object;

interface CloudRegistryEntry {
  readonly manager: CommGraphCloudSubscriptionManager;
  readonly openersByClaim: Map<
    CommGraphCloudSubscriptionClaim,
    CommGraphCloudSubscriptionOpener
  >;
  claimByRelayHostId: Map<string, CommGraphCloudSubscriptionClaim>;
  /** Claim-free readers - see the local registry's `observers`. */
  readonly observers: Set<object>;
}

const entriesByEpicId = new Map<string, CloudRegistryEntry>();
const detachedEpicIds: string[] = [];
const pendingEvictionsByEpicId = new Map<string, object>();
/** Who follows a task's manager from the first surface to read it on. */
const watchersByEpicId = new Map<
  string,
  Set<(manager: CommGraphCloudSubscriptionManager) => void>
>();

/** Whose each computer is, as the surface that last heard of it said. */
let knownDirectory: CommGraphDirectory = undefined;

/**
 * Tells the feed of every task whose each computer is
 * (`CommGraphCloudSubscriptionManager.setDirectory`), also of those no surface
 * reads now: what they hold can be read again after a computer has changed
 * owners.
 */
export function tellCommGraphCloudDirectory(
  directory: CommGraphDirectory,
): void {
  if (directory === knownDirectory) return;
  knownDirectory = directory;
  for (const { manager } of entriesByEpicId.values()) {
    manager.setDirectory(directory);
  }
}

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
  epicId: string,
): CommGraphCloudSubscriptionManager {
  const existing = entriesByEpicId.get(epicId);
  if (existing !== undefined) return existing.manager;
  const entry: CloudRegistryEntry = {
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
  entry.manager.setDirectory(knownDirectory);
  entriesByEpicId.set(epicId, entry);
  return entry.manager;
}

/** What the task's shared feed holds, for `useSyncExternalStore`. */
export interface CommGraphCloudFeedWatch {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getLog: () => CommGraphCloudLog;
}

/**
 * Follows the task's manager without being a reason for there to be one: it
 * makes none, claims none and keeps none alive. What the last one held can
 * still be read once that is gone, until a surface reads another.
 *
 * What `getLog` answers changes only as the listener is told, or as it
 * subscribes, after which `useSyncExternalStore` reads it again.
 */
export function commGraphCloudFeedWatch(
  epicId: string,
): CommGraphCloudFeedWatch {
  let manager = entriesByEpicId.get(epicId)?.manager ?? null;
  return {
    subscribe: (listener) => {
      // One can be made between the render that made this watch and here.
      manager = entriesByEpicId.get(epicId)?.manager ?? manager;
      let unfollow = manager?.subscribe(listener) ?? noFollow;
      const follow = (next: CommGraphCloudSubscriptionManager): void => {
        if (next === manager) return;
        unfollow();
        manager = next;
        unfollow = next.subscribe(listener);
        listener();
      };
      const watchers = watchersByEpicId.get(epicId) ?? new Set();
      watchersByEpicId.set(epicId, watchers.add(follow));
      return () => {
        unfollow();
        watchers.delete(follow);
        if (watchers.size === 0) watchersByEpicId.delete(epicId);
      };
    },
    getLog: () => manager?.getLog() ?? EMPTY_COMM_GRAPH_LOG,
  };
}

function noFollow(): void {}

/**
 * Registers a claim-free reader. See the local registry's equivalent. It is
 * also where those who watch the task learn of a manager they do not follow
 * yet: a surface makes one as it renders, when nobody may be told, and reads it
 * from here once it is on screen.
 */
export function observeCommGraphCloudSubscription(
  epicId: string,
  observer: object,
): CommGraphCloudSubscriptionManager {
  const manager = getCommGraphCloudSubscriptionManager(epicId);
  entriesByEpicId.get(epicId)?.observers.add(observer);
  for (const follow of watchersByEpicId.get(epicId) ?? []) follow(manager);
  return manager;
}

/** Drops a reader, disposing the entry when it was ONLY ever watched. */
export function releaseCommGraphCloudObserver(
  epicId: string,
  observer: object,
): void {
  const entry = entriesByEpicId.get(epicId);
  if (entry === undefined) return;
  entry.observers.delete(observer);
  if (entry.observers.size > 0) return;
  if (entry.openersByClaim.size > 0) return;
  if (detachedEpicIds.includes(epicId)) return;
  pendingEvictionsByEpicId.delete(epicId);
  entry.manager.dispose();
  entriesByEpicId.delete(epicId);
}

export function acquireCommGraphCloudSubscription(
  epicId: string,
  claim: CommGraphCloudSubscriptionClaim,
  opener: CommGraphCloudSubscriptionOpener,
  relayHostIds: ReadonlyArray<string>,
): void {
  const entry = entriesByEpicId.get(epicId);
  if (entry === undefined) return;
  pendingEvictionsByEpicId.delete(epicId);
  const detachedIndex = detachedEpicIds.indexOf(epicId);
  if (detachedIndex >= 0) detachedEpicIds.splice(detachedIndex, 1);
  entry.openersByClaim.set(claim, opener);
  entry.manager.setRelayHostIds(relayHostIds);
  entry.manager.attach();
}

export function releaseCommGraphCloudSubscription(
  epicId: string,
  claim: CommGraphCloudSubscriptionClaim,
): void {
  const entry = entriesByEpicId.get(epicId);
  if (entry === undefined) return;
  entry.openersByClaim.delete(claim);
  if (entry.openersByClaim.size > 0) {
    const orphaned = Array.from(entry.claimByRelayHostId.entries()).flatMap(
      ([hostId, owner]) => (owner === claim ? [hostId] : []),
    );
    for (const hostId of orphaned) entry.claimByRelayHostId.delete(hostId);
    entry.manager.redialHosts(orphaned);
    return;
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
        evicted.openersByClaim.size > 0 ||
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
  for (const entry of entriesByEpicId.values()) entry.manager.dispose();
  entriesByEpicId.clear();
  detachedEpicIds.length = 0;
  pendingEvictionsByEpicId.clear();
  knownDirectory = undefined;
}
