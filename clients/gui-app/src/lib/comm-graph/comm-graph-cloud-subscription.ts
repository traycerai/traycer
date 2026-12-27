import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import {
  compareCommGraphEvents,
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
import {
  commGraphFeedOf,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";
import {
  EMPTY_COMM_GRAPH_LOG,
  commGraphFeedOfRow,
  isCommGraphCursorAfter,
  withCommGraphDeletion,
  withCommGraphProgress,
  type CommGraphCloudLog,
} from "@/lib/comm-graph/comm-graph-feed-evidence";
import { commGraphEventKey } from "@/lib/comm-graph/comm-graph-timeline";

export type CommGraphCloudAvailability =
  | "pending"
  | "available"
  | "unsupported";

/**
 * What a cloud stream reports: its host's status, or `denied`, the cloud's
 * refusal of the task to whom the host asks for (`isPersonCommGraphFeed`).
 */
export type CommGraphCloudStreamStatus = CommGraphHostStatus | "denied";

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

/** Rows as one frame brings them, and what else a snapshot frame says. */
interface CloudRowsFrame {
  readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
  readonly headVersion: number | null;
  readonly frontier: number | null;
}

export type CommGraphCloudSubscriptionOpener = (
  request: CommGraphCloudSubscriptionRequest,
) => CommGraphCloudSubscriptionHandle;

/**
 * One retained cloud-authoritative feed per epic. Relay hosts are transport
 * choices only: changing one never changes the graph authority, event set, or
 * compound cursor.
 */
export class CommGraphCloudSubscriptionManager {
  private readonly epicId: string;
  private readonly opener: CommGraphCloudSubscriptionOpener;
  private readonly onRowsPruned: (rowKeys: ReadonlySet<string>) => void;
  private readonly listeners = new Set<() => void>();
  private readonly relay: CommGraphCloudRelay;
  /** Every host whose agents this epic projects. The cloud feed is shared
   * across them, so its state must not be shown only on the transport relay. */
  private originHostIds: ReadonlyArray<string> = [];
  private publishedRelayStatus: CommGraphHostStatus = "connecting";
  private cursor: HostCommunicationGraphCloudFeedCursor | null = null;
  private historyBoundary: number | null = null;
  private historyBoundaryInitialized = false;
  private historyCaughtUp = false;
  private historyRead = false;
  private directory: CommGraphDirectory = undefined;
  /**
   * The feed that the frames of the turn there is are read from, `null` when that
   * was not known as it began.
   */
  private turnFeed: string | null = null;
  private evidence = EMPTY_COMM_GRAPH_LOG.evidence;
  private log = EMPTY_COMM_GRAPH_LOG;
  private availability: CommGraphCloudAvailability = "pending";
  /** The rows that the frames in `evidence` brought. */
  private events: CommGraphEvent[] = [];
  /** See `CommGraphCloudLog`. Those that have come again go as it publishes. */
  private standIns: ReadonlyArray<CommGraphEvent> = [];
  private lastArrival: CommGraphEvent | null = null;
  private readonly dataCommitWindowMs: number;
  private dataCommitTimer: number | null = null;
  /** When the snapshot was last published, by any path. */
  private lastCommitAt = Number.NEGATIVE_INFINITY;
  private disposed = false;
  private snapshot: CommGraphSnapshot = {
    events: [],
    hosts: [],
    initialHistoryCaughtUp: false,
    lastArrival: null,
  };

  /**
   * `dataCommitWindowMs` is how long rows arriving on the heels of a publish
   * are held before the next one - see `requestDataCommit`. Zero publishes
   * every frame as it is applied.
   */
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
    this.relay = new CommGraphCloudRelay(
      epicId,
      (turn) => this.openStream(turn),
      () => {
        if (this.relay.isUnsupported()) this.availability = "unsupported";
        this.commit();
      },
    );
  }

  setRelayHostIds(hostIds: ReadonlyArray<string>): void {
    if (this.disposed) return;
    this.relay.setRelayHostIds(hostIds);
  }

  setRelayReadinessKeys(readinessKeys: ReadonlyMap<string, string>): void {
    if (this.disposed) return;
    this.relay.setRelayReadinessKeys(readinessKeys);
  }

  reconcileRelays(reconciliation: CommGraphRelayReconciliation): void {
    if (this.disposed) return;
    this.relay.reconcileRelays(reconciliation);
  }

  /**
   * Whose each computer is, as the app now knows. A turn is read under one feed:
   * once its host is said to read another, or to have one at all, that turn is
   * over and the next begins.
   */
  setDirectory(directory: CommGraphDirectory): void {
    if (this.disposed) return;
    this.directory = directory;
    const hostId = this.relay.getRelayHostId();
    if (hostId === null) return;
    const said = commGraphFeedOf(hostId, directory);
    if (said !== null && said !== this.turnFeed) {
      this.relay.redialHosts([hostId]);
    }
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
    this.historyCaughtUp = false;
    this.lastArrival = null;
    this.commit();
  }

  redialHosts(hostIds: ReadonlyArray<string>): void {
    this.relay.redialHosts(hostIds);
  }

  getAvailability(): CommGraphCloudAvailability {
    return this.availability;
  }

  getSnapshot(): CommGraphSnapshot {
    return this.snapshot;
  }

  /** See `CommGraphSubscriptionManager.isAttached`. */
  isAttached(): boolean {
    return this.relay.isAttached();
  }

  isInitialHistoryCaughtUp(): boolean {
    return this.historyCaughtUp;
  }

  /**
   * The history has been read to its end. Its rows are kept and a later stream
   * goes on after them, so this holds while the feed is closed as well.
   */
  isHistoryRead(): boolean {
    return this.historyRead;
  }

  /**
   * The feed's delivery status as last published, whether or not any origin
   * host carries it in the snapshot: a task with no known origin hosts still
   * learns that its last relay was refused.
   */
  getPublishedRelayStatus(): CommGraphHostStatus {
    return this.publishedRelayStatus;
  }

  /**
   * The snapshot's rows and what they were read from, as last published. It is
   * the same object while neither changes.
   */
  getLog(): CommGraphCloudLog {
    return this.log;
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
    this.listeners.clear();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * One relay's stream of the feed, from the last row applied. The first of a
   * feed that is known reads from the start again when some of what is held came
   * before one was.
   */
  private openStream(
    turn: CommGraphRelayTurn,
  ): CommGraphCloudSubscriptionHandle {
    this.turnFeed = commGraphFeedOf(turn.hostId, this.directory);
    if (
      this.turnFeed !== null &&
      this.evidence.runs.some(({ feed }) => feed === null)
    ) {
      this.startOver();
    }
    return this.opener({
      hostId: turn.hostId,
      epicId: this.epicId,
      readSinceCursor: () => this.cursor,
      handlers: {
        onAvailability: () => {
          if (!turn.isCurrent()) return;
          this.applyAvailability();
        },
        onSnapshot: (events, headVersion, frontier) => {
          if (!turn.isCurrent()) return;
          this.apply({ events, headVersion, frontier });
        },
        onEvent: (event) => {
          if (!turn.isCurrent()) return;
          this.apply({ events: [event], headVersion: null, frontier: null });
        },
        onCaughtUp: (cursor, headVersion) => {
          if (!turn.isCurrent()) return;
          this.applyCaughtUp(cursor, headVersion);
        },
        onStatus: (status) => {
          // The graph draws a denied feed as it draws any that ended.
          this.applyStatus(turn, status === "denied" ? "unreachable" : status);
        },
      },
    });
  }

  /**
   * Lets the history be read again from its start. Nothing can ever say whose
   * feed the rows from before an owner was known are of, so no deletion would
   * reach them, and nothing would settle. They stay on screen until then.
   */
  private startOver(): void {
    this.standIns = drawnRows(this.events, this.standIns);
    this.events = [];
    this.cursor = null;
    this.evidence = EMPTY_COMM_GRAPH_LOG.evidence;
    // As after `detach`: what comes again is no news.
    this.historyBoundaryInitialized = false;
  }

  private applyAvailability(): void {
    if (this.availability !== "available") {
      this.historyBoundary = null;
      this.historyBoundaryInitialized = false;
      this.historyCaughtUp = false;
      this.lastArrival = null;
    }
    this.availability = "available";
    this.commit();
  }

  /** Snapshot and incremental frames share this cursor-aware apply path. */
  private apply(frame: CloudRowsFrame): void {
    const { events: wireEvents, headVersion, frontier } = frame;
    let pruned = false;
    if (frontier !== null) {
      const { turnFeed } = this;
      this.evidence = withCommGraphDeletion(this.evidence, turnFeed, frontier);
      this.advance(null, frontier - 1);
      // Another feed's rows have versions of their own.
      pruned = this.prune(
        (row) =>
          (row.ingestVersion ?? 0) < frontier &&
          commGraphFeedOfRow(this.evidence, row) === turnFeed,
      );
    }
    const accepted: CommGraphEvent[] = [];
    for (const wireEvent of wireEvents) {
      if (!isCommGraphCursorAfter(wireEvent, this.cursor)) continue;
      // Rows come in order, so whatever is older than this one has come. More
      // rows of its own version may still follow.
      const { ingestVersion, eventId } = wireEvent;
      this.advance({ ingestVersion, eventId }, ingestVersion - 1);
      const row = normalizeCloudEvent(wireEvent);
      this.noteArrival(row);
      accepted.push(row);
    }
    if (headVersion !== null && !this.historyBoundaryInitialized) {
      this.historyBoundary = headVersion;
      this.historyBoundaryInitialized = true;
    }
    if (accepted.length > 0) {
      this.events = this.events.concat(accepted);
      this.events.sort(compareCommGraphEvents);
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

  /** Takes out the rows that are deleted. Whether any was. */
  private prune(isDeleted: (row: CommGraphEvent) => boolean): boolean {
    const deleted = new Set(this.events.filter(isDeleted));
    if (deleted.size === 0) return false;
    this.events = this.events.filter((row) => !deleted.has(row));
    this.forget([...deleted]);
    return true;
  }

  /** Rows are gone: an open one is closed, and none of them is the news. */
  private forget(rows: ReadonlyArray<CommGraphEvent>): void {
    const rowKeys = new Set(rows.map(commGraphEventKey));
    if (
      this.lastArrival !== null &&
      rowKeys.has(commGraphEventKey(this.lastArrival))
    ) {
      this.lastArrival = null;
    }
    this.onRowsPruned(rowKeys);
  }

  /**
   * The history is in to its end. What has not come again is deleted, or was
   * never of this feed, unless part of it was read from another.
   */
  private dropStandIns(): void {
    const { turnFeed } = this;
    if (
      turnFeed === null ||
      this.evidence.runs.some(({ feed }) => feed !== turnFeed)
    ) {
      return;
    }
    this.forget(notAmong(this.standIns, this.events));
    this.standIns = [];
  }

  /**
   * What a frame brings the feed to: the one place its cursor and its settled
   * version move, and the feed the frame was read from is noted with either.
   */
  private advance(
    cursor: HostCommunicationGraphCloudFeedCursor | null,
    version: number,
  ): void {
    const after = this.cursor;
    const movesCursor =
      cursor !== null && isCommGraphCursorAfter(cursor, after);
    if (movesCursor) this.cursor = cursor;
    if (!movesCursor && version <= this.evidence.version) return;
    this.evidence = withCommGraphProgress(this.evidence, {
      feed: this.turnFeed,
      after,
      version,
    });
  }

  private applyCaughtUp(
    cursor: HostCommunicationGraphCloudFeedCursor | null,
    headVersion: number,
  ): void {
    this.advance(cursor, headVersion);
    const boundary = this.historyBoundary;
    if (this.historyBoundaryInitialized && headVersion >= (boundary ?? 0)) {
      this.historyCaughtUp = true;
      this.historyRead = true;
      if (this.standIns.length > 0) this.dropStandIns();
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
      compareCommGraphEvents(row, this.lastArrival) <= 0
    ) {
      return;
    }
    this.lastArrival = row;
  }

  private applyStatus(
    turn: CommGraphRelayTurn,
    status: CommGraphHostStatus,
  ): void {
    // THE STREAM REPORTS `live` AHEAD OF EVERY FRAME IT DELIVERS, so a status
    // that publishes unconditionally publishes once per frame and the data
    // path's coalescing coalesces nothing. A status that is already the
    // published one is not news.
    //
    // Compared against what was PUBLISHED, not only against the field: opening
    // a relay sets the field to `connecting` without publishing, so the first
    // `connecting` the stream reports matches the field and is still the first
    // anyone downstream hears of this relay.
    if (
      status === this.relay.getRelayStatus() &&
      this.publishedStatusIs(status)
    ) {
      return;
    }
    turn.report(status);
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
    const { events, evidence } = this;
    this.standIns = notAmong(this.standIns, events);
    const { standIns } = this;
    const movesRows =
      events !== this.log.events || standIns !== this.log.standIns;
    if (movesRows || evidence !== this.log.evidence) {
      this.log = { events, standIns, evidence };
    }
    this.snapshot = {
      events: movesRows ? drawnRows(events, standIns) : this.snapshot.events,
      hosts: this.statusHostIds().map((hostId) => ({
        hostId,
        status: this.publishedRelayStatus,
        cursor: this.cursor?.ingestVersion ?? null,
        snapshotBoundary: this.historyBoundaryInitialized
          ? { highestId: this.historyBoundary }
          : null,
      })),
      initialHistoryCaughtUp: this.historyCaughtUp,
      lastArrival: this.lastArrival,
    };
    this.notify();
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) listener();
  }
}

/** Those of `rows` that `others` do not have, `rows` itself when it has none. */
function notAmong(
  rows: ReadonlyArray<CommGraphEvent>,
  others: ReadonlyArray<CommGraphEvent>,
): ReadonlyArray<CommGraphEvent> {
  if (rows.length === 0) return rows;
  const keys = new Set(others.map(commGraphEventKey));
  const left = rows.filter((row) => !keys.has(commGraphEventKey(row)));
  return left.length === rows.length ? rows : left;
}

/** `events` and the stand-ins they do not have, in display order. */
function drawnRows(
  events: ReadonlyArray<CommGraphEvent>,
  standIns: ReadonlyArray<CommGraphEvent>,
): ReadonlyArray<CommGraphEvent> {
  const left = notAmong(standIns, events);
  return left.length === 0
    ? events
    : [...events, ...left].sort(compareCommGraphEvents);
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
