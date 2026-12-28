import type { z } from "zod";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  isReopenableHostStreamClose,
  TEAM_MEMBER_REMOVED_FATAL_CODE,
  type ReopenLane,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StreamCloseReason,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { environmentCommunicationGraphSubscribeServerFrameSchema } from "@traycer/protocol/host/environment/arm-streams";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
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
import { readEnvironmentStretchPage } from "@/lib/comm-graph/held-stretch-page";
import {
  HeldStretchReader,
  type StretchPosition,
} from "@/lib/comm-graph/held-stretch-reader";

type ArmFrame = Extract<
  z.infer<typeof environmentCommunicationGraphSubscribeServerFrameSchema>,
  { kind: "events" }
>;

interface PagedArmPorts {
  readonly poolHostId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly streams: IHostStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  readonly environmentId: string;
  readonly isKnownChat: (chatId: string) => boolean;
  /** Null when a previously applied cursor can no longer be followed. */
  readonly onRows: (rows: ReadonlyArray<StretchRow> | null) => void;
}

interface PagedArmWindow {
  readonly position: StretchPosition;
  readonly stretch: HeldStretch;
}

export interface PagedArmSnapshot {
  readonly window: PagedArmWindow | null;
  readonly lifetime: object | null;
  readonly state: "loading" | "ready" | "failed" | "withdrawn";
  readonly caughtUp: boolean;
  readonly arrival: CommGraphArrival | null;
}

const LOADING: PagedArmSnapshot = {
  window: null,
  lifetime: null,
  state: "loading",
  caughtUp: false,
  arrival: null,
};

/** One environment feed. Its owner releases it with the task's last graph. */
export class PagedEnvironmentGraphArm {
  private reader: HeldStretchReader;
  private toward: StretchSide | null = null;
  private session: IStreamSession | null = null;
  private readonly reopen: ReopenLane;
  private readonly releaseConnection: () => void;
  private lifetime: object | null = null;
  private caughtUp = false;
  private tailFailed = false;
  private withdrawn = false;
  private disposed = false;
  private arrival: CommGraphArrival | null = null;
  private snapshot = LOADING;

  constructor(
    private readonly ports: PagedArmPorts,
    private position: StretchPosition,
    private readonly onChange: () => void,
  ) {
    const connection = acquireHostConnection(ports.poolHostId);
    this.releaseConnection = () => connection.release();
    this.reopen = connection.reconnect.openReopenLane(
      () => this.openTail(),
      (reason) => !isWithdrawal(reason) && isReopenableHostStreamClose(reason),
    );
    this.reader = this.newReader();
    this.begin();
  }

  get appliedThrough(): HostCommunicationGraphCloudFeedCursor | null {
    return this.reader.appliedThrough;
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
    this.closeTail();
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
    this.reopen.dispose();
    this.releaseConnection();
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
    const { client, epicId, environmentId } = this.ports;
    reader.beginTurn({
      read: (read, signal) =>
        readEnvironmentStretchPage(
          client,
          { epicId, environmentId },
          read,
          signal,
        ).catch((error: unknown) => {
          // A look-ahead can be refused while its stretch is already ready.
          if (
            this.reader === reader &&
            !signal.aborted &&
            isPageWithdrawal(error)
          )
            this.withdraw();
          throw error;
        }),
      follow: () => this.openTail(),
      onPageAccepted: () => {
        this.lifetime ??= {};
      },
      onReadFailed: () => this.publish(),
    });
  }

  private openTail(): void {
    const { reader } = this;
    const openedAt = reader.liveCursor;
    if (this.disposed || this.withdrawn || openedAt === null) return;
    this.closeTail();
    const { streams, epicId, environmentId } = this.ports;
    let session: IStreamSession;
    try {
      session = streams.subscribeWithParamsProvider(
        "environment.communicationGraph.subscribe",
        () => ({
          epicId,
          environmentId,
          sinceCursor: reader.liveCursor ?? openedAt,
        }),
      );
    } catch {
      this.tailClosed(null);
      return;
    }
    this.session = session;
    let generation = -1;
    session.onServerFrame((envelope, binaryPayload) => {
      if (this.session !== session) return;
      const parsed =
        environmentCommunicationGraphSubscribeServerFrameSchema.safeParse(
          envelope,
        );
      if (!parsed.success || binaryPayload !== null) {
        session.requestReconnect();
        return;
      }
      const frame = parsed.data;
      if (frame.kind === "pong" || frame.generation < generation) return;
      generation = frame.generation;
      this.reopen.resetBackoff();
      this.tailFailed = false;
      this.takeFrame(frame);
    });
    session.onStatusChange((status, reason, _retry, continuity) => {
      if (this.session !== session) return;
      if (status === "open") {
        if (continuity !== "continued") generation = -1;
        return;
      }
      if (status === "closed") {
        this.tailClosed(reason);
        return;
      }
      if (continuity !== "held" && this.caughtUp) {
        this.caughtUp = false;
        this.publish();
      }
    });
  }

  private tailClosed(reason: StreamCloseReason | null): void {
    if (isWithdrawal(reason)) {
      this.withdraw();
      return;
    }
    this.caughtUp = false;
    this.reopen.scheduleAfterClose(reason);
    this.tailFailed = !isReopenableHostStreamClose(reason);
    this.publish();
  }

  private takeFrame(frame: ArmFrame): void {
    const { reader } = this;
    const applied = reader.appliedThrough;
    if (applied !== null && frame.headVersion < applied.ingestVersion) {
      this.restartFeed();
      return;
    }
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
    const wasCaughtUp = this.caughtUp;
    reader.takeRows(rows, frame.cursor);
    // On a backlog overflow the reader opens a fresh page and drops the tail.
    if (reader.liveCursor === null) {
      this.closeTail();
      this.publish();
      this.ports.onRows(null);
      return;
    }
    if (frame.caughtUp) reader.caughtUp(frame.cursor, frame.headVersion);
    this.caughtUp = wasCaughtUp || frame.caughtUp;
    const arrival = wasCaughtUp
      ? rows.findLast((row) => !row.historicalUpload)
      : undefined;
    if (arrival !== undefined) this.arrival = commGraphArrival(arrival);
    if (rows.length > 0) this.ports.onRows(rows);
    this.publish();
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
    this.closeTail();
    this.lifetime = null;
    this.arrival = null;
    this.reader = this.newReader();
  }

  private closeTail(): void {
    const session = this.session;
    this.session = null;
    this.caughtUp = false;
    this.reopen.scheduleAfterClose(null);
    session?.close();
  }

  private publish(): void {
    if (this.disposed) return;
    const previous = this.snapshot;
    const failed = this.tailFailed || this.reader.pageFailed;
    const ready = !failed && this.reader.isReady();
    let window = previous.lifetime === this.lifetime ? previous.window : null;
    if (ready) {
      this.reader.settle();
      const { stretch } = this.reader;
      if (
        window === null ||
        window.position !== this.position ||
        !sameStretchPicture(window.stretch, stretch)
      ) {
        window = { position: this.position, stretch };
      }
    }
    const state = armState(this.withdrawn, failed, ready);
    if (
      previous.window === window &&
      previous.state === state &&
      previous.caughtUp === this.caughtUp &&
      previous.lifetime === this.lifetime &&
      previous.arrival === this.arrival
    ) {
      return;
    }
    this.snapshot = {
      window,
      state,
      caughtUp: this.caughtUp,
      lifetime: this.lifetime,
      arrival: this.arrival,
    };
    this.onChange();
  }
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

function isWithdrawal(reason: StreamCloseReason | null): boolean {
  if (reason?.kind !== "fatalError") return false;
  const { code, doorReason } = reason.details;
  return (
    code === TEAM_MEMBER_REMOVED_FATAL_CODE ||
    (code === "FORBIDDEN" && doorReason === undefined)
  );
}

function isPageWithdrawal(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    error.code === "FORBIDDEN" &&
    hostRefusalOf(error) === null
  );
}
