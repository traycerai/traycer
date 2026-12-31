import { act, renderHook } from "@testing-library/react";
import { useStore } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatActiveTurn,
  ChatQueueDeliveryPolicy,
  ChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  localSendHiddenPromptIds,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import {
  createChatSessionStore,
  projectQueueWithPendingCancellations,
  unansweredActionIds,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-send-state";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A person's send into a bot's chat, end to end: the real session store fed
 * the host's frames, and the rows the tile would draw for the bot's
 * conversation (`useRenderedMessages` over the store's own state, the queue
 * split as the tile splits it). Nothing here decides what a row reads; the
 * harness plays the host and reads.
 */

export const EPIC_ID = "epic-waiting";
export const CHAT_ID = "chat-waiting";
export const OWNER_ID = "owner-waiting";
export const HOST_ID = "host-waiting";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

export function plainContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function runningTurn(): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId: "turn-earlier",
    status: "running",
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    profileId: null,
    userMessageId: "message-earlier",
    startedAt: 100,
    updatedAt: 100,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function chatRecord(): Chat {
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
    messages: [
      {
        role: "user",
        messageId: "message-earlier",
        sender: { type: "user", userId: OWNER_ID },
        message: {
          kind: "user",
          content: plainContent("An earlier prompt"),
          browserAnnotations: [],
        },
        timestamp: 50,
        sessionAnchor: null,
      },
    ],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

export interface SentMessage {
  readonly messageId: string;
  readonly clientActionId: string;
}

export interface WaitingSendHarness {
  readonly store: ChatSessionStoreHandle["store"];
  /** The chat is open, with a turn running or idle. */
  open: (running: boolean) => void;
  /** The opening message, sent with the ids the handoff minted. */
  sendSeeded: (text: string, ids: SentMessage) => void;
  /** The person sends `text` with this policy, as the composer does. */
  send: (text: string, deliveryPolicy: ChatQueueDeliveryPolicy) => SentMessage;
  /** The host's answer to the send's action. */
  ack: (clientActionId: string, status: "accepted" | "rejected") => void;
  /** The host lists the message as waiting in its queue, at `createdAt`. */
  queueAdd: (messageId: string, createdAt: number) => void;
  /** The host holds the message in its queue with this status and delivery. */
  queueStatus: (
    messageId: string,
    createdAt: number,
    status: ChatQueuedPromptItem["status"],
    delivery: ChatQueuedPromptItem["delivery"],
  ) => void;
  /** The host's queue lets go of the message. */
  queueRemove: (messageId: string) => void;
  /** The host reports the chat's turn state (`running`, `stopping`, or `idle`). */
  turnState: (status: "running" | "stopping" | "idle") => void;
  /** The stream drops before the host sends another frame. */
  disconnect: () => void;
  /** Reconnects to a running snapshot where `messageId` is queued with `text`. */
  reconnectWithQueued: (
    messageId: string,
    text: string,
    createdAt: number,
  ) => void;
  /** The host stores the message, at `timestamp`. */
  accept: (messageId: string, timestamp: number) => void;
  /** The rows the bot's conversation draws now. */
  rows: () => ReadonlyArray<ChatMessage>;
  /** The messages the queue panel lists now. */
  queuedMessageIds: () => ReadonlyArray<string>;
  /** The row for `messageId`: its status label, or `undefined` without one. */
  statusOf: (messageId: string) => string | null | undefined;
  readonly state: () => ChatSessionState;
}

export function createWaitingSendHarness(): WaitingSendHarness {
  let callbacks: ChatStreamCallbacks | null = null;
  const texts = new Map<string, string>();
  let queued: ChatQueuedPromptItem[] = [];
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
    streamClientFactory: (_epicId, _chatId, next) => {
      callbacks = next;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  const live = (): ChatStreamCallbacks => {
    if (callbacks === null) throw new Error("the store has no stream yet");
    return callbacks;
  };

  const view = renderHook(() => {
    const state = useStore(handle.store);
    const turnStatus = composerTurnStatus(state.runStatus);
    const workingRowStatus = resolvedTurnStatus(
      { ...state, queueTurnContinuity: false },
      turnStatus,
    );
    // As the tile does in a bot's focused chat: a send into the running turn is
    // a transcript row, a queued or paused one a row of the queue panel.
    const queueSplit = splitWaitingPersonSends(
      projectQueueWithPendingCancellations(
        queueWithDrainingPrompts(state),
        state.pendingActions,
        state.acceptedActions,
      ),
      true,
    );
    const rows = useRenderedMessages(
      {
        messages: state.messages,
        events: state.events,
        rowContext: state.transcriptRowContext,
        setupCardWindows: state.transcriptDerived?.setupCardWindows ?? [],
        pendingUserMessages: state.pendingUserMessages,
        pendingTurn: state.pendingTurn,
        turnObservedAt: state.turnObservedAt,
        queuedPromptMessageIds: localSendHiddenPromptIds(state),
        unansweredSendIds: unansweredActionIds(
          state.pendingActions,
          state.hashOnlyRecoveries,
        ),
        waitingPersonSends: queueSplit.waiting,
        withdrawnMessageId: null,
        liveAssistantMessage: state.liveAssistantMessage,
        activeTurn: state.activeTurn,
        pendingApprovals: state.pendingApprovals,
        pendingFileEditApprovals: state.pendingFileEditApprovals,
        pendingInterviews: state.pendingInterviews,
        runStatus: workingRowStatus ?? "idle",
        chatWorking: state.runStatus !== "idle",
        epicId: EPIC_ID,
        ownerId: CHAT_ID,
        ownerKind: "chat",
        viewTabId: "view-tab",
      },
      {
        resolveUserSenderLabel: () => "You",
        resolveUserSenderAvatarUrl: () => null,
        resolveAgentSenderDisplay: () => ({
          senderLabel: "Claude",
          providerLabel: "Claude Code",
          modelLabel: null,
        }),
        resolveAgentReasoningLabel: () => null,
        resolveAgentServiceTierLabel: () => null,
        contentBlocksPreview: () => "",
      },
    );
    return { rows, panel: queueSplit.panel };
  });

  const emitQueue = (): void => {
    act(() => {
      live().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        queue: {
          status: queued.length > 0 ? "running" : "idle",
          items: queued,
        },
      });
    });
  };

  const rows = (): ReadonlyArray<ChatMessage> => view.result.current.rows;

  return {
    store: handle.store,
    state: () => handle.store.getState(),
    open: (running) => {
      act(() => {
        const cb = live();
        cb.onConnectionStatus("open", null, null, null);
        cb.onSnapshot({
          kind: "snapshot",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          snapshot: {
            chat: chatRecord(),
            access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
            queue: { status: "idle", items: [] },
            runStatus: running ? "running" : "idle",
            turnInProgress: running,
            sendWouldQueue: running,
            activeTurn: running ? runningTurn() : null,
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
      });
    },
    send: (text, deliveryPolicy) => {
      const sent: { result: SentMessage | null } = { result: null };
      act(() => {
        const action = handle.store.getState().sendMessage({
          content: sendable(plainContent(text)),
          sender: { type: "user", userId: OWNER_ID },
          settings: SETTINGS,
          attachments: [],
          deliveryPolicy,
          restore: { content: plainContent(text), browserAnnotations: [] },
        });
        if (action !== null) {
          sent.result = {
            messageId: action.messageId,
            clientActionId: action.clientActionId,
          };
        }
      });
      const done = sent.result;
      if (done === null) throw new Error("the send was refused");
      texts.set(done.messageId, text);
      return done;
    },
    sendSeeded: (text, ids) => {
      texts.set(ids.messageId, text);
      act(() => {
        const action = handle.store.getState().sendSeededUserMessage({
          messageId: ids.messageId,
          clientActionId: ids.clientActionId,
          content: sendable(plainContent(text)),
          sender: { type: "user", userId: OWNER_ID },
          settings: SETTINGS,
          worktreeIntent: null,
        });
        if (action === null) throw new Error("the seeded send was refused");
      });
    },
    ack: (clientActionId, status) => {
      act(() => {
        live().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          clientActionId,
          action: "send",
          status,
          reason: status === "rejected" ? "refused" : null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });
    },
    queueAdd: (messageId, createdAt) => {
      queued = [
        ...queued,
        {
          kind: "prompt",
          queueItemId: `queue-${messageId}`,
          messageId,
          message: {
            kind: "user",
            content: plainContent(texts.get(messageId) ?? ""),
            browserAnnotations: [],
          },
          sender: { type: "user", userId: OWNER_ID },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt,
          updatedAt: createdAt,
        },
      ];
      emitQueue();
    },
    queueStatus: (messageId, createdAt, status, delivery) => {
      const targetTurnId = delivery === "same_turn" ? "turn-earlier" : null;
      const held = queued.some((item) => item.messageId === messageId);
      queued = held
        ? queued.map((item) =>
            item.messageId === messageId
              ? {
                  ...item,
                  status,
                  delivery,
                  targetTurnId,
                  updatedAt: createdAt,
                }
              : item,
          )
        : [
            ...queued,
            {
              kind: "prompt",
              queueItemId: `queue-${messageId}`,
              messageId,
              message: {
                kind: "user",
                content: plainContent(texts.get(messageId) ?? ""),
                browserAnnotations: [],
              },
              sender: { type: "user", userId: OWNER_ID },
              settings: SETTINGS,
              accountContext: { type: "PERSONAL" },
              sentFromHostId: null,
              delivery,
              status,
              targetTurnId,
              steerRequest: null,
              fallbackReason: null,
              createdAt,
              updatedAt: createdAt,
            },
          ];
      emitQueue();
    },
    queueRemove: (messageId) => {
      queued = queued.filter((item) => item.messageId !== messageId);
      emitQueue();
    },
    turnState: (status) => {
      act(() => {
        live().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          runStatus: status,
          activeTurn: status === "idle" ? null : { ...runningTurn(), status },
          turnInProgress: status !== "idle",
          sendWouldQueue: status !== "idle",
        });
      });
    },
    disconnect: () => {
      act(() => {
        live().onConnectionStatus("reconnecting", null, null, null);
      });
    },
    reconnectWithQueued: (messageId, text, createdAt) => {
      texts.set(messageId, text);
      queued = [
        {
          kind: "prompt",
          queueItemId: `queue-${messageId}`,
          messageId,
          message: {
            kind: "user",
            content: plainContent(text),
            browserAnnotations: [],
          },
          sender: { type: "user", userId: OWNER_ID },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt,
          updatedAt: createdAt,
        },
      ];
      act(() => {
        const cb = live();
        cb.onConnectionStatus("open", null, null, null);
        cb.onSnapshot({
          kind: "snapshot",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          snapshot: {
            chat: chatRecord(),
            access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
            queue: { status: "running", items: queued },
            runStatus: "running",
            turnInProgress: true,
            sendWouldQueue: true,
            activeTurn: runningTurn(),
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
      });
    },
    accept: (messageId, timestamp) => {
      act(() => {
        live().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          message: {
            role: "user",
            messageId,
            sender: { type: "user", userId: OWNER_ID },
            message: {
              kind: "user",
              content: plainContent(texts.get(messageId) ?? ""),
              browserAnnotations: [],
            },
            timestamp,
            sessionAnchor: null,
          },
        });
      });
    },
    rows,
    queuedMessageIds: () =>
      view.result.current.panel.items.flatMap((item) =>
        item.kind === "prompt" ? [item.messageId] : [],
      ),
    statusOf: (messageId) =>
      rows().find((row) => row.id === messageId)?.statusLabel,
  };
}
