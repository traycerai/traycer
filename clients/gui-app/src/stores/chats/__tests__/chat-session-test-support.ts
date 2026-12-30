import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatQueueState,
  ChatRoleFact,
  ChatSubscribeClientFrame,
  PendingFallback,
  PendingReturn,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

export interface ChatSessionTestIdentity {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly snapshotHostId: string;
  readonly userId: string;
}

export interface LegacyChatSessionHarness {
  enableSendCheck?(): void;
  closeCount(): number;
  readonly handle: ChatSessionStoreHandle;
  readonly sent: readonly ChatSubscribeClientFrame[];
  callbacks(): ChatStreamCallbacks;
}

export interface ChatSessionTestState {
  readonly queue?: ChatQueueState;
  readonly pendingFallback: PendingFallback | undefined;
  readonly pendingReturn: PendingReturn | undefined;
  readonly chatRole?: ChatRoleFact;
  readonly accessVerdict?: ChatAccessVerdict;
  readonly publication?: ChatPublicationFact;
}

export interface ChatSessionTestTurnState {
  readonly pendingFallback: PendingFallback | undefined;
  readonly pendingReturn: PendingReturn | undefined;
}

export function createLegacyChatSessionHarness(
  identity: ChatSessionTestIdentity,
): LegacyChatSessionHarness {
  return createObservedChatSessionHarness(identity, null);
}

export function createObservedChatSessionHarness(
  identity: ChatSessionTestIdentity,
  onSend:
    | ((frame: Extract<ChatSubscribeClientFrame, { kind: "send" }>) => void)
    | null,
): LegacyChatSessionHarness {
  const sent: ChatSubscribeClientFrame[] = [];
  let closeCount = 0;
  let supportsSendCheck = false;
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: identity.hostId,
    epicId: identity.epicId,
    chatId: identity.chatId,
    userId: identity.userId,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          if (frame.kind === "send") onSend?.(frame);
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        accessPublicationProtocolSupported: () => true,
        sendCheckProtocolSupported: () => supportsSendCheck,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => {
          closeCount += 1;
        },
      };
    },
  });
  return {
    handle,
    sent,
    closeCount: () => closeCount,
    enableSendCheck: () => {
      supportsSendCheck = true;
    },
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function emptyChat(identity: ChatSessionTestIdentity): Chat {
  return {
    id: identity.chatId,
    parentId: null,
    userId: identity.userId,
    hostId: identity.snapshotHostId,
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
  };
}

export function emitLegacySnapshot(
  callbacks: ChatStreamCallbacks,
  identity: ChatSessionTestIdentity,
  state: ChatSessionTestState,
): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: identity.epicId,
    chatId: identity.chatId,
    snapshot: {
      chat: emptyChat(identity),
      access: {
        role: "owner",
        ownerUserId: identity.userId,
        canAct:
          state.accessVerdict === undefined ||
          state.accessVerdict.kind === "allowed",
      },
      chatRole: state.chatRole ?? { kind: "bot" },
      accessVerdict: state.accessVerdict ?? { kind: "allowed" },
      publication: state.publication ?? { kind: "published" },
      queue: state.queue ?? { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      pendingFallback: state.pendingFallback,
      pendingReturn: state.pendingReturn,
    },
  });
}

export function emitTurnState(
  callbacks: ChatStreamCallbacks,
  identity: ChatSessionTestIdentity,
  state: ChatSessionTestTurnState,
): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: identity.epicId,
    chatId: identity.chatId,
    runStatus: "idle",
    activeTurn: null,
    pendingFallback: state.pendingFallback,
    pendingReturn: state.pendingReturn,
  });
}
