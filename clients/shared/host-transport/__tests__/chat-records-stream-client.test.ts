/**
 * `host.chatRecords.subscribe`'s typed client.
 *
 * The class owns exactly one thing - turning wire envelopes into typed deltas -
 * so that is what these pin: the two ops arrive intact and in order, control
 * frames are inert, and a frame this build cannot parse is DROPPED rather than
 * guessed at (the removal-reason enum is closed for precisely that reason).
 *
 * Ablation: delete the `safeParse` guard and the unknown-reason case below
 * delivers a `remove` whose reason is a string no consumer has a branch for -
 * a tab that silently renders nothing instead of falling back to the poll.
 */
import { describe, expect, it, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  ChatRecordHeadStamp,
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryStreamV116,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
} from "../i-stream-session";
import {
  CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING,
  ChatRecordsStreamClient,
  type ChatRecordDelta,
} from "../chat-records-stream-client";
import { WsStreamClient } from "../ws-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

class StubSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler = () => undefined;
  private statusChangeHandler: StatusChangeHandler = () => undefined;
  negotiatedSchemaVersion: SchemaVersion | null = {
    major: 1,
    minor: CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING,
  };

  readonly close = vi.fn();

  sendClientFrame(): void {}

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.negotiatedSchemaVersion;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}

  emitFrame(frame: Parameters<ServerFrameHandler>[0]): void {
    this.serverFrameHandler(frame, null);
  }

  emitStatus(
    status: Parameters<StatusChangeHandler>[0],
    reason: StreamCloseReason | null,
  ): void {
    this.statusChangeHandler(status, reason, null, null);
  }
}

function makeWsStreamClient(
  session: IStreamSession,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  const client = new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => null,
    hostId: null,
    bearer: () => null,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: {
      create: () => {
        throw new Error("unexpected WebSocket creation");
      },
    },
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
  vi.spyOn(client, "subscribe").mockReturnValue(session);
  return client;
}

function row(
  overrides: Partial<ChatRecordSummaryStreamV116>,
): ChatRecordSummaryStreamV116 {
  return {
    chatId: "chat-1",
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: "A chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 3,
    visibility: "private",
    origin: "own",
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    parentKind: "none",
    evicted: false,
    ...overrides,
  };
}

function headStamp(
  overrides: Partial<ChatRecordHeadStamp>,
): ChatRecordHeadStamp {
  return {
    headSha256: "a".repeat(64),
    throughRecordSeq: 5,
    publishedAt: 1_000,
    ...overrides,
  };
}

interface StatusCall {
  readonly status: StreamConnectionStatus;
  readonly reason: StreamCloseReason | null;
}

interface Harness {
  readonly session: StubSession;
  readonly deltas: ChatRecordDelta[];
  /**
   * The second `onDelta` argument, one entry per delivered delta - kept
   * alongside `deltas` (not merged into it) because `listRevision` is a fact
   * about the ENVELOPE, not the delta, exactly as the production callback
   * type keeps them apart.
   */
  readonly listRevisions: RecordListRevision[];
  readonly shortListRevisions: (RecordListRevision | null)[];
  readonly onDecodeLoss: () => void;
  readonly client: ChatRecordsStreamClient;
  readonly statuses: StatusCall[];
  readonly wsStreamClient: WsStreamClient<typeof hostStreamRpcRegistry>;
}

function harness(): Harness {
  const session = new StubSession();
  const wsStreamClient = makeWsStreamClient(session);
  const deltas: ChatRecordDelta[] = [];
  const listRevisions: RecordListRevision[] = [];
  const shortListRevisions: (RecordListRevision | null)[] = [];
  const onDecodeLoss = vi.fn();
  const statuses: StatusCall[] = [];
  const client = new ChatRecordsStreamClient({
    wsStreamClient,
    callbacks: {
      onDelta: (delta, listRevision, shortListRevision) => {
        deltas.push(delta);
        listRevisions.push(listRevision);
        shortListRevisions.push(shortListRevision);
      },
      onDecodeLoss,
      onConnectionStatus: (status, reason) => statuses.push({ status, reason }),
    },
  });
  return {
    session,
    deltas,
    listRevisions,
    shortListRevisions,
    onDecodeLoss,
    client,
    statuses,
    wsStreamClient,
  };
}

function listRevision(
  overrides: Partial<RecordListRevision>,
): RecordListRevision {
  return { epoch: "epoch-1", revision: 1, ...overrides };
}

/** Never equal to a whole list's stamp, so a case sees which one it was given. */
const withoutAgentsRevision: RecordListRevision = {
  epoch: "epoch-without-agents",
  revision: 1,
};

describe("ChatRecordsStreamClient", () => {
  it("subscribes to the host-scoped method with an empty open request", () => {
    const h = harness();
    expect(h.wsStreamClient.subscribe).toHaveBeenCalledWith(
      "host.chatRecords.subscribe",
      {},
    );
    h.client.close();
  });

  it("delivers upsert and remove as typed deltas, each naming its epic and carrying its list stamp", () => {
    const h = harness();
    const record = row({ chatId: "chat-a", revision: 7 });
    const upsertStamp = listRevision({ revision: 5 });
    const removeStamp = listRevision({ revision: 6 });
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-a",
      revision: 7,
      listRevision: upsertStamp,
      listRevisionWithoutAgents: withoutAgentsRevision,
      record,
    });
    h.session.emitFrame({
      kind: "remove",
      hasBinaryPayload: false,
      epicId: "epic-2",
      chatId: "chat-b",
      ownerUserId: "user-a",
      originHostId: "host-1",
      ownerEpoch: 4,
      listRevision: removeStamp,
      listRevisionWithoutAgents: withoutAgentsRevision,
      reason: "moved",
    });

    expect(h.deltas).toEqual([
      { kind: "upsert", epicId: "epic-1", record },
      {
        kind: "remove",
        epicId: "epic-2",
        chatId: "chat-b",
        ownerUserId: "user-a",
        originHostId: "host-1",
        ownerEpoch: 4,
        reason: "moved",
      },
    ]);
    expect(h.listRevisions).toEqual([upsertStamp, removeStamp]);
    expect(h.shortListRevisions).toEqual([
      withoutAgentsRevision,
      withoutAgentsRevision,
    ]);
    h.client.close();
  });

  it("drops an upsert whose envelope disagrees with the row it carries", () => {
    // The contract's envelope invariant, exercised through this client: a
    // frame addressing one chat while carrying another's row (or ordering by a
    // revision the row does not hold) is refused outright, not guessed at.
    const h = harness();
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-OTHER",
      revision: 9,
      listRevision: listRevision({ revision: 5 }),
      listRevisionWithoutAgents: withoutAgentsRevision,
      record: row({ chatId: "chat-a", revision: 9 }),
    });
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-a",
      revision: 1,
      listRevision: listRevision({ revision: 6 }),
      listRevisionWithoutAgents: withoutAgentsRevision,
      record: row({ chatId: "chat-a", revision: 9 }),
    });
    expect(h.deltas).toEqual([]);
    h.client.close();
  });

  it("carries a FOREIGN row through untouched - origin is host-stated, not re-derived", () => {
    const h = harness();
    const foreign = row({
      chatId: "chat-foreign",
      originHostId: "host-2",
      origin: "foreign",
      visibility: "task",
      archived: true,
      // The shape a foreign archived row really has: the cloud row carries the
      // boolean and no timestamp, so anything deriving archived-ness from
      // `archivedAt` alone would read this as active.
      archivedAt: null,
    });
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-foreign",
      revision: foreign.revision,
      listRevision: listRevision({ revision: 5 }),
      listRevisionWithoutAgents: withoutAgentsRevision,
      record: foreign,
    });

    expect(h.deltas).toEqual([
      { kind: "upsert", epicId: "epic-1", record: foreign },
    ]);
    h.client.close();
  });

  it("drops a frame this build cannot parse instead of guessing at it", () => {
    const h = harness();
    // A removal reason from a later, widened minor. The enum is CLOSED, so the
    // honest answer is to deliver nothing and let the poll - which still sees
    // the row leave the host's list - keep the table correct.
    h.session.emitFrame({
      kind: "remove",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-a",
      ownerUserId: "user-a",
      originHostId: "host-1",
      ownerEpoch: 0,
      listRevision: listRevision({ revision: 5 }),
      listRevisionWithoutAgents: withoutAgentsRevision,
      reason: "quarantined",
    });
    // A malformed upsert (no row) is the same class of answer.
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-a",
      revision: 1,
      listRevision: listRevision({ revision: 6 }),
      listRevisionWithoutAgents: withoutAgentsRevision,
    });
    expect(h.deltas).toEqual([]);
    expect(h.onDecodeLoss).toHaveBeenCalledTimes(2);
    h.client.close();
  });

  it("treats pong as inert - the transport owns the heartbeat", () => {
    const h = harness();
    h.session.emitFrame({ kind: "pong", hasBinaryPayload: false });
    expect(h.deltas).toEqual([]);
    expect(h.listRevisions).toEqual([]);
    expect(h.onDecodeLoss).not.toHaveBeenCalled();
    h.client.close();
  });

  describe("the row's `pendingMove` - a terminal agent the host is still converting", () => {
    function upsertWith(
      record: Partial<ChatRecordSummaryStreamV112>,
    ): Parameters<ServerFrameHandler>[0] {
      const row16 = row({ chatId: "chat-a", revision: 7, ...record });
      return {
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record: row16,
      };
    }

    it("delivers `pendingMove: true` on an upsert", () => {
      const h = harness();
      h.session.emitFrame(upsertWith({ pendingMove: true }));

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.pendingMove).toBe(true);
      h.client.close();
    });

    it("drops an upsert whose row omits `pendingMove`, instead of reading it as settled", () => {
      const h = harness();
      const frame = upsertWith({});
      if (frame.kind !== "upsert") throw new Error("expected upsert");
      const { pendingMove: _omitted, ...withoutPendingMove } = row({
        chatId: "chat-a",
        revision: 7,
      });
      h.session.emitFrame({ ...frame, record: withoutPendingMove });

      expect(h.deltas).toEqual([]);
      h.client.close();
    });
  });

  describe("the chat `head`", () => {
    it("delivers the row's `head` verbatim", () => {
      const h = harness();
      const head = headStamp({ publishedAt: 42 });
      const record = row({ chatId: "chat-a", revision: 7, head });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record,
      });

      expect(h.deltas).toEqual([{ kind: "upsert", epicId: "epic-1", record }]);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.head).toEqual(head);
      h.client.close();
    });

    it("passes `head: null` through - the host's positive 'no publication' statement", () => {
      const h = harness();
      const record = row({ chatId: "chat-a", revision: 7, head: null });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record,
      });

      expect(h.deltas).toEqual([{ kind: "upsert", epicId: "epic-1", record }]);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.head).toBeNull();
      h.client.close();
    });

    it("drops a frame whose `head` is malformed, instead of guessing at it", () => {
      const h = harness();
      const record = row({
        chatId: "chat-a",
        revision: 7,
        // Uppercase digest - the sha256 hex schema is `[0-9a-f]{64}`, closed.
        head: headStamp({ headSha256: "A".repeat(64) }),
      });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record,
      });

      expect(h.deltas).toEqual([]);
      h.client.close();
    });
  });

  describe("the stamped frames - one arm for the installed minor, nothing absorbed", () => {
    it("delivers no delta at all for a `pong` - a liveness frame, not a record change", () => {
      const h = harness();
      h.session.emitFrame({ kind: "pong", hasBinaryPayload: false });
      expect(h.deltas).toEqual([]);
      expect(h.listRevisions).toEqual([]);
      h.client.close();
    });

    it("validates listRevision rather than discarding it - a malformed one drops the frame", () => {
      const h = harness();
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        // `recordListEpochSchema` is `min(1)`: an empty epoch is
        // unrepresentable, because two of them would compare equal and license
        // the stale `unchanged` the field exists to prevent.
        listRevision: { epoch: "", revision: 7 },
        listRevisionWithoutAgents: withoutAgentsRevision,
        record: row({ chatId: "chat-a", revision: 7 }),
      });

      expect(h.deltas).toEqual([]);
      h.client.close();
    });

    it("drops a minor above this build's ceiling instead of parsing it with the newest arm", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = {
        major: 1,
        minor: CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING + 1,
      };
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record: row({ chatId: "chat-a", revision: 7 }),
      });

      // Dropped, and the poll carries the table meanwhile - this class's
      // declared degrade. The alternative is to succeed with the unknown
      // minor's fields stripped, which has no symptom at all.
      expect(h.deltas).toEqual([]);
      h.client.close();
    });

    it("parses every minor the registry installs - the ceiling is not allowed to lag", () => {
      // THE LOUD ARM. Registering a minor is an edit in the protocol package;
      // negotiation derives `min(mine, theirs)` from the registry and never
      // consults this client. Without this assertion a new minor is negotiated,
      // parsed by the arm below it, and silently stripped.
      expect(CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING).toBe(
        hostStreamRpcRegistry["host.chatRecords.subscribe"][1].latestMinor,
      );
    });
  });

  describe("the chat row - who started the chat", () => {
    it("delivers `starterUserId` on a chat upsert", () => {
      const h = harness();
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record: {
          ...row({ chatId: "chat-a", revision: 7 }),
          starterUserId: "starter-1",
        },
      });

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.starterUserId).toBe("starter-1");
      h.client.close();
    });
  });

  describe("chat record upserts and removals", () => {
    const external = {
      provider: "slack",
      conversationId: "conversation-1",
      title: "Release discussion",
      url: "https://app.slack.com/archives/C123/p456",
    } as const;

    it.each([12, 13])(
      "applies a negotiated @1.%s upsert with all its row fields",
      (minor) => {
        const h = harness();
        h.session.negotiatedSchemaVersion = { major: 1, minor };
        const {
          parentKind: _parentKind,
          evicted: _evicted,
          ...base
        } = row({ chatId: "chat-a", revision: 7 });
        const record = {
          ...base,
          publicId: "agt-public-1",
          threadOf: "chat-bot",
          chatKind: "thread",
          description: "Triages new issues",
          external,
          ownerEpoch: "unstated",
          ...(minor === 13 ? { firstMessageAt: 42 } : {}),
        } as const;
        h.session.emitFrame({
          kind: "upsert",
          hasBinaryPayload: false,
          epicId: "epic-1",
          chatId: record.chatId,
          revision: record.revision,
          listRevision: listRevision({ revision: 12 }),
          listRevisionWithoutAgents: withoutAgentsRevision,
          record,
        });

        expect(h.deltas).toEqual([
          { kind: "upsert", epicId: "epic-1", record },
        ]);
        h.client.close();
      },
    );

    it("drops a row that states no watermark, instead of reading it as the first copy", () => {
      const h = harness();
      const { ownerEpoch: _omitted, ...withoutWatermark } = row({
        chatId: "chat-a",
        revision: 7,
      });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record: withoutWatermark,
      });

      expect(h.deltas).toEqual([]);
      h.client.close();
    });

    it("drops a removal that names no origin host", () => {
      const h = harness();
      h.session.emitFrame({
        kind: "remove",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        ownerUserId: "user-a",
        ownerEpoch: 1,
        listRevision: listRevision({ revision: 5 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        reason: "deleted",
      });

      expect(h.deltas).toEqual([]);
      h.client.close();
    });
  });

  describe("a minor this build cannot apply", () => {
    it.each([
      ["@1.6", { major: 1, minor: 6 }],
      ["@1.11", { major: 1, minor: 11 }],
      ["an unsettled handshake", null],
    ])(
      "drops an upsert at %s, and the poll carries the table",
      (_name, version) => {
        const h = harness();
        h.session.negotiatedSchemaVersion = version;
        h.session.emitFrame({
          kind: "upsert",
          hasBinaryPayload: false,
          epicId: "epic-1",
          chatId: "chat-a",
          revision: 7,
          listRevision: listRevision({ revision: 12 }),
          listRevisionWithoutAgents: withoutAgentsRevision,
          record: row({ chatId: "chat-a", revision: 7 }),
        });

        expect(h.deltas).toEqual([]);
        h.client.close();
      },
    );
  });

  describe("the @1.15 chat row - what the parent is", () => {
    const { parentKind: _parentKind, ...parentRow } = row({
      chatId: "chat-a",
      revision: 7,
      parentChatId: "artifact-1",
    });

    function upsertOf(
      record: Extract<ChatRecordDelta, { kind: "upsert" }>["record"],
    ): Parameters<ServerFrameHandler>[0] {
      return {
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record,
      };
    }

    it("delivers `parentKind` on a chat upsert at @1.15", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 15 };
      h.session.emitFrame(
        upsertOf({ ...parentRow, parentKind: "deleted-artifact" }),
      );

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.parentKind).toBe("deleted-artifact");
      h.client.close();
    });

    it("parses at @1.14 with the field absent", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 14 };
      h.session.emitFrame(
        upsertOf({ ...parentRow, parentKind: "deleted-artifact" }),
      );

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record).not.toHaveProperty("parentKind");
      h.client.close();
    });

    it("drops a @1.15 frame that omits the required `parentKind`", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 15 };
      h.session.emitFrame(upsertOf(parentRow));

      expect(h.deltas).toEqual([]);
      h.client.close();
    });
  });

  describe("the @1.16 chat row - whether the records are here", () => {
    it("delivers `evicted` on a chat upsert at @1.16", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 16 };
      const record = row({ chatId: "chat-a", revision: 7, evicted: true });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        listRevisionWithoutAgents: withoutAgentsRevision,
        record,
      });

      expect(h.deltas).toEqual([{ kind: "upsert", epicId: "epic-1", record }]);
      h.client.close();
    });

    it("delivers a @1.15 frame as it is, with no `evicted`", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 15 };
      const { evicted: _evicted, ...record } = row({
        chatId: "chat-a",
        revision: 7,
      });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        record,
      });

      expect(h.deltas).toStrictEqual([
        { kind: "upsert", epicId: "epic-1", record },
      ]);
      h.client.close();
    });
  });

  it("reports connection status and closes its session idempotently", () => {
    const h = harness();
    const reason: StreamCloseReason = { kind: "caller" };
    h.session.emitStatus("reconnecting", null);
    h.session.emitStatus("closed", reason);
    expect(h.statuses).toEqual([
      { status: "reconnecting", reason: null },
      { status: "closed", reason },
    ]);

    h.client.close();
    h.client.close();
    expect(h.session.close).toHaveBeenCalledTimes(1);
  });
});

describe("first-message-without-time stream parsing", () => {
  /** A row as a host on a minor below the parent kind's sends it. */
  function rowBelowParentKind(): ChatRecordSummaryStreamV112 {
    const { parentKind: _parentKind, evicted: _evicted, ...rest } = row({});
    return rest;
  }

  function emitEvidence(h: Harness, minor: number, fact: object): void {
    h.session.negotiatedSchemaVersion = { major: 1, minor };
    const record = { ...rowBelowParentKind(), ...fact };
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: record.chatId,
      revision: record.revision,
      listRevision: listRevision({ revision: 12 }),
      listRevisionWithoutAgents: withoutAgentsRevision,
      record,
    });
  }

  it("delivers new 1.14 evidence and exact zero through the typed callback while 1.13 omits it", () => {
    const h = harness();
    emitEvidence(h, 13, { firstMessageWithoutTime: true });
    emitEvidence(h, 14, { firstMessageWithoutTime: true });
    emitEvidence(h, 14, { firstMessageAt: 0 });

    expect(h.deltas).toEqual([
      { kind: "upsert", epicId: "epic-1", record: rowBelowParentKind() },
      {
        kind: "upsert",
        epicId: "epic-1",
        record: { ...rowBelowParentKind(), firstMessageWithoutTime: true },
      },
      {
        kind: "upsert",
        epicId: "epic-1",
        record: { ...rowBelowParentKind(), firstMessageAt: 0 },
      },
    ]);
    expect(h.listRevisions).toEqual([
      listRevision({ revision: 12 }),
      listRevision({ revision: 12 }),
      listRevision({ revision: 12 }),
    ]);
    h.client.close();
  });
});
