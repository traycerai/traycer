import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * A real chat session store over a fake stream: what a pending message's
 * dispatch driver sends into, and what acknowledges it.
 */
export interface MessageSessionHarness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  openAsOwner(): void;
  openWithSnapshotVerdict(
    role: "owner" | "viewer",
    chatRole: ChatRoleFact,
    accessVerdict: ChatAccessVerdict,
    publication: ChatPublicationFact,
  ): void;
  changeAccessPublication(
    chatRole: ChatRoleFact,
    accessVerdict: ChatAccessVerdict,
    publication: ChatPublicationFact,
  ): void;
  emitConnectionOpen(): void;
  dropConnection(): void;
  reconnect(): void;
  acknowledgeSend(clientActionId: string): void;
  startDelivery(messageId: string): void;
  rejectSend(clientActionId: string, reason: string, code: string | null): void;
}

export function createMessageSessionHarness(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly userId: string;
  readonly settings: ChatRunSettings;
}): MessageSessionHarness {
  const sent: ChatSubscribeClientFrame[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: input.hostId,
    epicId: input.epicId,
    chatId: input.chatId,
    userId: input.userId,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        accessPublicationProtocolSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  function live(): ChatStreamCallbacks {
    if (callbacks === null) throw new Error("the session opened no stream");
    return callbacks;
  }
  const emitSnapshot = (
    role: "owner" | "viewer",
    chatRole: ChatRoleFact,
    accessVerdict: ChatAccessVerdict,
    publication: ChatPublicationFact,
  ): void => {
    live().onConnectionStatus("open", null, null, null);
    live().onSnapshot({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: input.epicId,
      chatId: input.chatId,
      snapshot: {
        chat: {
          id: input.chatId,
          parentId: null,
          userId: input.userId,
          hostId: input.hostId,
          title: "Existing chat",
          createdAt: 1,
          updatedAt: 1,
          isTitleEditedByUser: false,
          settings: input.settings,
          activeSessionChain: null,
          claudePendingWakes: [],
          messages: [],
          events: [],
          archivedAt: null,
          pinnedUserProviderHandle: null,
        },
        access: {
          role,
          ownerUserId: input.userId,
          canAct: role === "owner",
        },
        chatRole,
        accessVerdict,
        publication,
        queue: { status: "idle", items: [] },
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
      },
    });
  };
  return {
    handle,
    sent,
    openAsOwner: () => {
      emitSnapshot(
        "owner",
        { kind: "bot" },
        { kind: "allowed" },
        { kind: "published" },
      );
    },
    openWithSnapshotVerdict: (role, chatRole, accessVerdict, publication) => {
      emitSnapshot(role, chatRole, accessVerdict, publication);
    },
    changeAccessPublication: (chatRole, accessVerdict, publication) => {
      live().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        chatRole,
        accessVerdict,
        publication,
      });
    },
    emitConnectionOpen: () => {
      live().onConnectionStatus("open", null, null, null);
    },
    dropConnection: () => {
      live().onConnectionStatus("reconnecting", null, null, null);
    },
    reconnect: () => {
      live().onConnectionStatus("reconnecting", null, null, null);
      live().onConnectionStatus("open", null, null, null);
    },
    startDelivery: (messageId) => {
      live().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        delivery: {
          messageId,
          revision: 1,
          worktreeIntent: null,
          state: {
            phase: "started",
            turnId: "turn",
            assistantMessageId: "assistant",
          },
        },
      });
    },
    acknowledgeSend: (clientActionId) => {
      live().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    },
    rejectSend: (clientActionId, reason, code) => {
      live().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        clientActionId,
        action: "send",
        status: "rejected",
        reason,
        code,
        backgroundStopTaskIds: [],
        token: null,
      });
    },
  };
}
