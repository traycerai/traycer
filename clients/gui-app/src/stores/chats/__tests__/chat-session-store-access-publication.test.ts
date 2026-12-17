import { describe, expect, it } from "vitest";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  createChatSessionStore,
  effectiveChatAccessVerdict,
  effectiveChatRole,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  createPublishedChatSessionHandle,
  publishedChatSessionState,
} from "@/lib/chats/published-chat-session";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

const EPIC_ID = "epic-access-verdict";
const CHAT_ID = "chat-access-verdict";
const OWNER_ID = "owner-access-verdict";
const HOST_ID = "host-access-verdict";

interface VerdictFields {
  readonly chatRole: ChatRoleFact;
  readonly accessVerdict: ChatAccessVerdict;
  readonly publication: ChatPublicationFact;
}

interface SessionStoreHarness {
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
  setAccessPublicationProtocolSupported(supported: boolean): void;
}

function createHarness(protocolSupported: boolean): SessionStoreHarness {
  let supported = protocolSupported;
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        accessPublicationProtocolSupported: () => supported,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
    setAccessPublicationProtocolSupported: (nextSupported) => {
      supported = nextSupported;
    },
  };
}

function baseChat(): Chat {
  return {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
    title: "Chat",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: [],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

const DERIVED: ChatTranscriptDerived = {
  latestAssistantUsage: null,
  pinnedTodo: null,
  pinnedTaskTodoItems: [],
  latestForkableAssistantMessageId: null,
  restorableSetupInterruption: null,
  interviewAnswerability: [],
  latestAssistantAuthFailureTurnKey: null,
  setupCardWindows: [],
};

function emitLegacySnapshot(
  callbacks: ChatStreamCallbacks,
  fields: VerdictFields | null,
): void {
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: baseChat(),
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      ...(fields === null ? {} : fields),
    },
  });
}

function emitWindowedSnapshot(
  callbacks: ChatStreamCallbacks,
  fields: VerdictFields | null,
): void {
  callbacks.onWindowedSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 1,
      rowCount: 0,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [], events: [] },
      derived: DERIVED,
      ...(fields === null ? {} : fields),
    },
  });
}

describe("ChatSessionStore access & publication verdicts", () => {
  it("starts pending before any connection handshake or snapshot lands", () => {
    const harness = createHarness(true);
    const state = harness.handle.store.getState();

    expect(state.chatRole).toEqual({ kind: "pending" });
    expect(state.accessVerdict).toEqual({ kind: "pending" });
    expect(state.publication).toBeNull();
    expect(effectiveChatAccessVerdict(state)).toEqual({ kind: "pending" });
    expect(effectiveChatRole(state)).toEqual({ kind: "pending" });
    harness.handle.dispose();
  });

  it("emits unavailable('older-host') only once status becomes 'open' with < 1.63, and keeps it across a < 1.63 snapshot", () => {
    const harness = createHarness(false);
    const callbacks = harness.callbacks();

    callbacks.onConnectionStatus("connecting", null, null, null);
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "pending",
      },
    );

    callbacks.onConnectionStatus("reconnecting", null, null, null);
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "pending",
      },
    );

    callbacks.onConnectionStatus("open", null, null, null);
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "unavailable",
        reason: "older-host",
      },
    );
    expect(effectiveChatRole(harness.handle.store.getState())).toEqual({
      kind: "unavailable",
      reason: "missing-chat-facts",
    });

    emitLegacySnapshot(callbacks, null);
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "unavailable",
        reason: "older-host",
      },
    );

    harness.setAccessPublicationProtocolSupported(true);
    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onConnectionStatus("open", null, null, null);
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "pending",
      },
    );

    emitLegacySnapshot(callbacks, {
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "allowed",
      },
    );
    harness.handle.dispose();
  });

  describe.each([
    ["legacy snapshot", emitLegacySnapshot],
    ["windowed snapshot", emitWindowedSnapshot],
  ] as const)("epoch gating and fail-closed defaults on %s", (_name, emit) => {
    it("resets effective verdict & role to pending across reconnect until the new connection epoch snapshot arrives", () => {
      const harness = createHarness(true);
      const callbacks = harness.callbacks();

      callbacks.onConnectionStatus("open", null, null, null);
      emit(callbacks, {
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      });
      expect(
        effectiveChatAccessVerdict(harness.handle.store.getState()),
      ).toEqual({ kind: "allowed" });
      expect(effectiveChatRole(harness.handle.store.getState())).toEqual({
        kind: "bot",
      });

      callbacks.onConnectionStatus("reconnecting", null, null, null);
      expect(
        effectiveChatAccessVerdict(harness.handle.store.getState()),
      ).toEqual({ kind: "pending" });
      expect(effectiveChatRole(harness.handle.store.getState())).toEqual({
        kind: "pending",
      });

      callbacks.onConnectionStatus("open", null, null, null);
      expect(
        effectiveChatAccessVerdict(harness.handle.store.getState()),
      ).toEqual({ kind: "pending" });

      // Stale-epoch accessPublicationChanged before the new epoch's snapshot is ignored.
      callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      });
      expect(
        effectiveChatAccessVerdict(harness.handle.store.getState()),
      ).toEqual({ kind: "pending" });

      emit(callbacks, {
        chatRole: { kind: "thread" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: {
          kind: "owed",
          reason: "unlabelled",
          disposition: "retryable",
        },
      });
      const updated = harness.handle.store.getState();
      expect(effectiveChatAccessVerdict(updated)).toEqual({
        kind: "refused",
        code: "not-owner",
      });
      expect(effectiveChatRole(updated)).toEqual({ kind: "thread" });
      expect(updated.publication).toEqual({
        kind: "owed",
        reason: "unlabelled",
        disposition: "retryable",
      });
      harness.handle.dispose();
    });

    it("fails closed to unavailable('missing-chat-facts') when a >= 1.63 snapshot omits verdict fields", () => {
      const harness = createHarness(true);
      const callbacks = harness.callbacks();

      callbacks.onConnectionStatus("open", null, null, null);
      emit(callbacks, null);

      const state = harness.handle.store.getState();
      expect(effectiveChatAccessVerdict(state)).toEqual({
        kind: "unavailable",
        reason: "missing-chat-facts",
      });
      expect(effectiveChatRole(state)).toEqual({
        kind: "unavailable",
        reason: "missing-chat-facts",
      });
      expect(state.publication).toEqual({
        kind: "unavailable",
        reason: "missing-chat-facts",
      });
      harness.handle.dispose();
    });
  });

  it("applies accessPublicationChanged for matching epicId & chatId on the settled epoch and ignores other chats", () => {
    const harness = createHarness(true);
    const callbacks = harness.callbacks();

    callbacks.onConnectionStatus("open", null, null, null);
    emitLegacySnapshot(callbacks, {
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "unavailable", reason: "read-error" },
      publication: { kind: "unavailable", reason: "read-error" },
    });

    callbacks.onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: "other-chat",
      chatRole: { kind: "agent" },
      accessVerdict: { kind: "refused", code: "agent" },
      publication: { kind: "published" },
    });
    expect(effectiveChatAccessVerdict(harness.handle.store.getState())).toEqual(
      {
        kind: "unavailable",
        reason: "read-error",
      },
    );

    callbacks.onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
    const recovered = harness.handle.store.getState();
    expect(effectiveChatAccessVerdict(recovered)).toEqual({ kind: "allowed" });
    expect(effectiveChatRole(recovered)).toEqual({ kind: "bot" });
    expect(recovered.publication).toEqual({ kind: "published" });
    harness.handle.dispose();
  });

  it("gives published copies an inapplicable accessVerdict and published publication fact", () => {
    const state = publishedChatSessionState({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: OWNER_ID,
      title: "Published bot",
      createdAt: 1,
      updatedAt: 2,
      chatKind: "bot",
      conversion: { messages: [], events: [], unreadableCount: 0 },
    });
    expect(state.accessVerdict).toEqual({ kind: "inapplicable" });
    expect(effectiveChatAccessVerdict(state)).toEqual({ kind: "inapplicable" });
    expect(effectiveChatRole(state)).toEqual({ kind: "bot" });
    expect(state.publication).toEqual({ kind: "published" });

    const unlabelledHandle = createPublishedChatSessionHandle({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: OWNER_ID,
      title: "Published unlabelled",
      createdAt: 1,
      updatedAt: 2,
      chatKind: null,
      conversion: { messages: [], events: [], unreadableCount: 0 },
    });
    const unlabelledState = unlabelledHandle.store.getState();
    expect(effectiveChatAccessVerdict(unlabelledState)).toEqual({
      kind: "inapplicable",
    });
    expect(effectiveChatRole(unlabelledState)).toEqual({ kind: "pending" });
    unlabelledHandle.dispose();
  });
});
