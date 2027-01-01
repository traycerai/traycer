import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  CHAT_KIND_CONFLICT_CODE,
  CHAT_NOT_CHECKED_CODE,
  type ChatAccess,
  type ChatAccessVerdict,
  type ChatPersonWriteRefusal,
  type ChatPublicationFact,
  type ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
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

interface PreV163SnapshotOptions {
  readonly access?: ChatAccess;
  readonly chatKind?: ChatKind | null;
  readonly personWriteRefusal?: ChatPersonWriteRefusal | null;
}

interface SessionStoreHarness {
  readonly onAuthError: () => void;
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
  setAccessPublicationProtocolSupported(supported: boolean): void;
}

function createHarness(
  protocolSupported: boolean,
  servingHostId: string,
): SessionStoreHarness {
  const onAuthError = vi.fn();
  let supported = protocolSupported;
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    servingHostId,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError,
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
    onAuthError,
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
  preV163: PreV163SnapshotOptions | undefined,
): void {
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: baseChat(),
      access: preV163?.access ?? {
        role: "owner",
        ownerUserId: OWNER_ID,
        canAct: true,
      },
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
      ...(preV163?.chatKind === undefined
        ? {}
        : { chatKind: preV163.chatKind }),
      ...(preV163?.personWriteRefusal === undefined
        ? {}
        : { personWriteRefusal: preV163.personWriteRefusal }),
      ...(fields === null ? {} : fields),
    },
  });
}

function emitWindowedSnapshot(
  callbacks: ChatStreamCallbacks,
  fields: VerdictFields | null,
  preV163: PreV163SnapshotOptions | undefined,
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
      access: preV163?.access ?? {
        role: "owner",
        ownerUserId: OWNER_ID,
        canAct: true,
      },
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
      ...(preV163?.chatKind === undefined
        ? {}
        : { chatKind: preV163.chatKind }),
      ...(preV163?.personWriteRefusal === undefined
        ? {}
        : { personWriteRefusal: preV163.personWriteRefusal }),
      ...(fields === null ? {} : fields),
    },
  });
}

describe("ChatSessionStore access & publication verdicts", () => {
  afterEach(() => {
    resetNegotiatedManifests();
  });

  it.each([POOL_HOST_ID, HOST_ID])(
    "keeps sign-in recovery on an admitted stream served by %s outside a move",
    (servingHostId) => {
      const authority = mountTestSelectionAuthority({
        hosts: [fleetHost(HOST_ID, "remote")],
        readyComputers: [HOST_ID],
        authenticatedSessions: true,
        pool: "ready",
      });
      expect(authority.hasLiveTransport(servingHostId)).toBe(true);
      const harness = createHarness(false, servingHostId);
      try {
        const stream = harness.callbacks();
        stream.onConnectionStatus("open", null, null, null);
        stream.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "UNAUTHORIZED",
              reason: "Sign in again",
              retryable: false,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
        expect(harness.onAuthError).toHaveBeenCalledOnce();
        expect(harness.handle.store.getState().fatalClose?.code).toBe(
          "UNAUTHORIZED",
        );
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("starts pending before any connection handshake or snapshot lands", () => {
    const harness = createHarness(true, HOST_ID);
    const state = harness.handle.store.getState();

    expect(state.chatRole).toEqual({ kind: "pending" });
    expect(state.accessVerdict).toEqual({ kind: "pending" });
    expect(state.publication).toBeNull();
    expect(effectiveChatAccessVerdict(state)).toEqual({ kind: "pending" });
    expect(effectiveChatRole(state)).toEqual({ kind: "pending" });
    harness.handle.dispose();
  });

  it("stays pending on < 1.63 open until a snapshot lands, and derives pool, viewer, older-host, missing-chat-facts, and 1.52-1.62 personWrite verdicts", () => {
    // 1. Pool serving host on < 1.63 -> read-only-pool, never older-host.
    const poolHarness = createHarness(false, POOL_HOST_ID);
    const poolCallbacks = poolHarness.callbacks();
    poolCallbacks.onConnectionStatus("open", null, null, null);
    expect(
      effectiveChatAccessVerdict(poolHarness.handle.store.getState()),
    ).toEqual({ kind: "pending" });
    emitLegacySnapshot(poolCallbacks, null, {
      chatKind: "bot",
      personWriteRefusal: null,
    });
    expect(
      effectiveChatAccessVerdict(poolHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "read-only-pool" });
    expect(effectiveChatRole(poolHarness.handle.store.getState())).toEqual({
      kind: "bot",
    });
    expect(poolHarness.handle.store.getState().publication).toBeNull();
    poolHarness.handle.dispose();

    // 2. Non-owner or !canAct on < 1.63 -> refused('not-owner'), even when the
    //    serving host's handshake lacks `epic.retryChatMigration`.
    recordNegotiatedHostMethods(HOST_ID, ["epic.listChatRecords"]);
    const viewerHarness = createHarness(false, HOST_ID);
    const viewerCallbacks = viewerHarness.callbacks();
    viewerCallbacks.onConnectionStatus("open", null, null, null);
    expect(
      effectiveChatAccessVerdict(viewerHarness.handle.store.getState()),
    ).toEqual({ kind: "pending" });
    emitLegacySnapshot(viewerCallbacks, null, {
      access: { role: "viewer", ownerUserId: "other-owner", canAct: false },
    });
    expect(
      effectiveChatAccessVerdict(viewerHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "not-owner" });
    emitLegacySnapshot(viewerCallbacks, null, {
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: false },
    });
    expect(
      effectiveChatAccessVerdict(viewerHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "not-owner" });
    viewerHarness.handle.dispose();

    // 3. Acting owner on a host whose complete handshake lacks
    //    `epic.retryChatMigration` -> unavailable('older-host') on snapshot.
    const olderHarness = createHarness(false, HOST_ID);
    const olderCallbacks = olderHarness.callbacks();
    olderCallbacks.onConnectionStatus("connecting", null, null, null);
    olderCallbacks.onConnectionStatus("open", null, null, null);
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "pending" });
    emitLegacySnapshot(olderCallbacks, null, undefined);
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "unavailable", reason: "older-host" });
    expect(effectiveChatRole(olderHarness.handle.store.getState())).toEqual({
      kind: "unavailable",
      reason: "missing-chat-facts",
    });

    // 4. Missing handshake AND missing personWrite -> unavailable('missing-chat-facts').
    resetNegotiatedManifests();
    emitLegacySnapshot(olderCallbacks, null, undefined);
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "unavailable", reason: "missing-chat-facts" });

    // 5. 1.52-1.62 host (handshake includes `epic.retryChatMigration`, sending
    //    personWrite) keeps working across snapshot and personWriteChanged.
    recordNegotiatedHostMethods(HOST_ID, [
      "epic.listChatRecords",
      "epic.retryChatMigration",
    ]);
    emitWindowedSnapshot(olderCallbacks, null, {
      chatKind: "bot",
      personWriteRefusal: null,
    });
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "allowed" });
    expect(effectiveChatRole(olderHarness.handle.store.getState())).toEqual({
      kind: "bot",
    });

    olderCallbacks.onPersonWriteChanged({
      kind: "personWriteChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatKind: null,
      personWriteRefusal: {
        code: "CHAT_BEING_UPDATED",
        reason: "Updating",
      },
    });
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "updating" });
    expect(effectiveChatRole(olderHarness.handle.store.getState())).toEqual({
      kind: "historical",
      historical: { state: "updating" },
    });

    olderCallbacks.onPersonWriteChanged({
      kind: "personWriteChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatKind: null,
      personWriteRefusal: {
        code: CHAT_NOT_CHECKED_CODE,
        reason: "Unchecked",
      },
    });
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "unchecked-unreachable" });

    olderCallbacks.onPersonWriteChanged({
      kind: "personWriteChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatKind: "bot",
      personWriteRefusal: {
        code: CHAT_KIND_CONFLICT_CODE,
        reason: "Conflict",
      },
    });
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "conflict" });
    expect(effectiveChatRole(olderHarness.handle.store.getState())).toEqual({
      kind: "bot",
    });

    olderCallbacks.onPersonWriteChanged({
      kind: "personWriteChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatKind: "agent",
      personWriteRefusal: {
        code: "AGENT_CHAT_READ_ONLY",
        reason: "Agent",
      },
    });
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "agent" });
    expect(effectiveChatRole(olderHarness.handle.store.getState())).toEqual({
      kind: "agent",
    });

    // Reconnecting onto >= 1.63 keeps the last stated verdict in force until
    // the 1.63 snapshot replaces it.
    olderHarness.setAccessPublicationProtocolSupported(true);
    olderCallbacks.onConnectionStatus("reconnecting", null, null, null);
    olderCallbacks.onConnectionStatus("open", null, null, null);
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "refused", code: "agent" });

    emitLegacySnapshot(
      olderCallbacks,
      {
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      },
      undefined,
    );
    expect(
      effectiveChatAccessVerdict(olderHarness.handle.store.getState()),
    ).toEqual({ kind: "allowed" });
    olderHarness.handle.dispose();
  });

  describe.each([
    ["legacy snapshot", emitLegacySnapshot],
    ["windowed snapshot", emitWindowedSnapshot],
  ] as const)("epoch gating and fail-closed defaults on %s", (_name, emit) => {
    it("keeps the last verdict & role across reconnect until the new connection epoch snapshot replaces them, and lets a refusal on the new connection win at once", () => {
      const harness = createHarness(true, HOST_ID);
      const callbacks = harness.callbacks();

      callbacks.onConnectionStatus("open", null, null, null);
      emit(
        callbacks,
        {
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
        },
        undefined,
      );
      expect(
        effectiveChatAccessVerdict(harness.handle.store.getState()),
      ).toEqual({ kind: "allowed" });

      callbacks.onConnectionStatus("reconnecting", null, null, null);
      callbacks.onConnectionStatus("open", null, null, null);
      expect(
        effectiveChatAccessVerdict(harness.handle.store.getState()),
      ).toEqual({ kind: "allowed" });
      expect(effectiveChatRole(harness.handle.store.getState())).toEqual({
        kind: "bot",
      });

      // Non-refusal frames (grants, pending, unavailable) on the new
      // connection wait for its snapshot...
      const preSnapshotIgnored: ReadonlyArray<VerdictFields> = [
        {
          chatRole: { kind: "thread" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
        },
        {
          chatRole: { kind: "pending" },
          accessVerdict: { kind: "pending" },
          publication: {
            kind: "owed",
            reason: "unlabelled",
            disposition: "retryable",
          },
        },
        {
          chatRole: { kind: "unavailable", reason: "read-error" },
          accessVerdict: { kind: "unavailable", reason: "read-error" },
          publication: { kind: "unavailable", reason: "read-error" },
        },
      ];
      for (const frame of preSnapshotIgnored) {
        callbacks.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          ...frame,
        });
        const state = harness.handle.store.getState();
        expect(effectiveChatAccessVerdict(state)).toEqual({ kind: "allowed" });
        expect(effectiveChatRole(state)).toEqual({ kind: "bot" });
        expect(state.publication).toEqual({ kind: "published" });
        expect(state.subscriberMayAct).toBe(true);
      }

      // ...while a removed access wins as soon as the computer says so.
      callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
      const refused = harness.handle.store.getState();
      expect(effectiveChatAccessVerdict(refused)).toEqual({
        kind: "refused",
        code: "not-owner",
      });
      expect(refused.subscriberMayAct).toBe(false);

      emit(
        callbacks,
        {
          chatRole: { kind: "thread" },
          accessVerdict: { kind: "refused", code: "not-owner" },
          publication: {
            kind: "owed",
            reason: "unlabelled",
            disposition: "retryable",
          },
        },
        undefined,
      );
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
      const harness = createHarness(true, HOST_ID);
      const callbacks = harness.callbacks();

      callbacks.onConnectionStatus("open", null, null, null);
      emit(callbacks, null, undefined);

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
    const harness = createHarness(true, HOST_ID);
    const callbacks = harness.callbacks();

    callbacks.onConnectionStatus("open", null, null, null);
    emitLegacySnapshot(
      callbacks,
      {
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "unavailable", reason: "read-error" },
        publication: { kind: "unavailable", reason: "read-error" },
      },
      undefined,
    );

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

  it("gives published copies an inapplicable accessVerdict, pending chatRole, and published publication fact", () => {
    const state = publishedChatSessionState({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: OWNER_ID,
      title: "Published bot",
      createdAt: 1,
      updatedAt: 2,
      conversion: {
        messages: [],
        events: [],
        unreadableCount: 0,
        settings: null,
      },
    });
    expect(state.accessVerdict).toEqual({ kind: "inapplicable" });
    expect(effectiveChatAccessVerdict(state)).toEqual({ kind: "inapplicable" });
    expect(effectiveChatRole(state)).toEqual({ kind: "pending" });
    expect(state.publication).toEqual({ kind: "published" });

    const publishedHandle = createPublishedChatSessionHandle({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: OWNER_ID,
      title: "Published handle",
      createdAt: 1,
      updatedAt: 2,
      conversion: {
        messages: [],
        events: [],
        unreadableCount: 0,
        settings: null,
      },
    });
    const handleState = publishedHandle.store.getState();
    expect(effectiveChatAccessVerdict(handleState)).toEqual({
      kind: "inapplicable",
    });
    expect(effectiveChatRole(handleState)).toEqual({ kind: "pending" });
    publishedHandle.dispose();
  });
});
