import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  graphReplayAfterLoss,
  type GraphFeedReplay,
} from "@/lib/comm-graph/comm-graph-feed-state";
import {
  isCursorAfter,
  normalizeCloudEvent,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  commGraphArrival,
  type CommGraphArrival,
} from "@/lib/comm-graph/comm-graph-events";
import {
  COMM_GRAPH_PICTURE_AHEAD,
  COMM_GRAPH_PICTURE_BEHIND,
} from "@/lib/comm-graph/comm-graph-picture";
import {
  sameStretchPicture,
  type HeldStretch,
  type StretchRow,
  type StretchSide,
} from "@/lib/comm-graph/held-stretch";
import {
  readEnvironmentStretchPage,
  type EnvironmentFeed,
} from "@/lib/comm-graph/held-stretch-page";
import {
  HeldStretchReader,
  type StretchPosition,
} from "@/lib/comm-graph/held-stretch-reader";

import { watchEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";
import {
  createEnvironmentGraphTail,
  type EnvironmentGraphFrame,
} from "@/lib/environment-arm/environment-graph-tail";
import type { EnvironmentArmStream } from "@/lib/environment-arm/environment-arm-stream";

export interface PagedArmConnection {
  readonly client: HostClient<HostRpcRegistry>;
  readonly streams: IHostStreamClient<HostStreamRpcRegistry>;
}

interface PagedArmPorts extends PagedArmConnection {
  readonly poolHostId: string;
  readonly epicId: string;
  readonly environmentId: string;
  readonly isKnownChat: (chatId: string) => boolean;
  /** Null when a previously applied cursor can no longer be followed. */
  readonly onRows: (rows: ReadonlyArray<StretchRow> | null) => void;
}

export interface GraphArmRange {
  readonly environmentId: string;
  readonly lifetime: object;
  readonly position: StretchPosition;
  readonly stretch: HeldStretch;
}

export interface PagedArmSnapshot {
  readonly window: GraphArmRange | null;
  readonly lifetime: object | null;
  readonly state: "loading" | "ready" | "failed" | "withdrawn";
  readonly caughtUp: boolean;
  readonly replayDisconnected: boolean;
  readonly arrival: CommGraphArrival | null;
}

const LOADING: PagedArmSnapshot = {
  window: null,
  lifetime: null,
  state: "loading",
  caughtUp: false,
  replayDisconnected: false,
  arrival: null,
};

/** One environment feed. Its owner releases it with the task's last graph. */
export class PagedEnvironmentGraphArm {
  private reader: HeldStretchReader;
  private connection: PagedArmConnection;
  private toward: StretchSide | null = null;
  private tail: EnvironmentArmStream;
  private readonly feed: EnvironmentFeed;
  private readonly stopWatching: () => void;
  private stopWatchingConnection: () => void;
  private lifetime: object | null = null;
  private replay: GraphFeedReplay = "opening";
  private tailFailed = false;
  private tailDisconnected = false;
  private applyingFrame = false;
  private withdrawn = false;
  private disposed = false;
  private arrival: CommGraphArrival | null = null;
  private snapshot = LOADING;
  private readScope = {};

  constructor(
    private readonly ports: PagedArmPorts,
    private position: StretchPosition,
    private readonly onChange: (immediate: boolean) => void,
  ) {
    this.connection = ports;
    this.feed = { epicId: ports.epicId, environmentId: ports.environmentId };
    this.reader = this.newReader();
    this.tail = this.newTail();
    this.stopWatchingConnection = this.watchConnection();
    this.stopWatching = watchEnvironmentGraph(this.feed, {
      onRefused: () => this.withdraw(),
      onAttached: () => this.reattach(),
    });
    this.begin();
  }

  get appliedThrough(): HostCommunicationGraphCloudFeedCursor | null {
    return this.reader.appliedThrough;
  }

  getReadScope(): object {
    return this.readScope;
  }

  /** A replacement requester for the same viewer and feed keeps its cursor. */
  bind(connection: PagedArmConnection): void {
    if (this.disposed) return;
    const streamsChanged = this.connection.streams !== connection.streams;
    this.connection = connection;
    if (!streamsChanged) return;
    this.stopWatchingConnection();
    this.tail.dispose();
    this.tail = this.newTail();
    this.stopWatchingConnection = this.watchConnection();
    if (this.withdrawn) this.reattach();
    else this.retry();
  }

  getSnapshot(): PagedArmSnapshot {
    return this.snapshot;
  }

  ask(position: StretchPosition, toward: StretchSide | null): void {
    if (this.disposed) return;
    this.position = position;
    this.toward = toward;
    this.reader.ask(position, toward);
    this.publish();
  }

  refreshKnownChats(
    mayHaveChanged: ((chatId: string) => boolean) | null,
  ): void {
    if (this.disposed) return;
    this.reader.refreshKnownChats(mayHaveChanged);
    this.publish();
  }

  retry(): void {
    if (this.disposed || this.withdrawn) return;
    this.tailFailed = false;
    this.loseTail();
    this.tail.close();
    this.begin();
    this.publish();
  }

  /** A task attachment opens a fresh feed, even if the old arm has not ended. */
  reattach(): void {
    if (this.disposed) return;
    this.restartFeed();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearFeed();
    this.stopWatching();
    this.stopWatchingConnection();
    this.tail.dispose();
    this.snapshot = LOADING;
  }

  private newReader(): HeldStretchReader {
    return new HeldStretchReader(
      this.position,
      {
        behind: COMM_GRAPH_PICTURE_BEHIND,
        ahead: COMM_GRAPH_PICTURE_AHEAD,
        isKnownChat: this.ports.isKnownChat,
      },
      () => this.publish(),
    );
  }

  private begin(): void {
    if (this.disposed) return;
    const { reader } = this;
    reader.ask(this.position, this.toward);
    reader.beginTurn({
      read: (read, signal) =>
        readEnvironmentStretchPage(
          this.connection.client,
          this.feed,
          read,
          signal,
        ),
      follow: () => this.tail.open(),
      onPageAccepted: () => {
        this.lifetime ??= {};
      },
      onReadFailed: () => this.publish(),
    });
  }

  private watchConnection(): () => void {
    return this.connection.streams.subscribeAvailabilityRecovered((kind) => {
      if (kind === "reconnect" && this.withdrawn) this.reattach();
    });
  }

  private newTail(): EnvironmentArmStream {
    return createEnvironmentGraphTail({
      poolHostId: this.ports.poolHostId,
      client: this.connection.streams,
      feed: this.feed,
      readSinceCursor: () => this.reader.liveCursor,
      appliedThrough: () => this.reader.appliedThrough,
      onFrame: (frame) => this.takeFrame(frame),
      onReplaced: () => this.restartFeed(),
      onInterrupted: (held) => {
        this.tailDisconnected = true;
        if (!held) this.loseTail();
        this.publish();
      },
      onConnected: () => {
        if (!this.tailDisconnected) return;
        this.tailDisconnected = false;
        this.publish();
      },
      onFailed: () => {
        this.loseTail();
        this.tailFailed = true;
        this.publish();
      },
    });
  }

  private takeFrame(frame: EnvironmentGraphFrame): void {
    this.tailFailed = false;
    this.tailDisconnected = false;
    const { reader } = this;
    const previous = reader.liveCursor;
    const rows = frame.events
      .filter((event) => isCursorAfter(event, previous))
      .map((event): StretchRow => ({
        ...normalizeCloudEvent(event),
        eventId: event.eventId,
        ingestVersion: event.ingestVersion,
        environmentId: this.ports.environmentId,
        peerEnd: undefined,
      }));
    const wasCaughtUp = this.replay === "caught-up";
    this.applyingFrame = true;
    try {
      reader.takeRows(rows, frame.cursor);
      if (reader.liveCursor !== null && frame.caughtUp)
        reader.caughtUp(frame.cursor, frame.headVersion);
    } finally {
      this.applyingFrame = false;
    }
    // On a backlog overflow the reader opens a fresh page and drops the tail.
    if (reader.liveCursor === null) {
      this.readScope = {};
      this.loseTail();
      this.tail.close();
      this.publish();
      if (!this.disposed && this.reader === reader) this.ports.onRows(null);
      return;
    }
    if (frame.caughtUp) this.replay = "caught-up";
    const arrival = wasCaughtUp
      ? rows.findLast((row) => !row.historicalUpload)
      : undefined;
    if (arrival !== undefined) this.arrival = commGraphArrival(arrival);
    if (rows.length > 0) this.ports.onRows(rows);
    if (this.reader === reader) this.publish();
  }

  private restartFeed(): void {
    const supplied = this.lifetime !== null;
    this.clearFeed();
    const { reader } = this;
    this.tailFailed = false;
    this.withdrawn = false;
    this.publish();
    if (this.disposed || this.reader !== reader) return;
    if (supplied) this.ports.onRows(null);
    if (this.reader === reader) this.begin();
  }

  private withdraw(): void {
    const supplied = this.lifetime !== null;
    this.withdrawn = true;
    this.clearFeed();
    this.publish();
    if (supplied) this.ports.onRows(null);
  }

  private clearFeed(): void {
    this.reader.endTurn();
    this.tail.close();
    this.lifetime = null;
    this.readScope = {};
    this.arrival = null;
    this.replay = "opening";
    this.tailDisconnected = false;
    this.reader = this.newReader();
  }

  private loseTail(): void {
    this.replay = graphReplayAfterLoss(this.lifetime !== null);
  }

  private publish(): void {
    if (this.disposed || this.applyingFrame) return;
    const previous = this.snapshot;
    const failed = this.tailFailed || this.reader.pageFailed;
    const caughtUp = this.replay === "caught-up";
    const replayDisconnected =
      this.tailDisconnected && this.replay === "replaying";
    const ready =
      !failed && this.replay !== "replaying" && this.reader.isReady();
    const window = this.windowFor(ready);
    const state = armState(this.withdrawn, failed, ready);
    if (
      previous.window === window &&
      previous.state === state &&
      previous.caughtUp === caughtUp &&
      previous.replayDisconnected === replayDisconnected &&
      previous.lifetime === this.lifetime &&
      previous.arrival === this.arrival
    ) {
      return;
    }
    this.snapshot = {
      window,
      state,
      caughtUp,
      replayDisconnected,
      lifetime: this.lifetime,
      arrival: this.arrival,
    };
    this.onChange(needsImmediateCommit(previous, this.snapshot));
  }

  private windowFor(ready: boolean): GraphArmRange | null {
    const { lifetime, position, reader } = this;
    const { window } = this.snapshot;
    const retained = window?.lifetime === lifetime ? window : null;
    if (!ready || lifetime === null) return retained;
    reader.settle();
    const { stretch } = reader;
    if (
      retained?.position === position &&
      sameStretchPicture(retained.stretch, stretch)
    )
      return retained;
    return {
      environmentId: this.feed.environmentId,
      lifetime,
      position,
      stretch,
    };
  }
}

function needsImmediateCommit(
  previous: PagedArmSnapshot,
  next: PagedArmSnapshot,
): boolean {
  return (
    (previous.lifetime !== null && previous.lifetime !== next.lifetime) ||
    (previous.state !== next.state && next.state !== "ready") ||
    (previous.caughtUp && !next.caughtUp)
  );
}

function armState(
  withdrawn: boolean,
  failed: boolean,
  ready: boolean,
): PagedArmSnapshot["state"] {
  if (withdrawn) return "withdrawn";
  if (failed) return "failed";
  return ready ? "ready" : "loading";
}
