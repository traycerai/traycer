import { describe, expect, it } from "vitest";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * What a chat's own host answers a person's write (`chat.subscribe@1.50`), as
 * the session store keeps it: from each snapshot, windowed or legacy, and from
 * each `personWriteChanged`. `null` is the host not saying; a reader takes it
 * as unknown, never as open.
 */

const EPIC_ID = "epic-person-write";
const CHAT_ID = "chat-person-write";
const OWNER_ID = "owner-person-write";

const BEING_UPDATED = {
  code: "CHAT_BEING_UPDATED",
  reason: "This chat is read-only until its update finishes.",
};

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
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
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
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
  };
}

type Stated = {
  readonly chatKind?: "bot" | "thread" | "agent" | null;
  readonly personWriteRefusal?: typeof BEING_UPDATED | null;
};

function emptyChat(): Chat {
  return {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: "test-host",
    title: "Host Chat",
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
    lastDeliveredRolesDigest: null,
  };
}

function emitLegacySnapshot(callbacks: ChatStreamCallbacks, stated: Stated) {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: emptyChat(),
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
      ...stated,
    },
  });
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

function emitWindowedSnapshot(callbacks: ChatStreamCallbacks, stated: Stated) {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onWindowedSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: "host-a",
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        lastDeliveredRolesDigest: null,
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
      ...stated,
    },
  });
}

function emitChange(
  callbacks: ChatStreamCallbacks,
  input: {
    readonly chatKind: "bot" | "thread" | "agent" | null;
    readonly personWriteRefusal: typeof BEING_UPDATED | null;
    readonly chatId?: string;
  },
): void {
  callbacks.onPersonWriteChanged({
    kind: "personWriteChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: input.chatId ?? CHAT_ID,
    chatKind: input.chatKind,
    personWriteRefusal: input.personWriteRefusal,
  });
}

describe.each([
  ["a legacy snapshot", emitLegacySnapshot],
  ["a windowed snapshot", emitWindowedSnapshot],
] as const)("the chat's person-write answer, from %s", (_line, emit) => {
  it("is null before the host has said anything", () => {
    const harness = createHarness();

    expect(harness.handle.store.getState().personWrite).toBeNull();
    harness.handle.dispose();
  });

  it("takes the kind and the refusal the snapshot states, a null refusal meaning the write is taken", () => {
    const harness = createHarness();

    emit(harness.callbacks(), {
      chatKind: "bot",
      personWriteRefusal: null,
    });

    expect(harness.handle.store.getState().personWrite).toEqual({
      chatKind: "bot",
      refusal: null,
    });
    harness.handle.dispose();
  });

  it("takes a refusal with no kind stated as a null kind", () => {
    const harness = createHarness();

    emit(harness.callbacks(), { personWriteRefusal: BEING_UPDATED });

    expect(harness.handle.store.getState().personWrite).toEqual({
      chatKind: null,
      refusal: BEING_UPDATED,
    });
    harness.handle.dispose();
  });

  it("is null for a snapshot that carries neither key: the host does not say, which is never read as open", () => {
    const harness = createHarness();

    emit(harness.callbacks(), {});

    expect(harness.handle.store.getState().personWrite).toBeNull();
    harness.handle.dispose();
  });

  it("follows each personWriteChanged frame, and a re-snapshot with neither key takes it back to null", () => {
    const harness = createHarness();
    const callbacks = harness.callbacks();
    emit(callbacks, { chatKind: "bot", personWriteRefusal: null });

    emitChange(callbacks, {
      chatKind: null,
      personWriteRefusal: BEING_UPDATED,
    });
    expect(harness.handle.store.getState().personWrite).toEqual({
      chatKind: null,
      refusal: BEING_UPDATED,
    });

    emitChange(callbacks, { chatKind: "agent", personWriteRefusal: null });
    expect(harness.handle.store.getState().personWrite).toEqual({
      chatKind: "agent",
      refusal: null,
    });

    emit(callbacks, {});
    expect(harness.handle.store.getState().personWrite).toBeNull();
    harness.handle.dispose();
  });

  it("ignores a frame for another chat", () => {
    const harness = createHarness();
    const callbacks = harness.callbacks();
    emit(callbacks, { chatKind: "bot", personWriteRefusal: null });

    emitChange(callbacks, {
      chatKind: null,
      personWriteRefusal: BEING_UPDATED,
      chatId: "another-chat",
    });

    expect(harness.handle.store.getState().personWrite).toEqual({
      chatKind: "bot",
      refusal: null,
    });
    harness.handle.dispose();
  });
});
