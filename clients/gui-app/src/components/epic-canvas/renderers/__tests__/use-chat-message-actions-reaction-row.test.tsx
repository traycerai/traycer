import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";

import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatMessageActionsInput } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type { ChatMessageActions } from "@/components/chat/chat-message";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * A person's reaction is a mark under a bot's bubble, not a message: opening
 * it for an edit does nothing, while a typed message opens as before.
 */

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-reaction-row",
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    request: () => Promise.reject(new Error("unexpected request")),
    requestWithOptions: () => Promise.reject(new Error("unexpected request")),
  }),
}));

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

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const REACTION: JsonContent = personReactionContent({
  onMessageId: "record-1",
  onBlockId: "block-1",
  emoji: "👍",
});

function userRow(content: JsonContent): ChatMessage {
  return {
    id: "message-1",
    role: "user",
    content: "hello",
    segments: [],
    structuredContent: content,
    attachments: [],
    settings: SETTINGS,
    createdAt: 0,
    completedAt: null,
    stopped: null,
    persistentMessageId: "persistent-message-1",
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

function inputFor(
  dispatchUi: ChatMessageActionsInput["dispatchUi"],
): ChatMessageActionsInput {
  return {
    dispatchUi,
    activeInlineEdit: null,
    canModifyMessages: true,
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
    currentEpicId: "epic-1",
    node: { id: "chat-1", instanceId: "instance-1", name: "Chat" },
    chatTitle: null,
    chatParentId: null,
    messages: [],
    events: [],
    transcriptWindow: null,
    profile: { userId: "user-1", userName: "Tester", email: "t@example.com" },
    chatActions: chatActionsStub(),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: vi.fn(),
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    getDraftBlobBridgeSupported: () => true,
  };
}

/** The input with a `dispatchUi` that records the type of each action. */
function recordingInput(): {
  readonly input: ChatMessageActionsInput;
  readonly types: string[];
} {
  const types: string[] = [];
  return {
    input: inputFor((action) => {
      types.push(action.type);
    }),
    types,
  };
}

/** Presses Edit on the row's actions, which must offer it. */
function pressEdit(
  messageActionsFor: (message: ChatMessage) => ChatMessageActions | null,
  row: ChatMessage,
): void {
  const actions = messageActionsFor(row);
  if (actions === null || actions.type !== "user") {
    throw new Error("expected the row to offer a person's message actions");
  }
  actions.onEdit();
}

describe("Edit on a user row", () => {
  it("opens a typed message for an edit", () => {
    const { input, types } = recordingInput();
    const { result } = renderHook(() => useChatMessageActions(input));

    pressEdit(result.current.messageActionsFor, userRow(TYPED));

    expect(types).toEqual(["beginInlineEdit"]);
  });

  it("does nothing for a person's reaction row", () => {
    const { input, types } = recordingInput();
    const { result } = renderHook(() => useChatMessageActions(input));

    pressEdit(result.current.messageActionsFor, userRow(REACTION));

    expect(types).toEqual([]);
  });

  it("opens a reaction-shaped row an agent sent, which is drawn as its row", () => {
    const { input, types } = recordingInput();
    const { result } = renderHook(() => useChatMessageActions(input));

    pressEdit(result.current.messageActionsFor, {
      ...userRow(REACTION),
      agentSenderInfo: {
        agentId: "agent-1",
        senderTitle: "Another agent",
        expectReply: false,
        responseId: null,
      },
    });

    expect(types).toEqual(["beginInlineEdit"]);
  });
});
