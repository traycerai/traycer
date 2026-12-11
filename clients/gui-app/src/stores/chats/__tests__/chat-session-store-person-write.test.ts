import { describe, expect, it } from "vitest";
import type { Chat, Message } from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ChatLoadRangeRequest,
  ChatTranscriptDerived,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * What a chat's own host answers a person's write (`chat.subscribe@1.52`), as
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
  /** Every transcript range the store asked for, in order. */
  readonly rangeRequests: ChatLoadRangeRequest[];
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  const rangeRequests: ChatLoadRangeRequest[] = [];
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
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
        },
        requestResnapshot: () => undefined,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    rangeRequests,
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
      pendingRequests: [],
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
      pendingRequests: [],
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

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function userMessage(messageId: string, timestamp: number): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

/** What each store update that changed something showed: the transcript's message ids and the host's answer. */
type Seen = {
  readonly messageIds: string[];
  readonly personWrite: unknown;
};

function recordNotifications(handle: ChatSessionStoreHandle): {
  readonly seen: Seen[];
  readonly stop: () => void;
} {
  const seen: Seen[] = [];
  let previous = handle.store.getState();
  const stop = handle.store.subscribe((state) => {
    // A store write that changes nothing (the windowed line makes one just
    // before its snapshot lands) is no update a reader sees.
    const changed = Object.keys(state).some(
      (key) => !Object.is(Reflect.get(state, key), Reflect.get(previous, key)),
    );
    previous = state;
    if (!changed) return;
    seen.push({
      messageIds: state.messages.map((message) => message.messageId),
      personWrite: state.personWrite,
    });
  });
  return { seen, stop };
}

const SNAPSHOT_ANSWER = {
  chatKind: "bot" as const,
  personWriteRefusal: BEING_UPDATED,
};
const STATED_ANSWER = { chatKind: "bot", refusal: BEING_UPDATED };

function legacySnapshotWithMessage(callbacks: ChatStreamCallbacks): void {
  const chat = { ...emptyChat(), messages: [userMessage("m-1", 1)] };
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat,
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
      ...SNAPSHOT_ANSWER,
    },
  });
}

/** A windowed snapshot; `hydrated` says whether its tail reaches the newest rows. */
function windowedSnapshotWithMessage(
  callbacks: ChatStreamCallbacks,
  hydrated: boolean,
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
      transcriptEpoch: 4,
      rowCount: hydrated ? 1 : 2,
      indexRevision: null,
      // An unhydrated tail starts past the first row: the rest is on the way.
      tail: hydrated
        ? { fromOrdinal: 0, messages: [userMessage("m-1", 1)], events: [] }
        : { fromOrdinal: 2, messages: [], events: [] },
      derived: DERIVED,
      ...SNAPSHOT_ANSWER,
    },
  });
}

describe("a snapshot's answer rides the snapshot's own update", () => {
  it("legacy: one notification holds both the transcript and the host's answer", () => {
    const harness = createHarness();
    const callbacks = harness.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    const { seen, stop } = recordNotifications(harness.handle);

    legacySnapshotWithMessage(callbacks);
    stop();

    expect(seen).toEqual([{ messageIds: ["m-1"], personWrite: STATED_ANSWER }]);
    harness.handle.dispose();
  });

  it("windowed, with its tail: one notification holds both", () => {
    const harness = createHarness();
    const callbacks = harness.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    const { seen, stop } = recordNotifications(harness.handle);

    windowedSnapshotWithMessage(callbacks, true);
    stop();

    expect(seen).toEqual([{ messageIds: ["m-1"], personWrite: STATED_ANSWER }]);
    harness.handle.dispose();
  });

  it("windowed, its tail on the way: the deferral's one notification already holds the answer, a later change of it is one notification, and the held snapshot's fold does not put the older answer back", () => {
    const harness = createHarness();
    const callbacks = harness.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    const { seen, stop } = recordNotifications(harness.handle);

    windowedSnapshotWithMessage(callbacks, false);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.personWrite).toEqual(STATED_ANSWER);

    emitChange(callbacks, { chatKind: "bot", personWriteRefusal: null });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.personWrite).toEqual({ chatKind: "bot", refusal: null });

    const request = harness.rangeRequests.at(-1);
    if (request === undefined) throw new Error("Expected a range request");
    callbacks.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        requestId: request.requestId,
        epoch: 4,
        fromOrdinal: 0,
        rowIds: ["row-0", "row-1"],
        messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: true,
      },
    });
    stop();

    expect(harness.handle.store.getState().personWrite).toEqual({
      chatKind: "bot",
      refusal: null,
    });
    expect(seen.every((entry) => entry.personWrite !== undefined)).toBe(true);
    harness.handle.dispose();
  });

  it("a personWriteChanged alone is one notification", () => {
    const harness = createHarness();
    const callbacks = harness.callbacks();
    emitLegacySnapshot(callbacks, {
      chatKind: "bot",
      personWriteRefusal: null,
    });
    const { seen, stop } = recordNotifications(harness.handle);

    emitChange(callbacks, {
      chatKind: null,
      personWriteRefusal: BEING_UPDATED,
    });
    stop();

    expect(seen).toHaveLength(1);
    expect(seen[0]?.personWrite).toEqual({
      chatKind: null,
      refusal: BEING_UPDATED,
    });
    harness.handle.dispose();
  });
});
