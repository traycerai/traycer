import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionOpener,
  type CommGraphFeedSnapshot,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  EMPTY_COMM_GRAPH_SNAPSHOT,
  type CommGraphEvent,
  type CommGraphHostState,
  type CommGraphSnapshot,
  UNDELIVERABLE_STATUSES,
} from "@/lib/comm-graph/comm-graph-events";
import {
  isPersonCommGraphFeed,
  PERSON_COMM_GRAPH_FEED,
} from "@/lib/comm-graph/comm-graph-feed";
import { commGraphEventKey } from "@/lib/comm-graph/comm-graph-timeline";

/** Who brings one feed's rows. */
export interface CommGraphFeedRelays {
  /** The computers to ask for them, first choice first. */
  readonly hostIds: ReadonlyArray<string>;
  /**
   * `arm` once the pool's environment arm has brought the feed's history, and
   * `none` once the pool has said that the viewer may not read it. In both the
   * rows its computers brought are not shown: they can include some that this
   * viewer may not see.
   */
  readonly source: "computers" | "arm" | "none";
}

/** What one look at the directory says of a task's feeds. */
export interface CommGraphFeedPlan {
  readonly feeds: ReadonlyMap<string, CommGraphFeedRelays>;
  /** The feed that each computer reads (`commGraphFeedsOf`). */
  readonly feedByHostId: ReadonlyMap<string, string>;
}

/** A plan, and what goes with it to the feeds. */
export interface CommGraphFeedsUpdate extends CommGraphFeedPlan {
  /** What each computer is dialed by. */
  readonly readinessKeys: ReadonlyMap<string, string>;
}

/** A task's feeds as published: what they show together, and each alone. */
interface CommGraphFeedsView {
  readonly snapshot: CommGraphSnapshot;
  readonly feeds: ReadonlyMap<string, CommGraphFeedSnapshot>;
}

const EMPTY_VIEW: CommGraphFeedsView = {
  snapshot: EMPTY_COMM_GRAPH_SNAPSHOT,
  feeds: new Map(),
};

const NO_RELAYS: CommGraphFeedRelays = { hostIds: [], source: "computers" };

/** What a computer shows while no feed can speak for it. */
const NOT_READ: Omit<CommGraphHostState, "hostId"> = {
  status: "connecting",
  cursor: null,
  snapshotBoundary: null,
};

/**
 * The cloud feeds of one task's messages, each with a manager of its own, shown
 * as one graph.
 *
 * Each feed numbers its messages for itself (`commGraphFeedsOf`), so a cursor of
 * one asks the wrong question of another. A computer that changes owners leaves
 * its feed's list, which closes what it has open there, and is asked for the other
 * feed from where that one stands.
 */
export class CommGraphCloudFeeds {
  private readonly epicId: string;
  private readonly opener: CommGraphCloudSubscriptionOpener;
  private readonly onRowsPruned: (rowKeys: ReadonlySet<string>) => void;
  private readonly dataCommitWindowMs: number;
  private readonly managers = new Map<
    string,
    CommGraphCloudSubscriptionManager
  >();
  private readonly listeners = new Set<() => void>();
  private plan: CommGraphFeedPlan = {
    feeds: new Map(),
    feedByHostId: new Map(),
  };
  /** Every computer whose agents the task projects. */
  private originHostIds: ReadonlyArray<string> = [];
  private view = EMPTY_VIEW;
  /** The lists that `view`'s rows were made from, in order. */
  private mergedFrom: ReadonlyArray<ReadonlyArray<CommGraphEvent>> = [];
  /** The newest arrival shown since the last attach. */
  private newestArrival: CommGraphEvent | null = null;
  private attached = false;
  private disposed = false;
  /** Above zero while an update is being installed, which publishes once. */
  private updating = 0;

  constructor(
    epicId: string,
    opener: CommGraphCloudSubscriptionOpener,
    onRowsPruned: (rowKeys: ReadonlySet<string>) => void,
    dataCommitWindowMs: number,
  ) {
    this.epicId = epicId;
    this.opener = opener;
    this.onRowsPruned = onRowsPruned;
    this.dataCommitWindowMs = dataCommitWindowMs;
  }

  /**
   * Installs which computers bring which feed. A feed that is not in the update
   * keeps its rows, with nobody to ask.
   */
  reconcile(update: CommGraphFeedsUpdate): void {
    this.update(() => {
      this.plan = update;
      for (const [feed, { hostIds }] of update.feeds) {
        if (hostIds.length > 0) this.managerOf(feed);
      }
      for (const [feed, manager] of this.managers) {
        const { hostIds } = this.relaysOf(feed);
        manager.reconcileRelays({
          hostIds,
          readinessKeys: new Map(
            hostIds.map((hostId) => [
              hostId,
              update.readinessKeys.get(hostId) ?? "",
            ]),
          ),
          feeds: update.feedByHostId,
        });
      }
    });
  }

  setOriginHostIds(hostIds: ReadonlyArray<string>): void {
    this.update(() => {
      this.originHostIds = Array.from(new Set(hostIds));
    });
  }

  attach(): void {
    if (this.disposed || this.attached) return;
    this.update(() => {
      this.attached = true;
      for (const manager of this.managers.values()) manager.attach();
    });
  }

  detach(): void {
    if (!this.attached) return;
    this.update(() => {
      this.attached = false;
      this.newestArrival = null;
      for (const manager of this.managers.values()) manager.detach();
    });
  }

  redialHosts(hostIds: ReadonlyArray<string>): void {
    this.update(() => {
      for (const manager of this.managers.values())
        manager.redialHosts(hostIds);
    });
  }

  /** Asks the computers of `feed` again, whatever they have said. */
  askAgain(feed: string): void {
    this.managers.get(feed)?.askAgain();
  }

  isAttached(): boolean {
    return this.attached;
  }

  /** Every feed's rows in one list, each message once. */
  getSnapshot(): CommGraphSnapshot {
    return this.view.snapshot;
  }

  /** What each feed that is shown says of itself, by feed. */
  getFeeds(): ReadonlyMap<string, CommGraphFeedSnapshot> {
    return this.view.feeds;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.attached = false;
    for (const manager of this.managers.values()) manager.dispose();
    this.listeners.clear();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /** Runs `change`, and publishes whatever it moved in one step. */
  private update(change: () => void): void {
    if (this.disposed) return;
    this.updating += 1;
    try {
      change();
    } finally {
      this.updating -= 1;
    }
    this.publish();
  }

  private relaysOf(feed: string): CommGraphFeedRelays {
    return this.plan.feeds.get(feed) ?? NO_RELAYS;
  }

  private managerOf(feed: string): CommGraphCloudSubscriptionManager {
    const existing = this.managers.get(feed);
    if (existing !== undefined) return existing;
    const manager = new CommGraphCloudSubscriptionManager(
      this.epicId,
      this.opener,
      (rowKeys) => this.onRowsPruned(this.heldByNoOther(manager, rowKeys)),
      {
        dataCommitWindowMs: this.dataCommitWindowMs,
        refusedForAll: !isPersonCommGraphFeed(feed),
      },
    );
    this.managers.set(feed, manager);
    manager.subscribe(() => this.publish());
    if (this.attached) manager.attach();
    return manager;
  }

  /** `rowKeys` without the rows that another shown feed still holds. */
  private heldByNoOther(
    manager: CommGraphCloudSubscriptionManager,
    rowKeys: ReadonlySet<string>,
  ): ReadonlySet<string> {
    const left = new Set(rowKeys);
    for (const [feed, other] of this.managers) {
      if (left.size === 0) break;
      if (other === manager || !this.isShown(feed)) continue;
      for (const event of other.getSnapshot().events) {
        left.delete(commGraphEventKey(event));
      }
    }
    return left;
  }

  private isShown(feed: string): boolean {
    return this.relaysOf(feed).source === "computers";
  }

  private publish(): void {
    if (this.disposed || this.updating > 0) return;
    const feeds = new Map<string, CommGraphFeedSnapshot>();
    for (const [feed, manager] of this.managers) {
      if (this.isShown(feed)) feeds.set(feed, manager.getSnapshot());
    }
    const next: CommGraphFeedsView = {
      feeds,
      snapshot: {
        events: this.mergedEvents(feeds),
        hosts: this.hostsOf(feeds),
        initialHistoryCaughtUp: this.isHistoryCaughtUp(feeds),
        lastArrival: this.lastArrivalOf(feeds),
      },
    };
    // The directory says the same thing again and again.
    if (isSameView(next, this.view)) return;
    this.view = next;
    for (const listener of Array.from(this.listeners)) listener();
  }

  /** The rows of every feed in display order, each message once. */
  private mergedEvents(
    feeds: ReadonlyMap<string, CommGraphFeedSnapshot>,
  ): ReadonlyArray<CommGraphEvent> {
    const lists = Array.from(feeds.values(), ({ events }) => events).filter(
      (events) => events.length > 0,
    );
    const before = this.mergedFrom;
    if (
      lists.length === before.length &&
      lists.every((events, index) => events === before[index])
    ) {
      return this.view.snapshot.events;
    }
    this.mergedFrom = lists;
    return mergedRows(lists);
  }

  /** One feed is in, and no other is on its way. */
  private isHistoryCaughtUp(
    feeds: ReadonlyMap<string, CommGraphFeedSnapshot>,
  ): boolean {
    let isOneIn = false;
    for (const [feed, state] of feeds) {
      if (state.historyCaughtUp) isOneIn = true;
      else if (
        this.isRead(feed, state) &&
        !UNDELIVERABLE_STATUSES.has(state.status)
      ) {
        return false;
      }
    }
    return isOneIn;
  }

  /**
   * The newest arrival of any feed. One that goes with its feed is not followed
   * by an older one of another, which would read as having just happened.
   */
  private lastArrivalOf(
    feeds: ReadonlyMap<string, CommGraphFeedSnapshot>,
  ): CommGraphEvent | null {
    let newest: CommGraphEvent | null = null;
    for (const { lastArrival } of feeds.values()) {
      if (lastArrival === null) continue;
      if (newest === null || compareCommGraphEvents(lastArrival, newest) > 0) {
        newest = lastArrival;
      }
    }
    if (newest === null) return null;
    if (
      this.newestArrival !== null &&
      compareCommGraphEvents(newest, this.newestArrival) < 0
    ) {
      return null;
    }
    this.newestArrival = newest;
    return newest;
  }

  /**
   * Whether any computer is asked for the feed. One that was refused with no
   * rows held is a feed the task is not in, and says nothing of any computer.
   */
  private isRead(feed: string, state: CommGraphFeedSnapshot): boolean {
    return (
      this.relaysOf(feed).hostIds.length > 0 &&
      (!state.refused || state.events.length > 0)
    );
  }

  /**
   * Each computer of the task with the status of the feed it reads, or of the
   * person's own while its feed is not known or not read. A task with no known
   * computers reports on whichever relay it.
   */
  private hostsOf(
    feeds: ReadonlyMap<string, CommGraphFeedSnapshot>,
  ): ReadonlyArray<CommGraphHostState> {
    const read = new Map(
      Array.from(feeds).filter(([feed, state]) => this.isRead(feed, state)),
    );
    if (this.originHostIds.length === 0) {
      return Array.from(read.values()).flatMap((state) =>
        state.relayHostId === null
          ? []
          : [{ hostId: state.relayHostId, ...hostStateOf(state) }],
      );
    }
    const fallback =
      read.get(PERSON_COMM_GRAPH_FEED) ??
      Array.from(read.values()).at(0) ??
      Array.from(feeds.values()).at(0);
    return this.originHostIds.map((hostId) => {
      const feed = this.plan.feedByHostId.get(hostId);
      const state =
        (feed === undefined ? undefined : read.get(feed)) ?? fallback;
      return {
        hostId,
        ...(state === undefined ? NOT_READ : hostStateOf(state)),
      };
    });
  }
}

/** While only one of `lists` has rows, it is that list itself. */
function mergedRows(
  lists: ReadonlyArray<ReadonlyArray<CommGraphEvent>>,
): ReadonlyArray<CommGraphEvent> {
  if (lists.length < 2) return lists.at(0) ?? [];
  const byKey = new Map<string, CommGraphEvent>();
  for (const event of lists.flat()) {
    const key = commGraphEventKey(event);
    if (!byKey.has(key)) byKey.set(key, event);
  }
  return Array.from(byKey.values()).sort(compareCommGraphEvents);
}

function isSameView(
  { feeds, snapshot }: CommGraphFeedsView,
  before: CommGraphFeedsView,
): boolean {
  const { hosts } = before.snapshot;
  return (
    feeds.size === before.feeds.size &&
    Array.from(feeds).every(
      ([feed, state]) => before.feeds.get(feed) === state,
    ) &&
    snapshot.events === before.snapshot.events &&
    snapshot.lastArrival === before.snapshot.lastArrival &&
    snapshot.initialHistoryCaughtUp ===
      before.snapshot.initialHistoryCaughtUp &&
    snapshot.hosts.length === hosts.length &&
    snapshot.hosts.every(
      (host, index) =>
        host.hostId === hosts[index].hostId &&
        host.status === hosts[index].status &&
        host.cursor === hosts[index].cursor &&
        host.snapshotBoundary === hosts[index].snapshotBoundary,
    )
  );
}

function hostStateOf({
  status,
  cursor,
  snapshotBoundary,
}: CommGraphFeedSnapshot): Omit<CommGraphHostState, "hostId"> {
  return { status, cursor, snapshotBoundary };
}
