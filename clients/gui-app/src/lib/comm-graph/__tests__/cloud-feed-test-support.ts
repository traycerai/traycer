import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import type {
  CommGraphFeedRelays,
  CommGraphFeedsUpdate,
} from "@/lib/comm-graph/comm-graph-cloud-feeds";
import type {
  CommGraphCloudStreamStatus,
  CommGraphCloudSubscriptionHandle,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";

/** A feed that the computers `hostIds` are asked for. */
export function askedOf(hostIds: ReadonlyArray<string>): CommGraphFeedRelays {
  return { hostIds, source: "computers" };
}

/** One look at the directory, with nothing to dial the computers by. */
export function feedsUpdate(
  feeds: Readonly<Record<string, CommGraphFeedRelays>>,
  feedByHostId: Readonly<Record<string, string>>,
): CommGraphFeedsUpdate {
  return {
    feeds: new Map(Object.entries(feeds)),
    feedByHostId: new Map(Object.entries(feedByHostId)),
    readinessKeys: new Map(),
  };
}

interface Connection {
  cursor: HostCommunicationGraphCloudFeedCursor | null;
  readonly request: CommGraphCloudSubscriptionRequest;
}

/** One feed as Traycer cloud keeps it, and the computers that read it. */
export class CloudFeed {
  private readonly name: string;
  private rows: HostCommunicationGraphCloudFeedEvent[] = [];
  private boundary: number | null = null;
  /** The version each connection asked to go on from, `null` for the start. */
  readonly openedFrom: (number | null)[] = [];
  /** The computer each connection was opened through, in the same order. */
  readonly openedBy: string[] = [];
  private readonly connections = new Set<Connection>();
  private readonly stalledHostIds = new Set<string>();
  private isRefusing = false;
  private isWithholding = false;

  constructor(name: string, versions: number) {
    this.name = name;
    for (let version = 1; version <= versions; version += 1) {
      this.rows.push(this.row(version));
    }
  }

  open(
    request: CommGraphCloudSubscriptionRequest,
  ): CommGraphCloudSubscriptionHandle {
    const connection = { cursor: request.readSinceCursor(), request };
    this.connections.add(connection);
    this.openedFrom.push(connection.cursor?.ingestVersion ?? null);
    this.openedBy.push(request.hostId);
    const handle = { close: () => void this.connections.delete(connection) };
    if (this.isRefusing) {
      request.handlers.onStatus("denied");
      return handle;
    }
    request.handlers.onStatus("live");
    request.handlers.onAvailability("available");
    if (!this.isWithholding) this.deliverHistory(connection);
    return handle;
  }

  /** The computers that are reading the feed now. */
  readers(): string[] {
    return Array.from(this.connections, ({ request }) => request.hostId);
  }

  /** Every computer that reads or asks from now on is refused the task. */
  refuse(): void {
    this.isRefusing = true;
    this.report("denied");
  }

  allow(): void {
    this.isRefusing = false;
  }

  /** Connections opened from now on get no history until `deliver`. */
  withhold(): void {
    this.isWithholding = true;
  }

  deliver(): void {
    this.isWithholding = false;
    for (const connection of this.connections) this.deliverHistory(connection);
  }

  /** The computer `hostId` hears of no new message from now on. */
  stall(hostId: string): void {
    this.stalledHostIds.add(hostId);
  }

  /** What every connection's stream says of itself. */
  report(status: CommGraphCloudStreamStatus): void {
    for (const connection of Array.from(this.connections)) {
      connection.request.handlers.onStatus(status);
    }
  }

  /** The next message of this feed, delivered to whoever is reading it. */
  record(): void {
    this.rows.push(this.row(this.rows.length + 1));
    for (const connection of this.connections) {
      if (this.stalledHostIds.has(connection.request.hostId)) continue;
      for (const row of this.rowsAfter(connection.cursor)) {
        connection.request.handlers.onEvent(row);
      }
      this.catchUp(connection);
    }
  }

  /** Every row of this feed below `boundary` is deleted. */
  deleteBelow(boundary: number): void {
    this.boundary = boundary;
    for (const connection of this.connections) {
      connection.request.handlers.onSnapshot([], this.rows.length, boundary);
      this.catchUp(connection);
    }
  }

  messages(fromVersion: number): string[] {
    return this.rows.slice(fromVersion - 1).map((row) => row.messageText ?? "");
  }

  private rowsAfter(
    cursor: HostCommunicationGraphCloudFeedCursor | null,
  ): HostCommunicationGraphCloudFeedEvent[] {
    const after = cursor?.ingestVersion ?? 0;
    return this.rows.filter(
      (row) =>
        row.ingestVersion > after && row.ingestVersion >= (this.boundary ?? 0),
    );
  }

  private deliverHistory(connection: Connection): void {
    connection.request.handlers.onSnapshot(
      this.rowsAfter(connection.cursor),
      this.rows.length,
      this.boundary,
    );
    this.catchUp(connection);
  }

  private catchUp(connection: Connection): void {
    const last = this.rowsAfter(connection.cursor).at(-1);
    if (last !== undefined) {
      connection.cursor = {
        ingestVersion: last.ingestVersion,
        eventId: last.eventId,
      };
    }
    connection.request.handlers.onCaughtUp(connection.cursor, this.rows.length);
  }

  private row(version: number): HostCommunicationGraphCloudFeedEvent {
    return {
      eventId: `${this.name}-${String(version)}`,
      originHostId: `${this.name}-origin`,
      originSequence: version,
      ingestVersion: version,
      kind: "a2a_message",
      capturedAt: 1_000 + version,
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      responseId: null,
      inReplyTo: null,
      expectReply: true,
      messageText: `${this.name} ${String(version)}`,
      noticeReason: null,
      originKind: null,
      originChatId: null,
      originRefId: null,
      peerEpicId: null,
      historicalUpload: false,
    };
  }
}
