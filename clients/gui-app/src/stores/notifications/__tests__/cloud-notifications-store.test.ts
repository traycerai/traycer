import { LogicalStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  WsStreamClient,
  type ParamsOf,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV17,
  HostNotificationsCloudFeedRowV111,
  HostNotificationsCloudFeedRowV116,
  HostNotificationsCloudFeedSummary,
} from "@traycer/protocol/host/notifications/contracts";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  createHostReconnectEngine,
  HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  captureCloudBulkClearScope,
  CLOUD_MUTATION_OVERLAY_TTL_MS,
  hasConfirmedCloudEntryReadOverlay,
  isCloudEntryClearedInOverlay,
  cloudNotificationFeedId,
  openCloudNotificationsStream,
  selectCloudEntityReadTargets,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { selectCloudNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { collabInviteRow } from "./collab-invite-row-fixture";
import { CONNECTOR_APPROVED_ROW } from "./connector-approved-row-fixture";

const reconnectEngine = createHostReconnectEngine();

const summary: HostNotificationsCloudFeedSummary = {
  totalCount: 1,
  unreadCount: 1,
  attentionCount: 0,
};

const staleSummary: HostNotificationsCloudFeedSummary = {
  totalCount: 99,
  unreadCount: 99,
  attentionCount: 99,
};

function cloudRow(
  entryId: string,
  createdAt: number,
  originHostId: string,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId,
    coalesceKey: "agent.stopped:chat-1",
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: "mention-1",
      severity: "info",
      outcome: "errored",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Build agent",
        outcome: "errored",
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function cloudFailureRow(
  entryId: string,
  createdAt: number,
): HostNotificationsCloudFeedRow {
  const row = cloudRow(entryId, createdAt, "host-a");
  return {
    ...row,
    entry: {
      ...row.entry,
      severity: "failure",
    },
  };
}

/** A team's waiting review count: ended only by the cloud, never by a client. */
function cloudReviewPendingRow(
  entryId: string,
): HostNotificationsCloudFeedRowV116 {
  return {
    entryId,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: "a2a-review-queue:env-1",
    entry: {
      id: entryId,
      updatedAt: 11,
      readAt: null,
      kind: "a2a.review.pending",
      sourceRef: null,
      severity: "needs_action",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "a2a_review_pending",
        environmentId: "env-1",
        pendingCount: 2,
        revision: 11,
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}

function cloudPromptRow(
  entryId: string,
  createdAt: number,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: "host-a",
    coalesceKey: `approval.requested:${entryId}`,
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt: null,
      kind: "approval.requested",
      sourceRef: entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        approvalId: entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

class ControlledSession implements IStreamSession {
  private statusChangeHandler: StatusChangeHandler | null = null;
  private serverFrameHandler: ServerFrameHandler | null = null;
  closed = false;

  sendClientFrame(
    _envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {}

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }

  /** Never negotiates: this fake exercises no version-dependent path. */
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}

  close(): void {
    this.closed = true;
  }

  emitClosed(reason: StreamCloseReason): void {
    this.statusChangeHandler?.("closed", reason, null, null);
  }

  emitContinuityStatus(
    status: "open" | "reconnecting",
    continuity: StreamContinuity,
  ): void {
    this.statusChangeHandler?.(status, null, null, continuity);
  }

  emitServerFrame(envelope: StreamFrameEnvelope): void {
    this.serverFrameHandler?.(envelope, null);
  }
}

class ControlledWsStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly sessions: ControlledSession[] = [];
  readonly subscribedMethods: string[] = [];

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error(
            "ControlledWsStreamClient should not open a websocket",
          );
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    this.subscribedMethods.push(method);
    const session = new ControlledSession();
    this.sessions.push(session);
    return session;
  }
}

function fatalClose(code: string): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: `test close: ${code}`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

describe("cloud notifications store", () => {
  beforeEach(() => {
    useCloudNotificationsStore.getState().reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tracks the version of the shown copy through snapshots, replica seeds, revocation, and reset", () => {
    const store = useCloudNotificationsStore.getState();
    store.applySnapshot({
      rows: [cloudRow("snapshot", 1, "host-a")],
      summary,
      version: 12,
    });
    expect(useCloudNotificationsStore.getState().copyVersion).toBe(12);

    store.reset();
    store.seedFromReplica({
      accountId: "user-a",
      rows: [cloudRow("seed", 2, "host-a")],
      summary,
      sourceGeneration: 8,
    });
    expect(useCloudNotificationsStore.getState().copyVersion).toBe(8);

    useCloudNotificationsStore.getState().revokeReplicaSeed();
    expect(useCloudNotificationsStore.getState().copyVersion).toBeNull();
    useCloudNotificationsStore.getState().reset();
    expect(useCloudNotificationsStore.getState().copyVersion).toBeNull();
  });

  it("replaces the whole feed on every snapshot - an entry absent from it is gone", () => {
    const first = cloudRow("entry-a", 1, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [first],
      summary,
      version: 10,
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-a")]: first,
    });

    const second = cloudRow("entry-b", 2, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [second],
      summary,
      version: 11,
    });

    // No removal frame said so. A snapshot IS the statement of what exists,
    // which is why there is nothing here to apply out of order or double-apply.
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-b")]: second,
    });
    expect(useCloudNotificationsStore.getState().version).toBe(11);
  });

  it("keys a row by entryId alone, so the same entry relayed by another host is one row", () => {
    const viaHostA = cloudRow("entry-a", 1, "host-a");
    const viaHostB = cloudRow("entry-a", 1, "host-b");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [viaHostA],
      summary,
      version: 1,
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [viaHostB],
      summary,
      version: 2,
    });

    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-a")]: viaHostB,
    });
  });

  it("selects focused entity reads from only the focused origin host", () => {
    const hostA = cloudFailureRow("failure-a", 1);
    const hostB = {
      ...cloudFailureRow("failure-b", 2),
      originHostId: "host-b",
    };
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [hostA, hostB],
      summary: { ...summary, totalCount: 2, unreadCount: 2 },
      version: 1,
    });

    expect(
      selectCloudEntityReadTargets(
        useCloudNotificationsStore.getState(),
        { epicId: "epic-1", chatId: "chat-1" },
        "host-a",
      ),
    ).toEqual(["failure-a"]);
  });

  it("keeps the migrated chat badge and read targets scoped to the focused host", () => {
    const sourceChatId =
      "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const canonicalChatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const phaseFailure = (
      entryId: string,
      originHostId: string,
      updatedAt: number,
    ): HostNotificationsCloudFeedRow => {
      const base = cloudFailureRow(entryId, updatedAt);
      return {
        ...base,
        originHostId,
        coalesceKey: `agent.stopped:${sourceChatId}`,
        entry: {
          ...base.entry,
          chatId: sourceChatId,
          payload: {
            kind: "chat",
            epicId: "epic-1",
            chatId: sourceChatId,
            agentName: "Build agent",
            outcome: "errored",
          },
        },
      };
    };
    const store = useCloudNotificationsStore.getState();
    const feed = {
      rows: [
        phaseFailure("phase-failure-host-a", "host-a", 1),
        phaseFailure("phase-failure-host-b", "host-b", 2),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
    };
    store.seedFromReplica({
      ...feed,
      accountId: "user-a",
      sourceGeneration: 1,
    });
    const seed = useCloudNotificationsStore.getState();
    expect(seed.paintedFrom).toBe("replica");
    expect(
      selectCloudNotificationIndicators(seed.rows, [], [canonicalChatId]).chats[
        canonicalChatId
      ]?.unreadCount,
    ).toBe(2);
    store.applySnapshot({ ...feed, version: 2 });
    const current = useCloudNotificationsStore.getState();
    const indicator = selectCloudNotificationIndicators(
      current.rows,
      [],
      [canonicalChatId],
    );
    expect(indicator.chats[canonicalChatId]?.unreadCount).toBe(2);
    expect(current.rawSnapshot?.rowList.map((row) => row.entry.chatId)).toEqual(
      [canonicalChatId, canonicalChatId],
    );

    const targets = selectCloudEntityReadTargets(
      current,
      { epicId: "epic-1", chatId: canonicalChatId },
      "host-a",
    );
    expect(targets).toEqual(["phase-failure-host-a"]);
    current.beginEntityRead(targets, 20);

    const afterRead = useCloudNotificationsStore.getState();
    expect(
      afterRead.rows[cloudNotificationFeedId("phase-failure-host-a")]?.entry
        .readAt,
    ).toBe(20);
    expect(
      afterRead.rows[cloudNotificationFeedId("phase-failure-host-b")]?.entry
        .readAt,
    ).toBeNull();
    expect(
      selectCloudNotificationIndicators(afterRead.rows, [], [canonicalChatId])
        .chats[canonicalChatId]?.unreadCount,
    ).toBe(1);
  });

  it("does not target an unread info row that shares a chat with a failure", () => {
    const info = cloudRow("info-a", 1, "host-a");
    const failure = cloudFailureRow("failure-a", 2);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [info, failure],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 1 },
      version: 1,
    });

    expect(
      selectCloudEntityReadTargets(
        useCloudNotificationsStore.getState(),
        { epicId: "epic-1", chatId: "chat-1" },
        null,
      ),
    ).toEqual(["failure-a"]);
  });

  it("adopts a newer version from a content-identical snapshot", () => {
    const row = cloudRow("entry-a", 1, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [row],
      summary,
      version: 10,
    });

    // The relay only sends this when the feed genuinely moved. The rendered
    // rows can still be identical - an entry this build cannot display may
    // have been superseded by another it also cannot display - and the
    // version is the part that changed. Holding the old one would make this
    // client's own `clearAll` name a feed that no longer exists and quietly
    // leave the newcomer uncleared.
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [row],
      summary,
      version: 11,
    });

    const cloud = useCloudNotificationsStore.getState();
    expect(cloud.version).toBe(11);
    expect(cloud.rows).toEqual({ [cloudNotificationFeedId("entry-a")]: row });
    expect(cloud.summary).toEqual(summary);
  });

  it("reports only post-baseline entry arrivals from accepted snapshot diffs", () => {
    const baseline = cloudRow("entry-a", 1, "host-a");
    expect(
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [baseline],
        summary,
        version: 10,
      }),
    ).toEqual([]);

    const arrived = cloudRow("entry-b", 2, "host-b");
    expect(
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [baseline, arrived],
        summary,
        version: 11,
      }),
    ).toEqual([arrived]);

    expect(
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [baseline, arrived],
        summary,
        version: 11,
      }),
    ).toEqual([]);
    expect(
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudRow("entry-stale", 0, "host-a")],
        summary: staleSummary,
        version: 9,
      }),
    ).toBeNull();
  });

  it("ignores a delayed snapshot from below the version already rendered", () => {
    const newest = cloudRow("entry-b", 10, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [newest],
      summary,
      version: 10,
    });

    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudRow("entry-a", 9, "host-a")],
      summary: staleSummary,
      version: 9,
    });

    const cloud = useCloudNotificationsStore.getState();
    expect(cloud.rows).toEqual({
      [cloudNotificationFeedId("entry-b")]: newest,
    });
    expect(cloud.version).toBe(10);
    expect(cloud.summary).toEqual(summary);
  });

  it("starts a new ownership epoch on reset, so a lower version is accepted again", () => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudRow("entry-b", 10, "host-a")],
      summary,
      version: 10,
    });
    const epochBefore = useCloudNotificationsStore.getState().sessionEpoch;

    useCloudNotificationsStore.getState().reset();
    const fresh = cloudRow("entry-a", 1, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [fresh],
      summary,
      version: 1,
    });

    const cloud = useCloudNotificationsStore.getState();
    expect(cloud.sessionEpoch).toBe(epochBefore + 1);
    expect(cloud.version).toBe(1);
    expect(cloud.rows).toEqual({ [cloudNotificationFeedId("entry-a")]: fresh });
  });

  it("keeps the painted rows through a new session until its snapshot replaces them", () => {
    const kept = cloudRow("entry-a", 9, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [kept],
      summary,
      version: 10,
    });
    const epochBefore = useCloudNotificationsStore.getState().sessionEpoch;

    useCloudNotificationsStore.getState().retainRowsForNewSession();
    // The replica's page is never newer than rows a live snapshot painted.
    useCloudNotificationsStore.getState().seedFromReplica({
      accountId: "user-a",
      rows: [cloudRow("entry-stale", 1, "host-a")],
      summary: staleSummary,
      sourceGeneration: 4,
    });
    useCloudNotificationsStore.getState().revokeReplicaSeed();

    expect(useCloudNotificationsStore.getState()).toMatchObject({
      rows: { [cloudNotificationFeedId("entry-a")]: kept },
      summary,
      version: null,
      // The kept rows are still the copy at 10, so the host still hears 10.
      copyVersion: 10,
      hasSnapshot: false,
      connectionState: "reconnecting",
      sessionEpoch: epochBefore + 1,
    });

    const arrived = cloudRow("entry-b", 11, "host-a");
    const arrivals = useCloudNotificationsStore.getState().applySnapshot({
      rows: [arrived, kept],
      summary,
      version: 3,
    });

    // A session's first snapshot is its baseline, exactly as after a reset.
    expect(arrivals).toEqual([]);
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-b")]: arrived,
      [cloudNotificationFeedId("entry-a")]: kept,
    });
  });

  it("drops rows the replica seeded when the replica revokes its page", () => {
    useCloudNotificationsStore.getState().seedFromReplica({
      accountId: "user-a",
      rows: [cloudRow("entry-seeded", 1, "host-a")],
      summary,
      sourceGeneration: 6,
    });
    useCloudNotificationsStore.getState().retainRowsForNewSession();
    expect(useCloudNotificationsStore.getState().copyVersion).toBe(6);

    useCloudNotificationsStore.getState().revokeReplicaSeed();

    expect(useCloudNotificationsStore.getState()).toMatchObject({
      rows: {},
      summary: null,
      copyVersion: null,
      paintedFrom: "none",
    });
  });

  it("retains its rows when the relay reports the cloud unreachable", () => {
    const row = cloudRow("entry-a", 1, "host-a");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [row],
      summary,
      version: 4,
    });

    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    // Degraded is not empty: the last snapshot is still the best answer the
    // client has, and dropping it would blank the center on a transient blip.
    const cloud = useCloudNotificationsStore.getState();
    expect(cloud.connectionState).toBe("reconnecting");
    expect(cloud.rows).toEqual({ [cloudNotificationFeedId("entry-a")]: row });
    expect(cloud.version).toBe(4);
  });

  it("removes an unread failure from both optimistic summary counts when marked read", () => {
    const failure = cloudFailureRow("entry-failure", 10);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [failure],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });

    useCloudNotificationsStore.getState().markReadLocally(failure.entryId, 20);

    const cloud = useCloudNotificationsStore.getState();
    expect(
      cloud.rows[cloudNotificationFeedId(failure.entryId)]?.entry.readAt,
    ).toBe(20);
    expect(cloud.summary).toEqual({
      totalCount: 1,
      unreadCount: 0,
      attentionCount: 0,
    });
  });

  it("moves unresolved needs-action rows out of attention after optimistic mark-all-read", () => {
    const failure = cloudFailureRow("entry-failure", 10);
    const prompt = cloudPromptRow("entry-prompt", 20);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [failure, prompt],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      version: 1,
    });

    useCloudNotificationsStore.getState().markAllReadLocally(30);

    const cloud = useCloudNotificationsStore.getState();
    expect(cloud.summary).toEqual({
      totalCount: 2,
      unreadCount: 0,
      attentionCount: 0,
    });
    expect(Object.values(cloud.rows).map((row) => row?.entry.readAt)).toEqual([
      30, 30,
    ]);
  });

  it("clears summary-only attention after optimistic mark-all-read", () => {
    const failure = cloudFailureRow("entry-failure", 10);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [failure],
      // The relay summary also covers one unrenderable unresolved prompt.
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      version: 1,
    });

    useCloudNotificationsStore.getState().markAllReadLocally(30);

    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 2,
      unreadCount: 0,
      attentionCount: 0,
    });
  });

  it("decrements optimistic attention for every read-based attention row during entity-read fan-out", () => {
    const failure = cloudFailureRow("entry-failure", 10);
    const prompt = cloudPromptRow("entry-prompt", 20);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [failure, prompt],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      version: 1,
    });

    useCloudNotificationsStore
      .getState()
      .beginEntityRead([failure.entryId, prompt.entryId], 30);

    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 2,
      unreadCount: 0,
      attentionCount: 0,
    });
  });

  it("opens the distinct cloud method and creates a fresh session after terminal failure", () => {
    vi.useFakeTimers();
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );

    expect(client.subscribedMethods).toEqual([
      "host.notifications.cloudFeed.subscribe",
    ]);
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "connecting",
    );
    client.sessions[0].emitClosed(fatalClose("INTERNAL"));
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "reconnecting",
    );

    vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
    expect(client.sessions).toHaveLength(2);
    expect(client.sessions[0].closed).toBe(true);
    close();
  });

  it("paces new subscriptions after a snapshot handler throws and accepts the next version", () => {
    vi.useFakeTimers();
    const client = new ControlledWsStreamClient();
    const streams: LogicalStream[] = [];
    vi.spyOn(client, "subscribe").mockImplementation((method) => {
      const stream = new LogicalStream({
        streamId: streams.length + 1,
        method,
        paramsProvider: () => ({}),
        schemaVersion: { major: 1, minor: 16 },
        requiredSchemaVersion: null,
        qos: QosClass.INTERACTIVE,
        port: {
          sendStreamFrame: () => undefined,
          requestSessionReconnect: () => undefined,
          streamOutboundDebtBytes: () => 0,
          closeStream: () => undefined,
        },
      });
      streams.push(stream);
      return stream;
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onSnapshot = vi.fn(() => {
      if (streams.length < 3) throw new Error("snapshot handler failed");
    });
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      onSnapshot,
    );
    const deliver = (version: number) =>
      streams[version - 1].deliverServerFrame(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version,
          rows: [cloudRow("entry", version, "host-a")],
          summary,
        },
        null,
      );
    try {
      for (const version of [1, 2]) {
        deliver(version);
        expect(useCloudNotificationsStore.getState().connectionState).toBe(
          "reconnecting",
        );
        vi.advanceTimersByTime(
          version * HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS - 1,
        );
        expect(streams).toHaveLength(version);
        vi.advanceTimersByTime(1);
        expect(streams).toHaveLength(version + 1);
      }
      deliver(3);
      expect(onSnapshot).toHaveBeenCalledTimes(3);
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "connected",
      );
    } finally {
      close();
      log.mockRestore();
    }
  });

  it("does not retry an incompatible cloud-feed method", () => {
    vi.useFakeTimers();
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );

    client.sessions[0].emitClosed(fatalClose("INCOMPATIBLE"));
    vi.advanceTimersByTime(2 * HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);

    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "unavailable",
    );
    expect(client.sessions).toHaveLength(1);
    close();
  });

  it("parses authoritative frames and keeps the relay's reconnecting report before its first snapshot", () => {
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );
    const session = client.sessions[0];

    session.emitServerFrame({
      kind: "connectionState",
      hasBinaryPayload: false,
      connectionState: "reconnecting",
    });
    expect(useCloudNotificationsStore.getState()).toMatchObject({
      connectionState: "reconnecting",
      hasSnapshot: false,
    });

    const row = cloudRow("entry-a", 4, "host-a");
    session.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [row],
      summary,
    });
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "connected",
    );
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-a")]: row,
    });

    session.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 5,
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({});
    close();
  });

  it("keeps a snapshot's bot.service row without reconnecting", () => {
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );
    const session = client.sessions[0];
    const reconnect = vi.spyOn(session, "requestReconnect");
    const botService: HostNotificationsCloudFeedRowV116 = {
      entryId: "bot-service-1",
      originHostId: "host-a",
      coalesceKey: "bot.service:chat-1",
      entry: {
        id: "bot-service-1",
        updatedAt: 4,
        readAt: null,
        kind: "bot.service",
        sourceRef: null,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "bot_service",
          epicId: "epic-1",
          chatId: "chat-1",
          chatTitle: "Chat",
          taskTitle: "Epic",
          service: "slack",
          cause: "credits",
          account: null,
        },
      },
      presentation: { epicTitle: "Epic", chatTitle: "Chat" },
    };

    session.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [botService],
      summary,
    });

    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("bot-service-1")]: botService,
    });
    expect(reconnect).not.toHaveBeenCalled();
    close();
  });

  it("keeps a V116 snapshot's approved connector row", () => {
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );

    client.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [CONNECTOR_APPROVED_ROW],
      summary,
    });

    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("connector-approved-1")]: CONNECTOR_APPROVED_ROW,
    });
    close();
  });

  it("keeps a V111 snapshot's review decision row without reconnecting", () => {
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );
    const decided: HostNotificationsCloudFeedRowV111 = {
      entryId: "review-decided-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review:review-1",
      entry: {
        id: "review-decided-1",
        updatedAt: 4,
        readAt: null,
        kind: "a2a.review.decided",
        sourceRef: null,
        severity: "info",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "a2a_review_decided",
          reviewId: "review-1",
          decision: "approved",
          epicId: "epic-1",
          chatId: "chat-1",
          hostId: "host-1",
          surface: "chat",
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };

    client.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [decided],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
    });

    expect(useCloudNotificationsStore.getState()).toMatchObject({
      connectionState: "connected",
      rows: { [cloudNotificationFeedId("review-decided-1")]: decided },
    });
    expect(client.sessions).toHaveLength(1);
    close();
  });

  describe("a team's waiting review count under an optimistic read", () => {
    function seed(rows: HostNotificationsCloudFeedRowV116[]): number {
      useCloudNotificationsStore.getState().applySnapshot({
        rows,
        summary: {
          totalCount: rows.length,
          unreadCount: rows.length,
          attentionCount: rows.length,
        },
        version: 10,
      });
      return useCloudNotificationsStore.getState().overlayEpoch;
    }

    function readAtOf(entryId: string): number | null | undefined {
      return useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId(entryId)
      ]?.entry.readAt;
    }

    function beginRead(
      entryId: string,
      token: string,
      overlayEpoch: number,
    ): void {
      const store = useCloudNotificationsStore.getState();
      store.markReadLocally(entryId, 100);
      store.beginEntryReadOverlay({
        entryId,
        readAt: 100,
        token,
        accountId: null,
        overlayEpoch,
      });
    }

    function dropRead(
      entryId: string,
      token: string,
      overlayEpoch: number,
    ): void {
      useCloudNotificationsStore.getState().dropEntryReadOverlay({
        entryId,
        token,
        accountId: null,
        overlayEpoch,
      });
    }

    it("is left unread by markAllReadLocally, with the summary unchanged", () => {
      seed([cloudReviewPendingRow("review-pending")]);

      useCloudNotificationsStore.getState().markAllReadLocally(100);

      expect(readAtOf("review-pending")).toBeNull();
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    it("counts only itself as unread after markAllReadLocally reads the ordinary rows", () => {
      seed([cloudFailureRow("entry-a", 10), cloudReviewPendingRow("pending")]);

      useCloudNotificationsStore.getState().markAllReadLocally(100);

      expect(readAtOf("entry-a")).toBe(100);
      expect(readAtOf("pending")).toBeNull();
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 2,
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    it("comes back unread, with the bell, the moment its own read fails, keeping a newer change to another row", () => {
      const overlayEpoch = seed([
        cloudFailureRow("entry-a", 10),
        cloudReviewPendingRow("pending"),
      ]);
      beginRead("pending", "req-pending", overlayEpoch);
      beginRead("entry-a", "req-a", overlayEpoch);
      expect(readAtOf("pending")).toBe(100);
      expect(useCloudNotificationsStore.getState().summary).toMatchObject({
        unreadCount: 0,
        attentionCount: 0,
      });

      dropRead("pending", "req-pending", overlayEpoch);

      expect(readAtOf("pending")).toBeNull();
      expect(readAtOf("entry-a")).toBe(100);
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 2,
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    it("leaves an ordinary row read when its own read fails, as before", () => {
      const overlayEpoch = seed([cloudFailureRow("entry-a", 10)]);
      beginRead("entry-a", "req-a", overlayEpoch);

      dropRead("entry-a", "req-a", overlayEpoch);

      expect(readAtOf("entry-a")).toBe(100);
    });
  });

  it("shows only the newest count of a team's review queue, and drops it once the group leaves the snapshot", () => {
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );
    const pending = (
      entryId: string,
      pendingCount: number,
      updatedAt: number,
    ): HostNotificationsCloudFeedRowV116 => ({
      entryId,
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review-queue:env-1",
      entry: {
        id: entryId,
        updatedAt,
        readAt: null,
        kind: "a2a.review.pending",
        sourceRef: null,
        severity: "needs_action",
        outcome: "completed",
        epicId: null,
        chatId: null,
        payload: {
          kind: "a2a_review_pending",
          environmentId: "env-1",
          pendingCount,
          revision: updatedAt,
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    });
    const first = pending("review-pending-1", 2, 4);
    const newer = pending("review-pending-2", 5, 5);
    const session = client.sessions[0];

    session.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [first],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("review-pending-1")]: first,
    });

    session.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 5,
      rows: [newer],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("review-pending-2")]: newer,
    });

    session.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 6,
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({});
    expect(client.sessions).toHaveLength(1);
    close();
  });

  describe("while the host holds the stream", () => {
    function openConnectedFeed() {
      const client = new ControlledWsStreamClient();
      const close = openCloudNotificationsStream(
        reconnectEngine,
        client,
        "user-a",
        null,
        null,
      );
      const session = client.sessions[0];
      const row = cloudRow("entry-a", 4, "host-a");
      session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 4,
        rows: [row],
        summary,
      });
      return { session, close, row };
    }

    it("reports reconnecting while held and restores the prior state on a continued open", () => {
      const { session, close, row } = openConnectedFeed();

      session.emitContinuityStatus("reconnecting", "held");
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "reconnecting",
      );

      session.emitContinuityStatus("open", "continued");
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "connected",
      );
      expect(useCloudNotificationsStore.getState().rows).toEqual({
        [cloudNotificationFeedId("entry-a")]: row,
      });
      close();
    });

    it("keeps the cloud's own reconnecting report after a continued open", () => {
      const { session, close } = openConnectedFeed();

      session.emitContinuityStatus("reconnecting", "held");
      session.emitServerFrame({
        kind: "connectionState",
        hasBinaryPayload: false,
        connectionState: "reconnecting",
      });
      session.emitContinuityStatus("open", "continued");

      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "reconnecting",
      );
      close();
    });

    it("keeps a snapshot replayed while held from reading as connected until the continued open", () => {
      const { session, close } = openConnectedFeed();

      session.emitContinuityStatus("reconnecting", "held");
      session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 5,
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      });
      expect(useCloudNotificationsStore.getState().rows).toEqual({});
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "reconnecting",
      );

      session.emitContinuityStatus("open", "continued");
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "connected",
      );
      close();
    });

    it("reads a snapshot as connected again once the hold ends", () => {
      const { session, close } = openConnectedFeed();

      session.emitContinuityStatus("reconnecting", "held");
      session.emitContinuityStatus("reconnecting", null);
      session.emitContinuityStatus("open", null);
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "reconnecting",
      );
      session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 5,
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      });

      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "connected",
      );
      close();
    });
  });

  it("lands a snapshot carrying a dropped environments kind, without its row, instead of rejecting the feed", () => {
    const client = new ControlledWsStreamClient();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      null,
    );
    const base = cloudRow("entry-stalled", 4, "host-a");
    const row: HostNotificationsCloudFeedRowV17 = {
      ...base,
      coalesceKey: "environment.move.stalled:host-a",
      entry: {
        ...base.entry,
        kind: "environment.move.stalled",
        severity: "failure",
        outcome: "errored",
      },
    };

    client.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [row],
      summary,
    });

    const state = useCloudNotificationsStore.getState();
    expect(state.rows).toEqual({});
    expect(state.connectionState).toBe("connected");
    close();
  });

  it("reports baseline rows as a snapshot even when there are no arrivals", () => {
    const client = new ControlledWsStreamClient();
    const onSnapshot = vi.fn();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      onSnapshot,
    );
    const row = cloudRow("entry-a", 4, "host-a");

    client.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 4,
      rows: [row],
      summary,
    });

    expect(onSnapshot).toHaveBeenCalledWith({ rows: [row], arrivals: [] });
    close();
  });

  it("does not forward a lower-version snapshot after rejecting its rewind", () => {
    const client = new ControlledWsStreamClient();
    const onSnapshot = vi.fn();
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      "user-a",
      null,
      onSnapshot,
    );
    const accepted = cloudRow("entry-current", 10, "host-a");

    client.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 10,
      rows: [accepted],
      summary,
    });
    onSnapshot.mockClear();

    client.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 9,
      rows: [cloudRow("entry-stale", 9, "host-a")],
      summary: staleSummary,
    });

    expect(onSnapshot).not.toHaveBeenCalled();
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-current")]: accepted,
    });
    close();
  });

  it("ignores a snapshot from a relay controller whose ownership epoch was replaced", () => {
    const oldClient = new ControlledWsStreamClient();
    const closeOld = openCloudNotificationsStream(
      reconnectEngine,
      oldClient,
      "user-a",
      null,
      null,
    );
    const oldSession = oldClient.sessions[0];

    useCloudNotificationsStore.getState().reset();
    const replacementClient = new ControlledWsStreamClient();
    const closeReplacement = openCloudNotificationsStream(
      reconnectEngine,
      replacementClient,
      "user-a",
      null,
      null,
    );
    const replacementRow = cloudRow("entry-new", 2, "host-b");

    oldSession.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 99,
      rows: [cloudRow("entry-stale", 1, "host-a")],
      summary,
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({});

    replacementClient.sessions[0].emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [replacementRow],
      summary,
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({
      [cloudNotificationFeedId("entry-new")]: replacementRow,
    });

    closeOld();
    closeReplacement();
  });
  describe("session owner", () => {
    it("stamps the opening account and clears it on reset", () => {
      const client = new ControlledWsStreamClient();
      const close = openCloudNotificationsStream(
        reconnectEngine,
        client,
        "user-a",
        null,
        null,
      );
      expect(useCloudNotificationsStore.getState().accountId).toBe("user-a");

      close();
      useCloudNotificationsStore.getState().reset();

      expect(useCloudNotificationsStore.getState().accountId).toBeNull();
    });

    it("opens a different account on a fresh session without the previous account's rows", () => {
      const oldClient = new ControlledWsStreamClient();
      const closeOld = openCloudNotificationsStream(
        reconnectEngine,
        oldClient,
        "user-a",
        null,
        null,
      );
      oldClient.sessions[0].emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 5,
        rows: [cloudRow("entry-a", 1, "host-a")],
        summary,
      });
      const epochBefore = useCloudNotificationsStore.getState().sessionEpoch;

      const newClient = new ControlledWsStreamClient();
      const closeNew = openCloudNotificationsStream(
        reconnectEngine,
        newClient,
        "user-b",
        null,
        null,
      );

      const state = useCloudNotificationsStore.getState();
      expect(state.accountId).toBe("user-b");
      expect(state.rows).toEqual({});
      expect(state.sessionEpoch).toBeGreaterThan(epochBefore);

      oldClient.sessions[0].emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 6,
        rows: [cloudRow("entry-a-late", 2, "host-a")],
        summary,
      });
      expect(useCloudNotificationsStore.getState().rows).toEqual({});
      closeOld();
      closeNew();
    });

    it("keeps the session when the same account reopens", () => {
      const client = new ControlledWsStreamClient();
      const close = openCloudNotificationsStream(
        reconnectEngine,
        client,
        "user-a",
        null,
        null,
      );
      const epochBefore = useCloudNotificationsStore.getState().sessionEpoch;
      close();

      const reopened = openCloudNotificationsStream(
        reconnectEngine,
        new ControlledWsStreamClient(),
        "user-a",
        null,
        null,
      );

      expect(useCloudNotificationsStore.getState().sessionEpoch).toBe(
        epochBefore,
      );
      reopened();
    });
  });

  describe("mutation overlay", () => {
    it("holds an entry read across pre-write snapshots and prunes at or above its floor version", () => {
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 10,
      });

      store.markReadLocally("entry-a", 100);
      // Pre-write snapshot while in flight must not revert the optimistic read.
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 10,
      });
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entry.readAt,
      ).toBe(100);
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 0,
        attentionCount: 0,
      });

      // Confirm with floor=12: v11 still projects read, v12 prunes the overlay.
      store.confirmEntryReadOverlay({
        entryId: "entry-a",
        version: 12,
        readAt: 100,
        token: null,
        accountId: null,
        overlayEpoch: useCloudNotificationsStore.getState().overlayEpoch,
      });
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 11,
      });
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entry.readAt,
      ).toBe(100);
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.entryReads[
          "entry-a"
        ]?.floor,
      ).toBe(12);

      const serverReadRow = {
        ...rowA,
        entry: { ...rowA.entry, readAt: 105 },
      };
      store.applySnapshot({
        rows: [serverReadRow],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
        version: 12,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.entryReads[
          "entry-a"
        ],
      ).toBeUndefined();
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entry.readAt,
      ).toBe(105);
    });

    it("drops an in-flight read overlay on failure without touching a confirmed floor", () => {
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 10,
      });

      store.markReadLocally("entry-a", 100);
      const overlayEpoch = useCloudNotificationsStore.getState().overlayEpoch;
      store.dropEntryReadOverlay({
        entryId: "entry-a",
        token: null,
        accountId: null,
        overlayEpoch,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.entryReads[
          "entry-a"
        ],
      ).toBeUndefined();
      // Next snapshot reconciles honestly.
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 11,
      });
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entry.readAt,
      ).toBeNull();

      // A confirmed floor is never dropped by a stale dropEntryReadOverlay.
      store.confirmEntryReadOverlay({
        entryId: "entry-a",
        version: 15,
        readAt: 200,
        token: null,
        accountId: null,
        overlayEpoch,
      });
      store.dropEntryReadOverlay({
        entryId: "entry-a",
        token: null,
        accountId: null,
        overlayEpoch,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.entryReads[
          "entry-a"
        ]?.floor,
      ).toBe(15);
    });

    it("keeps a confirmed bulk mark-all-read overlay across pre-write snapshots including off-window rows without hiding new arrivals", () => {
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        // 1 visible failure + 1 off-window unread attention row.
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 10,
      });

      store.markAllReadLocally(300);
      store.confirmBulkReadOverlay({
        version: 12,
        readAt: 300,
        accountId: null,
        overlayEpoch: useCloudNotificationsStore.getState().overlayEpoch,
      });

      // Pre-write snapshot v11 adds a brand-new unread failure rowB while
      // entry-a and the off-window row are still unread on the stream.
      const rowB = cloudFailureRow("entry-b", 20);
      const arrivals = store.applySnapshot({
        rows: [rowA, rowB],
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
        version: 11,
      });

      expect(arrivals?.map((row) => row.entryId)).toEqual(["entry-b"]);
      const state = useCloudNotificationsStore.getState();
      expect(state.rows[cloudNotificationFeedId("entry-a")]?.entry.readAt).toBe(
        300,
      );
      expect(
        state.rows[cloudNotificationFeedId("entry-b")]?.entry.readAt,
      ).toBeNull();
      expect(state.summary).toEqual({
        totalCount: 3,
        unreadCount: 1,
        attentionCount: 1,
      });

      // Reaches floor v12 -> bulk overlay prunes.
      store.applySnapshot({
        rows: [{ ...rowA, entry: { ...rowA.entry, readAt: 300 } }, rowB],
        summary: { totalCount: 3, unreadCount: 1, attentionCount: 1 },
        version: 12,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.bulkReads,
      ).toEqual([]);
    });

    it("preserves overlays across same-account peer switches and clears them on account switch or reset", () => {
      const clientA = new ControlledWsStreamClient();
      const onSnapshot = vi.fn();
      const closeA = openCloudNotificationsStream(
        reconnectEngine,
        clientA,
        "user-a",
        null,
        onSnapshot,
      );
      const rowA = cloudFailureRow("entry-a", 10);
      clientA.sessions[0].emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 10,
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      });

      const epochA = useCloudNotificationsStore.getState().overlayEpoch;
      useCloudNotificationsStore.getState().confirmEntryClearOverlay({
        entryId: "entry-a",
        version: 12,
        accountId: "user-a",
        overlayEpoch: epochA,
      });
      // Same-account peer switch retains rows and overlay.
      useCloudNotificationsStore.getState().retainRowsForNewSession();
      onSnapshot.mockClear();

      const clientA2 = new ControlledWsStreamClient();
      const closeA2 = openCloudNotificationsStream(
        reconnectEngine,
        clientA2,
        "user-a",
        null,
        onSnapshot,
      );
      // Lagging peer emits v11 still containing entry-a -> stays hidden in the
      // projected store, while onSnapshot receives unprojected server rows so
      // cold-start replicas never persist in-memory overlays under version 11.
      clientA2.sessions[0].emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 11,
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      });
      expect(useCloudNotificationsStore.getState().rows).toEqual({});
      expect(
        useCloudNotificationsStore.getState().rawSnapshot?.summary,
      ).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 1,
      });
      expect(onSnapshot).toHaveBeenCalledWith({ rows: [rowA], arrivals: [] });

      // Switching to user-b resets the overlay cleanly.
      const clientB = new ControlledWsStreamClient();
      const closeB = openCloudNotificationsStream(
        reconnectEngine,
        clientB,
        "user-b",
        null,
        null,
      );
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.entryClears,
      ).toEqual({});
      // Late cross-account confirmation for user-a is ignored on user-b.
      useCloudNotificationsStore.getState().confirmEntryClearOverlay({
        entryId: "entry-a",
        version: 20,
        accountId: "user-a",
        overlayEpoch: useCloudNotificationsStore.getState().overlayEpoch,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.entryClears,
      ).toEqual({});

      closeA();
      closeA2();
      closeB();
    });

    it("expires overlays after CLOUD_MUTATION_OVERLAY_TTL_MS so a stalled feed never masks server truth forever", () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 10,
      });

      const scope = captureCloudBulkClearScope(
        useCloudNotificationsStore.getState(),
      );
      store.confirmBulkClearOverlay({
        scope,
        version: 15,
        accountId: null,
        overlayEpoch: useCloudNotificationsStore.getState().overlayEpoch,
      });
      expect(useCloudNotificationsStore.getState().rows).toEqual({});

      // Hard TTL: even when no new snapshot arrives, advancing past the TTL
      // prunes the expired overlay and reprojects the last accepted snapshot.
      vi.advanceTimersByTime(CLOUD_MUTATION_OVERLAY_TTL_MS);
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entryId,
      ).toBe("entry-a");
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 1,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.bulkClears,
      ).toEqual([]);

      // A subsequent pre-clear snapshot at v11 must not re-report entry-a as a
      // brand-new arrival just because it had been hidden while the clear lived.
      const arrivals = store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 11,
      });
      expect(arrivals).toEqual([]);
    });

    it("does not report an expired clear as a new arrival when a later snapshot arrives before the timer", () => {
      vi.useFakeTimers();
      vi.setSystemTime(2_000_000);
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 10,
      });
      store.confirmEntryClearOverlay({
        entryId: "entry-a",
        version: 15,
        accountId: null,
        overlayEpoch: useCloudNotificationsStore.getState().overlayEpoch,
      });
      expect(useCloudNotificationsStore.getState().rows).toEqual({});

      // Jump system time past TTL without running timers, then apply v11.
      vi.setSystemTime(2_000_000 + CLOUD_MUTATION_OVERLAY_TTL_MS + 1);
      const arrivals = store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 11,
      });
      expect(arrivals).toEqual([]);
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entryId,
      ).toBe("entry-a");
    });

    it("settles overlapping entry read requests independently by token", () => {
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 10,
      });
      const overlayEpoch = useCloudNotificationsStore.getState().overlayEpoch;

      store.markReadLocally("entry-a", 100);
      store.beginEntryReadOverlay({
        entryId: "entry-a",
        readAt: 100,
        token: "manual-1",
        accountId: null,
        overlayEpoch,
      });
      store.beginEntryReadOverlay({
        entryId: "entry-a",
        readAt: 120,
        token: "activation-2",
        accountId: null,
        overlayEpoch,
      });

      // Manual read fails first; activation's pending overlay must remain active.
      store.dropEntryReadOverlay({
        entryId: "entry-a",
        token: "manual-1",
        accountId: null,
        overlayEpoch,
      });
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 11,
      });
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entry.readAt,
      ).toBe(120);

      // Once activation also fails, the next snapshot reconciles back to unread.
      store.dropEntryReadOverlay({
        entryId: "entry-a",
        token: "activation-2",
        accountId: null,
        overlayEpoch,
      });
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 12,
      });
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ]?.entry.readAt,
      ).toBeNull();
    });

    it("deduplicates equivalent clear-all scopes and reprojects from rawSnapshot without double-subtracting off-window counts", () => {
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      store.applySnapshot({
        rows: [rowA],
        // 1 visible (A) + 1 off-window (X).
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 10,
      });
      const overlayEpoch = useCloudNotificationsStore.getState().overlayEpoch;
      const scope = captureCloudBulkClearScope(
        useCloudNotificationsStore.getState(),
      );

      // Before either clear confirms, a newer off-window item Y arrives at v11.
      store.applySnapshot({
        rows: [rowA],
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
        version: 11,
      });

      store.confirmBulkClearOverlay({
        scope,
        version: 14,
        accountId: null,
        overlayEpoch,
      });
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 1,
      });

      // Second confirmation of the same captured scope must NOT subtract X again.
      store.confirmBulkClearOverlay({
        scope,
        version: 15,
        accountId: null,
        overlayEpoch,
      });
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 1,
      });
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.bulkClears,
      ).toHaveLength(1);
      expect(
        useCloudNotificationsStore.getState().mutationOverlay.bulkClears[0]
          ?.floor,
      ).toBe(15);
    });

    it("keeps a team's waiting review count in rows and counts through a confirmed clear-all, while ordinary rows are hidden", () => {
      const store = useCloudNotificationsStore.getState();
      const rowA = cloudFailureRow("entry-a", 10);
      const reviewPending: HostNotificationsCloudFeedRowV116 = {
        entryId: "review-pending-1",
        originHostId: "00000000-0000-0000-0000-000000000000",
        coalesceKey: "a2a-review-queue:env-1",
        entry: {
          id: "review-pending-1",
          updatedAt: 11,
          readAt: null,
          kind: "a2a.review.pending",
          sourceRef: null,
          severity: "needs_action",
          outcome: "completed",
          epicId: null,
          chatId: null,
          payload: {
            kind: "a2a_review_pending",
            environmentId: "env-1",
            pendingCount: 2,
            revision: 11,
          },
        },
        presentation: { epicTitle: null, chatTitle: null },
      };
      store.applySnapshot({
        rows: [rowA, reviewPending],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 10,
      });
      const overlayEpoch = useCloudNotificationsStore.getState().overlayEpoch;
      const scope = captureCloudBulkClearScope(
        useCloudNotificationsStore.getState(),
      );

      store.confirmBulkClearOverlay({
        scope,
        version: 12,
        accountId: null,
        overlayEpoch,
      });

      expect(useCloudNotificationsStore.getState().rows).toEqual({
        [cloudNotificationFeedId("review-pending-1")]: reviewPending,
      });
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    it("handles Object.prototype property names like constructor and __proto__ in entry overlays", () => {
      const store = useCloudNotificationsStore.getState();
      const constructorRow = cloudFailureRow("constructor", 10);
      const protoRow = cloudFailureRow("__proto__", 11);
      store.applySnapshot({
        rows: [constructorRow, protoRow],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 10,
      });

      const initialOverlay =
        useCloudNotificationsStore.getState().mutationOverlay;
      expect(isCloudEntryClearedInOverlay("constructor", initialOverlay)).toBe(
        false,
      );
      expect(
        hasConfirmedCloudEntryReadOverlay("constructor", initialOverlay),
      ).toBe(false);
      expect(isCloudEntryClearedInOverlay("__proto__", initialOverlay)).toBe(
        false,
      );

      const overlayEpoch = useCloudNotificationsStore.getState().overlayEpoch;
      store.markReadLocally("constructor", 100);
      store.beginEntryReadOverlay({
        entryId: "constructor",
        readAt: 100,
        token: "req-constructor",
        accountId: null,
        overlayEpoch,
      });
      store.confirmEntryReadOverlay({
        entryId: "constructor",
        version: 12,
        readAt: 100,
        token: "req-constructor",
        accountId: null,
        overlayEpoch,
      });
      store.confirmEntryClearOverlay({
        entryId: "__proto__",
        version: 12,
        accountId: null,
        overlayEpoch,
      });

      // Stale snapshot below v12 must keep constructor read and __proto__ cleared.
      store.applySnapshot({
        rows: [constructorRow, protoRow],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 11,
      });
      const stateAt11 = useCloudNotificationsStore.getState();
      expect(
        hasConfirmedCloudEntryReadOverlay(
          "constructor",
          stateAt11.mutationOverlay,
        ),
      ).toBe(true);
      expect(
        isCloudEntryClearedInOverlay("__proto__", stateAt11.mutationOverlay),
      ).toBe(true);
      expect(
        stateAt11.rows[cloudNotificationFeedId("constructor")]?.entry.readAt,
      ).toBe(100);
      expect(
        stateAt11.rows[cloudNotificationFeedId("__proto__")],
      ).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty("floor");

      // Snapshot at v12 settles both overlays cleanly.
      store.applySnapshot({
        rows: [
          {
            ...constructorRow,
            entry: { ...constructorRow.entry, readAt: 100 },
          },
        ],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
        version: 12,
      });
      const stateAt12 = useCloudNotificationsStore.getState();
      expect(Object.keys(stateAt12.mutationOverlay.entryReads)).toEqual([]);
      expect(Object.keys(stateAt12.mutationOverlay.entryClears)).toEqual([]);
    });

    it("retainRowsForNewSession drops unsent entity-read claims while keeping in-flight request and confirmed overlays", () => {
      const store = useCloudNotificationsStore.getState();
      const rowSent = cloudFailureRow("entry-sent", 10);
      const rowUnsent = cloudFailureRow("entry-unsent", 11);
      const rowConfirmed = cloudFailureRow("entry-confirmed", 12);
      store.applySnapshot({
        rows: [rowSent, rowUnsent, rowConfirmed],
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
        version: 10,
      });
      const overlayEpoch = useCloudNotificationsStore.getState().overlayEpoch;

      // Driver claims both entry-sent and entry-unsent; only entry-sent has an
      // in-flight RPC token before the relay switches sessions.
      store.beginEntityRead(["entry-sent", "entry-unsent"], 500);
      store.beginEntryReadOverlay({
        entryId: "entry-sent",
        readAt: 500,
        token: "cloud-entry-read-1",
        accountId: null,
        overlayEpoch,
      });
      store.confirmEntryReadOverlay({
        entryId: "entry-confirmed",
        version: 12,
        readAt: 400,
        token: null,
        accountId: null,
        overlayEpoch,
      });

      store.retainRowsForNewSession();

      // Replacement session lands v11 where all three rows are still unread.
      // entry-unsent must return to unread so the replacement driver retries it;
      // entry-sent (in-flight RPC) and entry-confirmed (v12 floor) stay read.
      store.applySnapshot({
        rows: [rowSent, rowUnsent, rowConfirmed],
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
        version: 11,
      });
      const state = useCloudNotificationsStore.getState();
      expect(
        state.rows[cloudNotificationFeedId("entry-unsent")]?.entry.readAt,
      ).toBeNull();
      expect(
        state.rows[cloudNotificationFeedId("entry-sent")]?.entry.readAt,
      ).toBe(500);
      expect(
        state.rows[cloudNotificationFeedId("entry-confirmed")]?.entry.readAt,
      ).toBe(400);
      expect(state.summary).toEqual({
        totalCount: 3,
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    it("decrements unreadCount and attentionCount when markReadLocally marks an unread collab.invited row read", () => {
      const store = useCloudNotificationsStore.getState();
      store.applySnapshot({
        rows: [
          cloudFailureRow("entry-failure", 10),
          collabInviteRow({
            entryId: "entry-invite",
            epicId: "epic-1",
            readAt: null,
          }),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 10,
      });

      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-invite")
        ]?.entry.readAt,
      ).toBeNull();
      store.markReadLocally("entry-invite", 100);
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-invite")
        ]?.entry.readAt,
      ).toBe(100);
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 2,
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    it("decrements unreadCount and attentionCount when beginEntityRead marks an unread collab.invited row read", () => {
      const store = useCloudNotificationsStore.getState();
      store.applySnapshot({
        rows: [
          cloudFailureRow("entry-failure", 10),
          collabInviteRow({
            entryId: "entry-invite",
            epicId: "epic-1",
            readAt: null,
          }),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 10,
      });

      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-invite")
        ]?.entry.readAt,
      ).toBeNull();
      store.beginEntityRead(["entry-invite"], 200);
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-invite")
        ]?.entry.readAt,
      ).toBe(200);
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 2,
        unreadCount: 1,
        attentionCount: 1,
      });
    });
  });
});
