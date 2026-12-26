import type {
  ChatQueuedPromptItem,
  ChatSnapshot,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

// What the store tests of a person's reaction share: one chat's store on a
// simulated stream, opened on an idle snapshot, and the sends a test makes.

export const EPIC_ID = "epic-reaction-store";
export const CHAT_ID = "chat-reaction-store";
export const OWNER_ID = "owner-reaction-store";
export const HOST_ID = "host-a";

export const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

export const CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "hello host" }] },
  ],
};

const SEEDED_MESSAGE: Message = {
  role: "user",
  messageId: "seeded-message",
  sender: { type: "user", userId: OWNER_ID },
  message: { kind: "user", content: CONTENT, browserAnnotations: [] },
  timestamp: 1,
  sessionAnchor: null,
};

export const REACTION_CONTENT = personReactionContent({
  onMessageId: "record-1",
  onBlockId: "block-1",
  emoji: "👍",
});

export interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  /** The ids of the transcript ranges the store asked for. */
  readonly rangeRequestIds: string[];
  callbacks(): ChatStreamCallbacks;
}

export function createHarness(): Harness {
  return createServedHarness(HOST_ID);
}

/** The store of that chat, its stream served by `servingHostId`. */
export function createServedHarness(servingHostId: string): Harness {
  const sent: ChatSubscribeClientFrame[] = [];
  const rangeRequestIds: string[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    servingHostId,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: () => undefined,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: (request) => {
          rangeRequestIds.push(request.requestId);
        },
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    sent,
    rangeRequestIds,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

const CHAT = {
  id: CHAT_ID,
  parentId: null,
  userId: OWNER_ID,
  hostId: HOST_ID,
  title: "Host Chat",
  createdAt: 1,
  updatedAt: 1,
  isTitleEditedByUser: false,
  settings: SETTINGS,
  activeSessionChain: null,
  claudePendingWakes: [],
  archivedAt: null,
  pinnedUserProviderHandle: null,
};

const IDLE = {
  access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
  queue: { status: "idle", items: [] },
  runStatus: "idle",
  activeTurn: null,
  pendingApprovals: [],
  pendingInterviews: [],
  pendingRequests: [],
  worktreeBinding: null,
  missingWorktreePaths: [],
  pendingFileEditApprovals: [],
  managedCommands: [],
  heldUpdates: [],
  portForwards: [],
} satisfies Partial<ChatSnapshot>;

/** The chat's snapshot: idle, with the seeded message, over `patch`. */
export function emitSnapshot(
  harness: Harness,
  patch: Partial<ChatSnapshot>,
): void {
  harness.callbacks().onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      ...IDLE,
      chat: { ...CHAT, messages: [SEEDED_MESSAGE], events: [] },
      accumulatedFileChanges: [],
      ...patch,
    },
  });
}

type WindowedSnapshot = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0]["snapshot"];

/** The same chat on the windowed line: idle and with no message, over `patch`. */
export function emitWindowedSnapshot(
  harness: Harness,
  patch: Partial<WindowedSnapshot>,
): void {
  harness.callbacks().onWindowedSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      ...IDLE,
      chat: CHAT,
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 1,
      rowCount: 0,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [], events: [] },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
      ...patch,
    },
  });
}

/** The seeded message as the one row the store last asked for. */
export function answerRange(harness: Harness): void {
  const requestId = harness.rangeRequestIds.at(-1);
  if (requestId === undefined) throw new Error("the store asked for no range");
  harness.callbacks().onRange({
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId,
      epoch: 1,
      fromOrdinal: 0,
      rowIds: ["row-0"],
      messages: [SEEDED_MESSAGE],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  });
}

/** A store open on the chat's snapshot, an idle one over `patch`. */
export function openHarness(patch: Partial<ChatSnapshot>): Harness {
  const next = createHarness();
  next.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(next, patch);
  return next;
}

/** The stream drops and comes back, and the host's snapshot is `patch`: a new connection. */
export function reconnectWith(
  harness: Harness,
  patch: Partial<ChatSnapshot>,
): void {
  harness.callbacks().onConnectionStatus("reconnecting", null, null, null);
  harness.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(harness, patch);
}

export interface DispatchedSend {
  readonly clientActionId: string;
  readonly messageId: string;
}

export function sentAction(harness: Harness): DispatchedSend {
  const frame = harness.sent.at(-1);
  if (frame?.kind !== "send") throw new Error("expected a send frame");
  return {
    clientActionId: frame.clientActionId,
    messageId: frame.messageId,
  };
}

/** A person's reaction, as production sends it: no restore copy, nothing of the composer's. */
export function dispatchReaction(harness: Harness): DispatchedSend {
  harness.handle.store.getState().sendMessage({
    content: sendable(REACTION_CONTENT),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: null,
  });
  return sentAction(harness);
}

/** A prompt the host holds in the queue: `content` from `userId`. */
export function queuedPrompt(input: {
  readonly messageId: string;
  readonly content: JsonContent;
  readonly userId: string;
  readonly status: ChatQueuedPromptItem["status"];
}): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${input.messageId}`,
    messageId: input.messageId,
    message: { kind: "user", content: input.content, browserAnnotations: [] },
    sender: { type: "user", userId: input.userId },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: input.status,
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

/** The host's queue changes to `items`, `status` as a whole. */
export function emitQueue(
  harness: Harness,
  status: "idle" | "running" | "paused",
  items: ReadonlyArray<ChatQueuedPromptItem>,
): void {
  harness.callbacks().onQueueChanged({
    kind: "queueChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    queue: { status, items: [...items] },
  });
}
