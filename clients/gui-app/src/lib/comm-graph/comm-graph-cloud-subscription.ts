import {
  graphFeedRules,
  graphReplayAfterLoss,
  type GraphFeedReplay,
} from "@/lib/comm-graph/comm-graph-feed-state";
import {
  COMM_GRAPH_ARRIVAL_MS,
  CommGraphComposer,
  personGraphFeedState,
  type ComposedGraph,
  type CommGraphDrawnArm,
} from "@/lib/comm-graph/comm-graph-composition";
import {
  CommGraphPagedArmSet,
  type GraphArmDirectory,
} from "@/lib/comm-graph/comm-graph-paged-arms";
import {
  COMM_GRAPH_PICTURE_AHEAD,
  COMM_GRAPH_PICTURE_BEHIND,
} from "@/lib/comm-graph/comm-graph-picture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import {
  compareCommGraphEvents,
  EMPTY_COMM_GRAPH_SNAPSHOT,
  commGraphArrival,
  type CommGraphArrival,
  type CommGraphEvent,
  type CommGraphHostStatus,
  type CommGraphSnapshot,
} from "@/lib/comm-graph/comm-graph-events";
import {
  CommGraphCloudRelay,
  sameOrderedHostIds,
  type CommGraphRelayReconciliation,
  type CommGraphRelayTurn,
} from "@/lib/comm-graph/comm-graph-cloud-relay";
import { hasReclassifiedCommGraphSupplier } from "@/lib/comm-graph/comm-graph-feed";
import {
  commGraphEventKey,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import {
  placeOfStretchRow,
  sameStretchPicture,
  stretchIndexAt,
  withDeletedBelow,
  type HeldStretch,
  type StretchRead,
  type StretchRow,
  type StretchSide,
} from "@/lib/comm-graph/held-stretch";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";
import {
  HeldStretchReader,
  type StretchPosition,
} from "@/lib/comm-graph/held-stretch-reader";

/**
 * What a cloud stream reports: its host's status, or `denied`, the cloud's
 * refusal of the task to whom the host asks for (`isPersonCommGraphFeed`).
 */
export type CommGraphCloudStreamStatus =
  | CommGraphHostStatus
  | "denied"
  | "held"
  | "continued";

export interface CommGraphCloudSubscriptionHandlers {
  readonly onAvailability: (availability: "available") => void;
  readonly onSnapshot: (
    events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    headVersion: number,
    frontier: number | null,
  ) => void;
  readonly onEvent: (event: HostCommunicationGraphCloudFeedEvent) => void;
  readonly onCaughtUp: (
    cursor: HostCommunicationGraphCloudFeedCursor | null,
    headVersion: number,
  ) => void;
  readonly onStatus: (status: CommGraphCloudStreamStatus) => void;
}

export interface CommGraphCloudSubscriptionRequest {
  readonly hostId: string;
  readonly epicId: string;
  /** Read at every physical wire subscribe so reconnect resumes from applied state. */
  readonly readSinceCursor: () => HostCommunicationGraphCloudFeedCursor | null;
  readonly handlers: CommGraphCloudSubscriptionHandlers;
}

export interface CommGraphCloudSubscriptionHandle {
  readonly close: () => void;
}

export type CommGraphCloudSubscriptionOpener = (
  request: CommGraphCloudSubscriptionRequest,
) => CommGraphCloudSubscriptionHandle;

export type CommGraphCloudPageReader = (
  hostId: string,
  read: StretchRead,
  signal: AbortSignal,
) => Promise<StretchPageAnswer>;

export interface CommGraphCloudWindow {
  readonly asked: CommGraphTimeCursor | null;
  readonly stretch: HeldStretch;
}

export interface PublishedGraph {
  readonly snapshot: CommGraphSnapshot;
  readonly window: CommGraphCloudWindow | null;
  readonly asked: CommGraphTimeCursor | null;
  readonly settled: boolean;
  readonly awaitingReplay: boolean;
  readonly feedScope: object | null;
  readonly readScope: object | null;
  readonly supplied: boolean;
  readonly pendingEdges: HeldStretchReader["requestedEdges"] | null;
  /** The person's feed has deleted every row of a lower version. */
  readonly deletedBelow: number;
  readonly relayHostId: string | null;
  readonly relayStatus: CommGraphHostStatus;
  readonly exhausted: boolean;
  readonly unsupported: boolean;
}

const EMPTY_PUBLISHED_CLOUD_GRAPH: PublishedGraph = {
  snapshot: EMPTY_COMM_GRAPH_SNAPSHOT,
  window: null,
  asked: null,
  settled: false,
  awaitingReplay: false,
  feedScope: null,
  readScope: null,
  supplied: false,
  pendingEdges: null,
  deletedBelow: Number.NEGATIVE_INFINITY,
  relayHostId: null,
  relayStatus: "connecting",
  exhausted: false,
  unsupported: false,
};

interface PagedHistory {
  readonly reader: HeldStretchReader;
  window: CommGraphCloudWindow | null;
  requested: CommGraphTimeCursor | null;
  toward: StretchSide | null;
}

/** Told of rows as they arrive, or `null` where some went by untold. */
export type CommGraphRowWatcher = (
  rows: ReadonlyArray<StretchRow> | null,
) => void;

export interface CommGraphCloudPorts {
  readonly open: CommGraphCloudSubscriptionOpener;
  readonly read: CommGraphCloudPageReader;
  readonly isKnownChat: (chatId: string) => boolean;
}

interface CommGraphCompositionClaim {
  readonly directory: GraphArmDirectory | null;
  readonly allowedEnvironmentIds: ReadonlyArray<string>;
  readonly armsPending: boolean;
  readonly armsDiscoveryFailed: boolean;
  readonly authorized: boolean;
  readonly unavailable: boolean;
}

/**
 * One retained cloud-authoritative feed per epic. Relay hosts are transport
 * choices only: changing one never changes the graph authority, event set, or
 * compound cursor.
 */
export class CommGraphCloudSubscriptionManager {
  private readonly epicId: string;
  private readonly ports: CommGraphCloudPorts;
  private readonly onRowsPruned: (rowKeys: ReadonlySet<string>) => void;
  private readonly listeners = new Set<() => void>();
  private readonly rowWatchers = new Set<CommGraphRowWatcher>();
  private readonly relay: CommGraphCloudRelay;
  /** Every host whose agents this epic projects. The cloud feed is shared
   * across them, so its state must not be shown only on the transport relay. */
  private originHostIds: ReadonlyArray<string> = [];
  /** The hosts that what is held was read through. */
  private readonly readThrough = new Map<string, string>();
  private publishedRelayStatus: CommGraphHostStatus = "connecting";
  private cursor: HostCommunicationGraphCloudFeedCursor | null = null;
  private historyBoundary: number | null = null;
  private historyBoundaryInitialized = false;
  private replay: GraphFeedReplay = "opening";
  private feed: string | null = null;
  private readScope = {};
  private deletedBelow = Number.NEGATIVE_INFINITY;
  private paging: PagedHistory;
  private events: ReadonlyArray<CommGraphEvent> = [];
  private lastArrival: CommGraphArrival | null = null;
  private readonly composer = new CommGraphComposer();
  private readonly arms: CommGraphPagedArmSet;
  private compositionClaim: CommGraphCompositionClaim | null = null;
  private pulseTimer: number | null = null;
  private readonly dataCommitWindowMs: number;
  private dataCommitTimer: number | null = null;
  /** When the snapshot was last published, by any path. */
  private lastCommitAt = Number.NEGATIVE_INFINITY;
  private disposed = false;
  private snapshot: CommGraphSnapshot = EMPTY_COMM_GRAPH_SNAPSHOT;
  private publishedGraph = EMPTY_PUBLISHED_CLOUD_GRAPH;

  /**
   * `dataCommitWindowMs` is how long rows arriving on the heels of a publish
   * are held before the next one - see `requestDataCommit`. Zero publishes
   * every frame as it is applied.
   */
  constructor(
    epicId: string,
    ports: CommGraphCloudPorts,
    onRowsPruned: (rowKeys: ReadonlySet<string>) => void,
    dataCommitWindowMs: number,
  ) {
    this.epicId = epicId;
    this.ports = ports;
    this.onRowsPruned = onRowsPruned;
    this.dataCommitWindowMs = dataCommitWindowMs;
    this.paging = this.pagedHistory(null, null);
    this.arms = new CommGraphPagedArmSet(epicId, {
      isKnownChat: ports.isKnownChat,
      onChange: (immediate) => {
        if (immediate) this.commit();
        else this.requestDataCommit();
      },
      onRows: (environmentId, rows) => {
        if (
          rows === null ||
          this.composer.snapshot.picture?.arms.some(
            (arm) => arm.environmentId === environmentId,
          )
        ) {
          this.tellRows(rows);
        }
      },
    });
    this.relay = new CommGraphCloudRelay(
      epicId,
      (turn) => this.openPageTurn(turn),
      () => this.commit(),
      () => this.loseTail(),
    );
  }

  seek(position: CommGraphTimeCursor | null, toward: StretchSide | null): void {
    const paging = this.paging;
    if (this.disposed) return;
    if (paging.requested === position && paging.toward === toward) return;
    paging.requested = position;
    paging.toward = toward;
    const place = stretchPosition(position);
    paging.reader.ask(place, toward);
    this.arms.ask(place, toward);
    this.commit();
  }

  getPublishedGraph(): PublishedGraph {
    return this.publishedGraph;
  }

  getComposedGraph(): ComposedGraph {
    return this.composer.snapshot;
  }

  get composeRecovery() {
    return this.composer.missingPlace;
  }

  private readonly graphClaims = new Set<object>();

  releaseCompositionSources(claim: object): void {
    if (!this.graphClaims.delete(claim) || this.graphClaims.size !== 0) return;
    this.clearPulseTimer();
    this.arms.release();
    this.compositionClaim = null;
    this.composer.releaseSources(this.publishedGraph);
    this.notifyListeners();
  }

  setCompositionSources(
    claim: object,
    claimInputs: CommGraphCompositionClaim,
  ): void {
    if (this.disposed) return;
    this.graphClaims.add(claim);
    this.compositionClaim = claimInputs;
    const { directory, authorized, armsPending, armsDiscoveryFailed } =
      claimInputs;
    if (directory !== null && authorized) this.arms.reconcile(directory);
    else if (!authorized || (!armsPending && !armsDiscoveryFailed))
      this.arms.release();
    else this.arms.prune(claimInputs.allowedEnvironmentIds);
    const previous = this.composer.snapshot;
    const recovery = this.composer.missingPlace;
    this.publishComposition();
    if (
      this.composer.snapshot !== previous ||
      this.composer.missingPlace !== recovery
    ) {
      this.notifyListeners();
    }
  }

  getReadScope(): object {
    return this.readScope;
  }

  /** `null` until the feed has a place to go on from. */
  get appliedThrough(): HostCommunicationGraphCloudFeedCursor | null {
    return this.paging.reader.appliedThrough;
  }

  get drawnArms(): ReadonlyArray<CommGraphDrawnArm> {
    return (this.composer.snapshot.picture?.arms ?? []).map(
      ({ environmentId, lifetime }) => ({
        environmentId,
        lifetime,
        ...this.arms.readInfo(environmentId, lifetime),
      }),
    );
  }

  /**
   * Follows every row the person's feed and the drawn arms bring, whatever time
   * it is from and whether the graph holds it.
   */
  watchRows(watcher: CommGraphRowWatcher): () => void {
    this.rowWatchers.add(watcher);
    return () => {
      this.rowWatchers.delete(watcher);
    };
  }

  private tellRows(rows: ReadonlyArray<StretchRow> | null): void {
    for (const watcher of Array.from(this.rowWatchers)) watcher(rows);
  }

  retry(): void {
    const claim = this.compositionClaim;
    const person = personGraphFeedState(
      this.publishedGraph,
      claim?.authorized ?? true,
      claim?.unavailable ?? false,
    );
    this.arms.retry();
    if (graphFeedRules[person].retry) this.relay.retry();
    else this.commit();
  }

  private pagedHistory(
    requested: CommGraphTimeCursor | null,
    toward: StretchSide | null,
  ): PagedHistory {
    return {
      reader: new HeldStretchReader(
        stretchPosition(requested),
        {
          behind: COMM_GRAPH_PICTURE_BEHIND,
          ahead: COMM_GRAPH_PICTURE_AHEAD,
          isKnownChat: this.ports.isKnownChat,
        },
        () => this.commit(),
      ),
      window: null,
      requested,
      toward,
    };
  }

  setRelayHostIds(hostIds: ReadonlyArray<string>): void {
    if (this.disposed) return;
    this.relay.setRelayHostIds(hostIds);
  }

  /**
   * A host this was read through that turns out to be a team's may have brought
   * the team's feed. All is then read again, where there is a pool to read it.
   */
  reconcileRelays(reconciliation: CommGraphRelayReconciliation): void {
    if (this.disposed) return;
    const wasAttached = this.isAttached();
    const startsOver =
      reconciliation.hostIds.includes(POOL_HOST_ID) &&
      hasReclassifiedCommGraphSupplier(this.readThrough, reconciliation.feeds);
    if (startsOver) {
      this.resetFeed();
      this.detach();
    }
    this.relay.reconcileRelays(reconciliation);
    if (startsOver && wasAttached) this.attach();
  }

  refreshKnownChats(
    mayHaveChanged: ((chatId: string) => boolean) | null,
  ): void {
    if (!this.isAttached() || this.disposed) return;
    this.paging.reader.refreshKnownChats(mayHaveChanged);
    this.arms.refreshKnownChats(mayHaveChanged);
  }

  setOriginHostIds(hostIds: ReadonlyArray<string>): void {
    if (this.disposed) return;
    const next = Array.from(new Set(hostIds));
    if (sameOrderedHostIds(next, this.originHostIds)) return;
    this.originHostIds = next;
    this.commit();
  }

  attach(): void {
    if (this.disposed) return;
    this.relay.attach();
  }

  detach(): void {
    if (!this.relay.isAttached()) return;
    this.relay.detach();
    // A later attach opens a new stream whose first snapshot is backlog learned
    // while this surface was absent. Retain rows/cursor, but start a fresh
    // arrival boundary so that backlog cannot pulse as live activity.
    this.historyBoundary = null;
    this.historyBoundaryInitialized = false;
    this.lastArrival = null;
    this.commit();
  }

  redialHosts(hostIds: ReadonlyArray<string>): void {
    this.relay.redialHosts(hostIds);
  }

  getSnapshot(): CommGraphSnapshot {
    return this.snapshot;
  }

  /** See `CommGraphSubscriptionManager.isAttached`. */
  isAttached(): boolean {
    return this.relay.isAttached();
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
    this.detach();
    // `detach` publishes, which also cancels a pending data commit - but only
    // when there was something attached to detach.
    this.clearDataCommitTimer();
    this.clearPulseTimer();
    this.graphClaims.clear();
    this.arms.release();
    this.compositionClaim = null;
    this.composer.releaseSources(this.publishedGraph);
    this.listeners.clear();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /** One relay's stream of the feed, from the last row applied. */
  private openStream(
    turn: CommGraphRelayTurn,
    isCurrent: () => boolean,
    from: HostCommunicationGraphCloudFeedCursor,
  ): CommGraphCloudSubscriptionHandle {
    return this.ports.open({
      hostId: turn.hostId,
      epicId: this.epicId,
      readSinceCursor: () => (isCurrent() ? (this.cursor ?? from) : from),
      handlers: {
        onAvailability: () => {
          if (!isCurrent()) return;
          this.commit();
        },
        onSnapshot: (events, headVersion, frontier) => {
          if (!isCurrent()) return;
          this.apply(turn, events, headVersion, frontier);
        },
        onEvent: (event) => {
          if (!isCurrent()) return;
          this.apply(turn, [event], null, null);
        },
        onCaughtUp: (cursor, headVersion) => {
          if (!isCurrent()) return;
          this.applyCaughtUp(turn, cursor, headVersion);
        },
        onStatus: (status) => {
          if (!isCurrent()) return;
          this.applyStatus(turn, status);
        },
      },
    });
  }

  private resetFeed(): void {
    this.readThrough.clear();
    this.events = [];
    this.lastArrival = null;
    this.cursor = null;
    this.historyBoundary = null;
    this.historyBoundaryInitialized = false;
    this.replay = "opening";
    this.feed = null;
    this.readScope = {};
    this.deletedBelow = Number.NEGATIVE_INFINITY;
    const paging = this.paging;
    paging.reader.endTurn();
    this.paging = this.pagedHistory(paging.requested, paging.toward);
  }

  private openPageTurn(
    turn: CommGraphRelayTurn,
  ): CommGraphCloudSubscriptionHandle {
    if (this.feed !== null && this.feed !== turn.feed) this.resetFeed();
    this.feed = turn.feed;
    const { reader } = this.paging;
    let stream: CommGraphCloudSubscriptionHandle | null = null;
    let generation = 0;
    const fail = (error: unknown): void => {
      const unsupported =
        error instanceof HostRpcError && isUnservedMethodCode(error.code);
      this.applyStatus(turn, unsupported ? "unsupported" : "unreachable");
    };
    const endTurn = reader.beginTurn({
      read: (request, signal) => this.ports.read(turn.hostId, request, signal),
      onPageAccepted: () => {
        if (turn.isCurrent()) this.readThrough.set(turn.hostId, turn.feed);
      },
      follow: () => {
        const cursor = reader.liveCursor;
        if (cursor === null || !turn.isCurrent()) return;
        const opened = ++generation;
        const isCurrent = (): boolean =>
          turn.isCurrent() && generation === opened;
        if (stream !== null) {
          this.loseTail();
          stream.close();
          stream = null;
        }
        const skips =
          this.cursor !== null && isCursorAfter(cursor, this.cursor);
        this.cursor = cursor;
        if (skips) this.tellRows(null);
        this.historyBoundary = null;
        this.historyBoundaryInitialized = false;
        try {
          const handle = this.openStream(turn, isCurrent, cursor);
          if (isCurrent()) stream = handle;
          else handle.close();
        } catch (error) {
          fail(error);
        }
      },
      onReadFailed: fail,
    });
    return {
      close: () => {
        endTurn();
        stream?.close();
      },
    };
  }

  /** Snapshot and incremental frames share this cursor-aware apply path. */
  private apply(
    turn: CommGraphRelayTurn,
    wireEvents: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    headVersion: number | null,
    frontier: number | null,
  ): void {
    const pruned = frontier !== null && this.prune(turn, frontier);
    const accepted: StretchRow[] = [];
    for (const wireEvent of wireEvents) {
      if (!this.accept(wireEvent)) continue;
      const row: StretchRow = {
        ...normalizeCloudEvent(wireEvent),
        eventId: wireEvent.eventId,
        ingestVersion: wireEvent.ingestVersion,
        environmentId: null,
        peerEnd: undefined,
      };
      accepted.push(row);
    }
    if (headVersion !== null && !this.historyBoundaryInitialized) {
      this.historyBoundary = headVersion;
      this.historyBoundaryInitialized = true;
    }
    if (accepted.length > 0) {
      this.readThrough.set(turn.hostId, turn.feed);
      this.paging.reader.takeRows(accepted, this.cursor);
      this.tellRows(accepted);
      const { stretch } = this.paging.reader;
      for (const row of accepted) {
        const index = stretchIndexAt(stretch, placeOfStretchRow(row));
        if (stretch.rows[index]?.eventId === row.eventId) this.noteArrival(row);
      }
    }
    // A PRUNE PUBLISHES NOW. `onRowsPruned` has already reset the open rows in
    // their store, synchronously, and that store renders in this same task.
    // Holding the snapshot for the window would render that reset against the
    // rows it was reset FOR, still listed until the timer fired. A frontier
    // moves rarely, so publishing it at once costs the window nothing.
    if (pruned) {
      this.commit();
      return;
    }
    if (accepted.length > 0 || headVersion !== null) {
      this.requestDataCommit();
    }
  }

  private prune(turn: CommGraphRelayTurn, frontier: number): boolean {
    const prunedRowKeys = new Set<string>();
    this.events = this.events.filter((event) => {
      if ((event.ingestVersion ?? 0) >= frontier) return true;
      prunedRowKeys.add(commGraphEventKey(event));
      return false;
    });
    if (
      this.lastArrival !== null &&
      (this.lastArrival.event.ingestVersion ?? 0) < frontier
    ) {
      this.lastArrival = null;
    }
    const paging = this.paging;
    const advanced = paging.reader.deleteBelow(frontier);
    if (advanced) {
      this.deletedBelow = frontier;
      this.readScope = {};
      this.readThrough.set(turn.hostId, turn.feed);
    }
    if (paging.window !== null) {
      const { asked, stretch } = paging.window;
      const pruned = withDeletedBelow(stretch, frontier);
      if (pruned !== stretch) paging.window = { asked, stretch: pruned };
    }
    this.onRowsPruned(prunedRowKeys);
    return advanced || prunedRowKeys.size > 0;
  }

  private accept(event: HostCommunicationGraphCloudFeedEvent): boolean {
    if (this.cursor !== null) {
      if (event.ingestVersion < this.cursor.ingestVersion) return false;
      if (
        event.ingestVersion === this.cursor.ingestVersion &&
        event.eventId <= this.cursor.eventId
      ) {
        return false;
      }
    }
    this.cursor = {
      ingestVersion: event.ingestVersion,
      eventId: event.eventId,
    };
    return true;
  }

  private applyCaughtUp(
    turn: CommGraphRelayTurn,
    cursor: HostCommunicationGraphCloudFeedCursor | null,
    headVersion: number,
  ): void {
    if (cursor !== null && isCursorAfter(cursor, this.cursor)) {
      this.cursor = cursor;
      this.readThrough.set(turn.hostId, turn.feed);
    }
    this.paging.reader.caughtUp(this.cursor, headVersion);
    const boundary = this.historyBoundary;
    if (this.historyBoundaryInitialized && headVersion >= (boundary ?? 0)) {
      this.replay = "caught-up";
    }
    this.commit();
  }

  private noteArrival(row: CommGraphEvent): void {
    if (!this.historyBoundaryInitialized) return;
    if (row.historicalUpload === true) return;
    if (
      this.historyBoundary !== null &&
      (row.ingestVersion ?? 0) <= this.historyBoundary
    ) {
      return;
    }
    if (
      this.lastArrival !== null &&
      compareCommGraphEvents(row, this.lastArrival.event) <= 0
    ) {
      return;
    }
    this.lastArrival = commGraphArrival(row);
  }

  private loseTail(): void {
    this.replay = graphReplayAfterLoss(this.readThrough.size > 0);
  }

  private applyStatus(
    turn: CommGraphRelayTurn,
    report: CommGraphCloudStreamStatus,
  ): void {
    const status = commGraphRelayStatus(report);
    const previous = this.replay;
    if (
      report === "reconnecting" ||
      status === "unreachable" ||
      status === "unsupported"
    ) {
      this.loseTail();
    }
    // A hold can expire with the same reconnecting label but a lost tail.
    // Otherwise repeated statuses, including the live signal before each
    // frame, do not bypass the data commit interval.
    if (
      this.replay === previous &&
      status === this.relay.getRelayStatus() &&
      this.publishedStatusIs(status)
    ) {
      return;
    }
    turn.report(status);
    // A replacement may be waiting for its first callback. Stop playback now.
    if (this.replay === "replaying" && !this.publishedGraph.awaitingReplay)
      this.commit();
  }

  /** The hosts the feed's status is reported on - see `originHostIds`. */
  private statusHostIds(): ReadonlyArray<string> {
    const relayHostId = this.relay.getRelayHostId();
    if (this.originHostIds.length === 0 && relayHostId !== null) {
      return [relayHostId];
    }
    return this.originHostIds;
  }

  /** Whether `status` is already published, for the feed and on these hosts. */
  private publishedStatusIs(status: CommGraphHostStatus): boolean {
    const expected = this.statusHostIds();
    const published = this.snapshot.hosts;
    return (
      this.publishedRelayStatus === status &&
      published.length === expected.length &&
      published.every(
        (host, index) =>
          host.hostId === expected[index] && host.status === status,
      )
    );
  }

  /**
   * Publishes applied rows, at most once per window.
   *
   * ROWS ARE APPLIED AS THEY ARRIVE AND PUBLISHED IN BATCHES. An epic's history
   * arrives as hundreds of frames a second, each in a task of its own, and a
   * publish is a render of everything that reads the feed. Publishing per
   * frame made a few thousand rows cost a few thousand renders of a graph
   * that grew by one row each time.
   *
   * LEADING EDGE, THEN A TRAILING ONE. A frame that arrives after a quiet
   * window publishes immediately, so a lone live row lands as it always did.
   * Frames that follow inside the window are applied and wait for one timer,
   * which publishes all of them together. A burst of any size is therefore two
   * publishes, and what is published is always the merged log in order.
   *
   * ONLY THIS PATH WAITS. Status, availability, the relay directory, caught-up,
   * detach and a frame that prunes rows publish as they happen (`commit`):
   * they are rare, and what reads them - the feed-health dot, the resume
   * cursor, the open rows a prune resets - reads them in the same tick.
   * Such a publish carries every row applied so far, so it also retires the
   * timer.
   *
   * WHAT A BATCH COSTS: `lastArrival` holds the newest arrival only, so live
   * rows that land inside one window pulse once between them, where each used
   * to pulse on its own. That is accepted. Letting an arrival skip the window
   * would bring back a publish per row for the one case that most needs
   * batching, because a backlog that overflows the first snapshot is delivered
   * as arrivals.
   */
  private requestDataCommit(): void {
    if (this.disposed) return;
    const sinceLastCommit = Date.now() - this.lastCommitAt;
    // A wall clock can be set back. A negative interval is not "inside the
    // window", and reading it as one would arm a timer for longer than the
    // window is.
    if (sinceLastCommit < 0 || sinceLastCommit >= this.dataCommitWindowMs) {
      this.commit();
      return;
    }
    if (this.dataCommitTimer !== null) return;
    this.dataCommitTimer = window.setTimeout(() => {
      this.dataCommitTimer = null;
      this.commit();
    }, this.dataCommitWindowMs - sinceLastCommit);
  }

  private clearDataCommitTimer(): void {
    if (this.dataCommitTimer === null) return;
    window.clearTimeout(this.dataCommitTimer);
    this.dataCommitTimer = null;
  }

  /** Publishes now. Everything but `apply` comes here directly. */
  private commit(): void {
    if (this.disposed) return;
    this.clearDataCommitTimer();
    this.lastCommitAt = Date.now();
    this.publishedRelayStatus = this.relay.getRelayStatus();
    const settled = this.paging.reader.isReady();
    if (settled) this.publishWindow();
    this.snapshot = {
      events: this.events,
      hosts: this.statusHostIds().map((hostId) => ({
        hostId,
        status: this.publishedRelayStatus,
        cursor: this.cursor?.ingestVersion ?? null,
        snapshotBoundary: this.historyBoundaryInitialized
          ? { highestId: this.historyBoundary }
          : null,
      })),
      initialHistoryCaughtUp: this.replay === "caught-up",
      lastArrival: this.lastArrival?.event ?? null,
    };
    this.publishedGraph = {
      snapshot: this.snapshot,
      window: this.paging.window,
      asked: this.paging.requested,
      settled,
      awaitingReplay: this.replay === "replaying",
      feedScope: this.paging.reader,
      readScope: this.readScope,
      supplied: this.readThrough.size > 0,
      pendingEdges:
        this.readThrough.size > 0 ? this.paging.reader.requestedEdges : null,
      deletedBelow: this.deletedBelow,
      relayHostId: this.relay.getRelayHostId(),
      relayStatus: this.publishedRelayStatus,
      exhausted: this.relay.isExhausted(),
      unsupported: this.relay.isUnsupported(),
    };
    this.publishComposition();
    this.notifyListeners();
  }

  private notifyListeners(): void {
    for (const listener of Array.from(this.listeners)) listener();
  }

  private clearPulseTimer(): void {
    if (this.pulseTimer === null) return;
    window.clearTimeout(this.pulseTimer);
    this.pulseTimer = null;
  }

  private publishComposition(): void {
    const claim = this.compositionClaim;
    if (claim === null) return;
    const previous = this.composer.snapshot.arrival;
    const now = Date.now();
    this.composer.publish(
      this.publishedGraph,
      { ...claim, arm: this.arms.readRanges() },
      this.lastArrival,
      now,
    );
    const { arrival } = this.composer.snapshot;
    if (arrival === previous && this.pulseTimer !== null) return;
    this.clearPulseTimer();
    if (arrival === null) return;
    this.pulseTimer = window.setTimeout(
      () => {
        this.pulseTimer = null;
        const before = this.composer.snapshot;
        this.publishComposition();
        if (this.composer.snapshot !== before) this.notifyListeners();
      },
      arrival.receivedAt + COMM_GRAPH_ARRIVAL_MS - now,
    );
  }

  private publishWindow(): void {
    const paging = this.paging;
    paging.reader.settle();
    const { requested, reader } = paging;
    const stretch = reader.stretch;
    if (
      paging.window === null ||
      paging.window.asked !== requested ||
      !sameStretchPicture(paging.window.stretch, stretch)
    ) {
      paging.window = { asked: requested, stretch };
    }
    this.events = paging.window.stretch.rows;
  }
}

function stretchPosition(cursor: CommGraphTimeCursor | null): StretchPosition {
  if (cursor === null) return { kind: "live" };
  if (cursor === COMM_GRAPH_FIRST_POSITION) return { kind: "first" };
  return {
    kind: "at",
    place: {
      capturedAt: cursor.timestamp,
      eventId: cursor.eventId ?? "ffffffff-ffff-7fff-bfff-ffffffffffff",
    },
  };
}

/** A cloud feed event as the graph's row; shared by every cloud source. */
export function normalizeCloudEvent(
  event: HostCommunicationGraphCloudFeedEvent,
): CommGraphEvent {
  return {
    id: event.originSequence,
    eventId: event.eventId,
    hostId: event.originHostId,
    ingestVersion: event.ingestVersion,
    historicalUpload: event.historicalUpload,
    kind: event.kind,
    timestamp: event.capturedAt,
    senderAgentId: event.senderAgentId,
    receiverAgentId: event.receiverAgentId,
    responseId: event.responseId,
    inReplyTo: event.inReplyTo,
    expectReply: event.expectReply,
    messageText: event.messageText,
    noticeReason: event.noticeReason,
    originKind: event.originKind,
    originChatId: event.originChatId,
    originRefId: event.originRefId,
    peerEpicId: event.peerEpicId,
  };
}

export function isCursorAfter(
  candidate: HostCommunicationGraphCloudFeedCursor,
  current: HostCommunicationGraphCloudFeedCursor | null,
): boolean {
  return (
    current === null ||
    candidate.ingestVersion > current.ingestVersion ||
    (candidate.ingestVersion === current.ingestVersion &&
      candidate.eventId > current.eventId)
  );
}

export function commGraphRelayStatus(
  report: CommGraphCloudStreamStatus,
): CommGraphHostStatus {
  switch (report) {
    case "held":
      return "reconnecting";
    case "continued":
      return "live";
    case "denied":
      return "unreachable";
    default:
      return report;
  }
}
