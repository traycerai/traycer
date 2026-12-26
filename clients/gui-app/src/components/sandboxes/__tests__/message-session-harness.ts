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

type ChatSnapshot = Parameters<
  ChatStreamCallbacks["onSnapshot"]
>[0]["snapshot"];

/** A person's or an agent's message; the answers are rows of their own. */
export type MessageSessionChatRow = Extract<
  ChatSnapshot["chat"]["messages"][number],
  { readonly role: "user" }
>;

/** The parts of a chat's snapshot a case chooses. */
export interface MessageSessionChatView {
  readonly settings: ChatRunSettings;
  readonly queue: ChatSnapshot["queue"];
  readonly runStatus: ChatSnapshot["runStatus"];
  readonly activeTurn: ChatSnapshot["activeTurn"];
  readonly turnInProgress: boolean;
  readonly pendingApprovals: ChatSnapshot["pendingApprovals"];
  readonly messages: ChatSnapshot["chat"]["messages"];
  /** At or after the time of every row in `messages`. */
  readonly updatedAt: number;
  readonly messageDelivery: ChatSnapshot["messageDelivery"] | null;
  readonly canAct: boolean;
}

/** The record of a chat that nothing has been said in. */
export const EMPTY_CHAT_RECORD = {
  messages: [],
  updatedAt: 1,
  messageDelivery: null,
  canAct: true,
} satisfies Partial<MessageSessionChatView>;

/**
 * A real chat session store over a fake stream: what a pending message's
 * dispatch driver sends into, and what acknowledges it.
 */
export interface MessageSessionHarness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  openAsOwner(): void;
  /** The owner's snapshot of the chat in this state. */
  showChat(view: MessageSessionChatView): void;
  /** Before the first snapshot: the host's stream has no Auto. */
  useHostWithoutAuto(): void;
  acceptMessage(message: MessageSessionChatRow): void;
  changeTurn(
    turn: Pick<
      MessageSessionChatView,
      "runStatus" | "activeTurn" | "turnInProgress"
    >,
  ): void;
  changeQueue(queue: MessageSessionChatView["queue"]): void;
  /** The host closes the chat's stream with this code. */
  refuse(code: string): void;
  answerAction(
    clientActionId: string,
    action: Parameters<ChatStreamCallbacks["onActionAck"]>[0]["action"],
    status: "accepted" | "rejected",
  ): void;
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
  let autoSupported = true;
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
        autoPermissionModeProtocolSupported: () => autoSupported,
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
    view: MessageSessionChatView,
    standing: {
      readonly role: "owner" | "viewer";
      readonly chatRole: ChatRoleFact;
      readonly accessVerdict: ChatAccessVerdict;
      readonly publication: ChatPublicationFact;
    },
  ): void => {
    const { role, chatRole, accessVerdict, publication } = standing;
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
          updatedAt: view.updatedAt,
          isTitleEditedByUser: false,
          settings: view.settings,
          activeSessionChain: null,
          claudePendingWakes: [],
          messages: view.messages,
          events: [],
          archivedAt: null,
          pinnedUserProviderHandle: null,
        },
        access: {
          role,
          ownerUserId: input.userId,
          canAct: role === "owner" && view.canAct,
        },
        chatRole,
        accessVerdict,
        publication,
        queue: view.queue,
        ...(view.messageDelivery === null
          ? {}
          : { messageDelivery: view.messageDelivery }),
        runStatus: view.runStatus,
        activeTurn: view.activeTurn,
        turnInProgress: view.turnInProgress,
        pendingApprovals: view.pendingApprovals,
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
  const idle: MessageSessionChatView = {
    settings: input.settings,
    queue: { status: "idle", items: [] },
    runStatus: "idle",
    activeTurn: null,
    turnInProgress: false,
    pendingApprovals: [],
    ...EMPTY_CHAT_RECORD,
  };
  const owner = {
    role: "owner",
    chatRole: { kind: "bot" },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
  } as const;
  return {
    handle,
    sent,
    showChat: (view) => {
      emitSnapshot(view, owner);
    },
    useHostWithoutAuto: () => {
      autoSupported = false;
    },
    acceptMessage: (message) => {
      live().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        message,
      });
    },
    changeTurn: (turn) => {
      live().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        runStatus: turn.runStatus,
        activeTurn: turn.activeTurn,
        turnInProgress: turn.turnInProgress,
      });
    },
    changeQueue: (queue) => {
      live().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        queue,
      });
    },
    refuse: (code) => {
      live().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code,
            reason: "The chat could not be opened.",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    },
    answerAction: (clientActionId, action, status) => {
      live().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: input.epicId,
        chatId: input.chatId,
        clientActionId,
        action,
        status,
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    },
    openAsOwner: () => {
      emitSnapshot(idle, owner);
    },
    openWithSnapshotVerdict: (role, chatRole, accessVerdict, publication) => {
      emitSnapshot(idle, { role, chatRole, accessVerdict, publication });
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
