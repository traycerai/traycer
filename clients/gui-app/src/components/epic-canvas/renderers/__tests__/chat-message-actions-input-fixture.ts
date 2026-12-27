import { vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatForkDialogTarget } from "@/components/chat/chat-fork-dialog";
import type { ChatMessageActionsInput } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

// Every member present and typed: a partial stub behind a cast would hide a
// newly called action from the compiler and fail only at runtime.
function chatActionsStub(): ChatActions {
  return {
    sendMessage: vi.fn(),
    deleteMessageSuffix: vi.fn(),
    editUserMessage: vi.fn(),
    revertFileChanges: vi.fn(),
    stopTurn: vi.fn(),
    stopBackgroundItem: vi.fn(),
    stopAllBackgroundItems: vi.fn(),
    stopBackgroundSession: vi.fn(),
    pauseQueue: vi.fn(),
    resumeQueue: vi.fn(),
    queueEdit: vi.fn(),
    queueSettingsUpdate: vi.fn(),
    submitQueueEdit: vi.fn(),
    checkSendDelivery: vi.fn(),
    restampQueuedItemSettings: vi.fn(),
    updateActivePermissionMode: vi.fn(),
    updateActiveProfile: vi.fn(),
    queueCancel: vi.fn(),
    queueReorder: vi.fn(),
    queueSteerNow: vi.fn(),
    queueAbortSteer: vi.fn(),
    approvalDecision: vi.fn(),
    fileEditApprovalDecision: vi.fn(),
    restoreCheckpoint: vi.fn(),
    interviewAnswer: vi.fn(),
    interviewSkip: vi.fn(),
    interviewDeliveryRetry: vi.fn(),
    ackFailedSendRestoration: vi.fn(),
    ackAcceptedAction: vi.fn(),
    takeSetupFailedRestoration: vi.fn(),
    messageDeliveryRestored: vi.fn(),
  };
}

/** What one chat tile hands its message actions. */
export function chatMessageActionsInput(tile: {
  readonly epicId: string;
  readonly chatId: string;
  readonly instanceId: string;
  readonly chatTitle: string | null;
  readonly setForkTarget: (target: ChatForkDialogTarget | null) => void;
}): ChatMessageActionsInput {
  return {
    dispatchUi: vi.fn(),
    activeInlineEdit: null,
    canModifyMessages: true,
    sendWaits: false,
    sendWaitsRefusal: () => null,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: true,
    currentComposerSettings: SETTINGS,
    editSettings: SETTINGS,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: tile.epicId,
    node: { id: tile.chatId, instanceId: tile.instanceId, name: "Chat" },
    chatTitle: tile.chatTitle,
    forkParent: { kind: "known", parentId: null },
    messages: [],
    events: [],
    transcriptWindow: null,
    profile: { userId: "user-1", userName: "Tester", email: "t@example.com" },
    chatActions: chatActionsStub(),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: tile.setForkTarget,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    supplyFiles: supplyWithNoComputer,
    getDraftBlobBridgeSupported: () => true,
  };
}
