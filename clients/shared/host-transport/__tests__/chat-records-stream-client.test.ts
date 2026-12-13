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
  ChatRecordSummaryStreamV16,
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
  type ChatRecordsStreamCapability,
} from "../chat-records-stream-client";
import { WsStreamClient } from "../ws-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

class StubSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler = () => undefined;
  private statusChangeHandler: StatusChangeHandler = () => undefined;
  negotiatedSchemaVersion: SchemaVersion | null = null;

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
  overrides: Partial<ChatRecordSummaryStreamV16>,
): ChatRecordSummaryStreamV16 {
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
  /** The third `onDelta` argument, one entry per delivered delta. */
  readonly capabilities: ChatRecordsStreamCapability[];
  readonly client: ChatRecordsStreamClient;
  readonly statuses: StatusCall[];
  readonly wsStreamClient: WsStreamClient<typeof hostStreamRpcRegistry>;
}

function harness(): Harness {
  const session = new StubSession();
  const wsStreamClient = makeWsStreamClient(session);
  const deltas: ChatRecordDelta[] = [];
  const listRevisions: RecordListRevision[] = [];
  const capabilities: ChatRecordsStreamCapability[] = [];
  const statuses: StatusCall[] = [];
  const client = new ChatRecordsStreamClient({
    wsStreamClient,
    callbacks: {
      onDelta: (delta, listRevision, capability) => {
        deltas.push(delta);
        listRevisions.push(listRevision);
        capabilities.push(capability);
      },
      onConnectionStatus: (status, reason) => statuses.push({ status, reason }),
    },
  });
  return {
    session,
    deltas,
    listRevisions,
    capabilities,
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
      record,
    });
    h.session.emitFrame({
      kind: "remove",
      hasBinaryPayload: false,
      epicId: "epic-2",
      chatId: "chat-b",
      listRevision: removeStamp,
      reason: "revoked",
    });

    expect(h.deltas).toEqual([
      { kind: "upsert", epicId: "epic-1", record },
      {
        kind: "remove",
        epicId: "epic-2",
        chatId: "chat-b",
        reason: "revoked",
      },
    ]);
    expect(h.listRevisions).toEqual([upsertStamp, removeStamp]);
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
      record: row({ chatId: "chat-a", revision: 9 }),
    });
    h.session.emitFrame({
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-a",
      revision: 1,
      listRevision: listRevision({ revision: 6 }),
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
      listRevision: listRevision({ revision: 5 }),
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
    });
    expect(h.deltas).toEqual([]);
    h.client.close();
  });

  it("treats pong as inert - the transport owns the heartbeat", () => {
    const h = harness();
    h.session.emitFrame({ kind: "pong", hasBinaryPayload: false });
    expect(h.deltas).toEqual([]);
    expect(h.listRevisions).toEqual([]);
    h.client.close();
  });

  describe("the row's `pendingMove` - a terminal agent the host is still converting", () => {
    function upsertWith(
      record: Partial<ChatRecordSummaryStreamV16>,
    ): Parameters<ServerFrameHandler>[0] {
      const row16 = row({ chatId: "chat-a", revision: 7, ...record });
      return {
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
        record: row16,
      };
    }

    it("delivers `pendingMove: true` on an upsert", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
      h.session.emitFrame(upsertWith({ pendingMove: true }));

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.pendingMove).toBe(true);
      h.client.close();
    });

    it("drops an upsert whose row omits `pendingMove`, instead of reading it as settled", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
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
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
      const head = headStamp({ publishedAt: 42 });
      const record = row({ chatId: "chat-a", revision: 7, head });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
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
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
      const record = row({ chatId: "chat-a", revision: 7, head: null });
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 5 }),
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
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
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
        record,
      });

      expect(h.deltas).toEqual([]);
      h.client.close();
    });
  });

  describe("the stamped frames - one arm for the installed minor, nothing absorbed", () => {
    it("delivers no delta at all for a `pong` - a liveness frame, not a record change", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
      h.session.emitFrame({ kind: "pong", hasBinaryPayload: false });
      expect(h.deltas).toEqual([]);
      expect(h.listRevisions).toEqual([]);
      h.client.close();
    });

    it("validates listRevision rather than discarding it - a malformed one drops the frame", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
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
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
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

  describe("the @1.7 chat row - the public id", () => {
    function upsertWithPublicId(
      publicId: string | null,
    ): Parameters<ServerFrameHandler>[0] {
      return {
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        record: {
          ...row({ chatId: "chat-a", revision: 7 }),
          publicId,
        },
      };
    }

    it.each(["agt-public-1", null])(
      "delivers `publicId` %j on a chat upsert at @1.7",
      (publicId) => {
        const h = harness();
        h.session.negotiatedSchemaVersion = { major: 1, minor: 7 };
        h.session.emitFrame(upsertWithPublicId(publicId));

        expect(h.deltas).toHaveLength(1);
        const delta = h.deltas[0];
        if (delta.kind !== "upsert") throw new Error("expected upsert");
        // The key's presence is what says the frame stated it, a null included.
        expect(delta.record).toHaveProperty("publicId", publicId);
        h.client.close();
      },
    );

    it("strips `publicId` at @1.6 - the older schema has no field for it", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 6 };
      h.session.emitFrame(upsertWithPublicId("agt-public-1"));

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record).not.toHaveProperty("publicId");
      h.client.close();
    });
  });

  describe("the @1.10 chat row - the description", () => {
    function upsertWithDescription(): Parameters<ServerFrameHandler>[0] {
      return {
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        record: {
          ...row({ chatId: "chat-a", revision: 7 }),
          publicId: null,
          description: "Triages new issues",
        },
      };
    }

    it("delivers `description` on a chat upsert at @1.10", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 10 };
      h.session.emitFrame(upsertWithDescription());

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record.description).toBe("Triages new issues");
      h.client.close();
    });

    it("strips `description` at @1.9 - the older schema has no field for it", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 9 };
      h.session.emitFrame(upsertWithDescription());

      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record).not.toHaveProperty("description");
      h.client.close();
    });
  });

  describe("the @1.11 chat row - anchorRemovedAt", () => {
    function upsertWith(
      extra: { anchorRemovedAt: number } | Record<string, never>,
    ): Parameters<ServerFrameHandler>[0] {
      return {
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        record: {
          ...row({ chatId: "chat-a", revision: 7 }),
          publicId: null,
          ...extra,
        },
      };
    }

    function deliveredRecord(
      minor: number,
      frame: Parameters<ServerFrameHandler>[0],
    ) {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor };
      h.session.emitFrame(frame);
      expect(h.deltas).toHaveLength(1);
      const delta = h.deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      h.client.close();
      return delta.record;
    }

    it("delivers `anchorRemovedAt` on a chat upsert at @1.11", () => {
      expect(
        deliveredRecord(11, upsertWith({ anchorRemovedAt: 9 })).anchorRemovedAt,
      ).toBe(9);
    });

    it("strips `anchorRemovedAt` at @1.10", () => {
      expect(
        deliveredRecord(10, upsertWith({ anchorRemovedAt: 9 })),
      ).not.toHaveProperty("anchorRemovedAt");
    });

    it("reports statesAnchorRemoved true from @1.11 and false below it", () => {
      for (const [minor, expected] of [
        [11, true],
        [10, false],
        [9, false],
        [6, false],
      ] as const) {
        const h = harness();
        h.session.negotiatedSchemaVersion = { major: 1, minor };
        h.session.emitFrame(upsertWith({}));
        expect(h.capabilities).toEqual([{ statesAnchorRemoved: expected }]);
        h.client.close();
      }
    });

    it("tells a @1.10 omission from a @1.11 withdrawal on one session across a renegotiation", () => {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor: 11 };
      h.session.emitFrame(upsertWith({ anchorRemovedAt: 9 }));
      h.session.negotiatedSchemaVersion = { major: 1, minor: 10 };
      h.session.emitFrame(upsertWith({}));
      h.session.negotiatedSchemaVersion = { major: 1, minor: 11 };
      h.session.emitFrame(upsertWith({}));

      expect(h.deltas).toHaveLength(3);
      const records = h.deltas.map((delta) => {
        if (delta.kind !== "upsert") throw new Error("expected upsert");
        return delta.record;
      });
      expect(records[0].anchorRemovedAt).toBe(9);
      expect(records[1]).not.toHaveProperty("anchorRemovedAt");
      expect(records[2]).not.toHaveProperty("anchorRemovedAt");
      expect(h.capabilities).toEqual([
        { statesAnchorRemoved: true },
        { statesAnchorRemoved: false },
        { statesAnchorRemoved: true },
      ]);
      h.client.close();
    });
  });

  describe("the @1.12 chat row - lastReplyAt", () => {
    function delivered(minor: number, lastReplyAt: number | null) {
      const h = harness();
      h.session.negotiatedSchemaVersion = { major: 1, minor };
      h.session.emitFrame({
        kind: "upsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-a",
        revision: 7,
        listRevision: listRevision({ revision: 12 }),
        record: {
          ...row({ chatId: "chat-a", revision: 7 }),
          publicId: null,
          lastReplyAt,
        },
      });
      h.client.close();
      return h.deltas;
    }

    it("delivers `lastReplyAt` as a time and as null on a chat upsert at @1.12", () => {
      for (const lastReplyAt of [9, null]) {
        const deltas = delivered(12, lastReplyAt);
        expect(deltas).toHaveLength(1);
        const delta = deltas[0];
        if (delta.kind !== "upsert") throw new Error("expected upsert");
        expect(delta.record.lastReplyAt).toBe(lastReplyAt);
      }
    });

    it("strips `lastReplyAt` at @1.11", () => {
      const deltas = delivered(11, 9);
      expect(deltas).toHaveLength(1);
      const delta = deltas[0];
      if (delta.kind !== "upsert") throw new Error("expected upsert");
      expect(delta.record).not.toHaveProperty("lastReplyAt");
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
