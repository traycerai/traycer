import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type { ChatMessageActionsInput } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { PendingChatAction } from "@/stores/chats/chat-session-store";
import type { InlineEditState } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

/** Chat actions that do nothing, with `editUserMessage` the test supplies. */
export function fakeChatActions(
  editUserMessage: ChatActions["editUserMessage"],
): ChatActions {
  return {
    sendMessage: () => null,
    deleteMessageSuffix: () => null,
    editUserMessage,
    revertFileChanges: () => null,
    stopTurn: () => null,
    stopBackgroundItem: () => null,
    stopAllBackgroundItems: () => null,
    stopBackgroundSession: () => null,
    pauseQueue: () => null,
    resumeQueue: () => null,
    queueEdit: () => null,
    queueSettingsUpdate: () => null,
    submitQueueEdit: () => null,
    checkSendDelivery: () => undefined,
    restampQueuedItemSettings: () => undefined,
    updateActivePermissionMode: () => null,
    updateActiveProfile: () => null,
    queueCancel: () => null,
    queueReorder: () => null,
    queueSteerNow: () => null,
    queueAbortSteer: () => null,
    approvalDecision: () => null,
    fileEditApprovalDecision: () => null,
    restoreCheckpoint: () => null,
    interviewAnswer: () => null,
    interviewSkip: () => null,
    interviewDeliveryRetry: () => null,
    ackFailedSendRestoration: () => undefined,
    ackAcceptedAction: () => undefined,
    takeSetupFailedRestoration: () => null,
    messageDeliveryRestored: () => null,
  };
}

export const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

export const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

export const PROFILE = {
  userId: "me",
  userName: "Me",
  email: "me@example.com",
};

export function sentBy(
  userId: string,
  messageId: string,
  at: number,
): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

export function rowFor(messageId: string): ChatMessageModel {
  return {
    id: `row-${messageId}`,
    role: "user",
    content: "hi",
    segments: [],
    structuredContent: CONTENT,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: messageId,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

/** A chat where a teammate wrote `theirs`, between two of the viewer's own. */
export const TRANSCRIPT: ReadonlyArray<OpenMessage> = [
  sentBy("me", "mine-before", 1),
  sentBy("teammate", "theirs", 2),
  sentBy("me", "mine-after", 3),
];

export function inputWith(
  overrides: Partial<ChatMessageActionsInput>,
): ChatMessageActionsInput {
  return {
    dispatchUi: () => undefined,
    activeInlineEdit: null,
    canModifyMessages: true,
    sendWaits: false,
    sendWaitsRefusal: () => null,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: false,
    editCommentsSupported: null,
    currentComposerSettings: SETTINGS,
    editSettings: SETTINGS,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: "epic-1",
    node: { id: "chat-1", instanceId: "tile-1", name: "Chat" },
    chatTitle: null,
    forkParent: { kind: "known", parentId: null },
    messages: TRANSCRIPT,
    events: [],
    transcriptWindow: null,
    profile: PROFILE,
    chatActions: fakeChatActions(() => null),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: () => undefined,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    supplyFiles: supplyWithNoComputer,
    getDraftBlobBridgeSupported: () => false,
    ...overrides,
  };
}

export function editOf(messageId: string): InlineEditState {
  return {
    sessionId: "edit-session-1",
    targetMessageId: messageId,
    originalMessage: rowFor(messageId),
    initialContent: CONTENT,
    currentContent: CONTENT,
    revision: 0,
    dirty: true,
    comments: null,
    pendingClientActionId: null,
    pendingMessageId: null,
  };
}

/** An edit the host has not answered yet. */
export function pendingEdit(clientActionId: string): PendingChatAction {
  return {
    clientActionId,
    action: "editUserMessage",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: "sent-1",
    restore: null,
    sentContentHashes: null,
    sender: null,
    settings: null,
    accountContext: null,
    sentFromHostId: null,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    messageConfirmedByHost: false,
    hashOnlyRetry: false,
    wireContent: null,
    createdAt: 1,
    connectionEpoch: 0,
  };
}
