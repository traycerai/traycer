import { createElement, type ReactNode } from "react";
import { render as rtlRender, screen } from "@testing-library/react";
import { vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import type {
  ChatMessageDeliveryPhase,
  ChatMessageUserActions,
} from "@/components/chat/chat-message";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

export const TAB_HOST_ID = "host-1";
export const SENT_AT = new Date(2026, 5, 10, 10, 30).getTime();
export const NO_BACKGROUND_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();

export const AGENT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Investigate this failure." }],
    },
  ],
};

export function agentMessage(content: string): ChatMessageModel {
  return {
    id: "message-1",
    role: "user",
    content,
    segments: [],
    structuredContent: AGENT_CONTENT,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: "message-1",
    senderLabel: "Review Agent",
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: {
      agentId: "agent-sender-1",
      senderTitle: "Review Agent",
      expectReply: true,
      responseId: "response-1",
    },
    agentMessage: {
      kind: "agent",
      content: AGENT_CONTENT,
      fromAgentId: "agent-sender-1",
      senderTitle: "Review Agent",
      senderHarnessId: "codex",
      reply: { expectsReply: true, responseId: "response-1" },
    },
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

export function plainUserMessage(content: string): ChatMessageModel {
  return {
    ...agentMessage(content),
    senderLabel: "You",
    agentSenderInfo: null,
    agentMessage: null,
  };
}

export function deliveryUserActions(
  phase: ChatMessageDeliveryPhase,
): ChatMessageUserActions {
  return {
    type: "user",
    deliveryPhase: phase,
    enabled: false,
    confirmingDelete: false,
    editing: null,
    onEdit: () => undefined,
    onDeleteRequest: () => undefined,
    onDeleteConfirm: () => undefined,
    onDeleteCancel: () => undefined,
  };
}

export const INLINE_EDIT_INITIAL_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Edit this message" }],
    },
  ],
};

export function editingUserActions(
  content: JsonContent,
): ChatMessageUserActions {
  return {
    type: "user",
    deliveryPhase: null,
    enabled: true,
    confirmingDelete: false,
    editing: {
      isActive: true,
      initialContent: content,
      currentContent: content,
      pending: false,
      canSubmit: false,
      slashProviderId: "claude",
      slashProfileId: null,
      mentionRoots: [],
      fallbackToGlobalMentionRoots: true,
      currentEpicId: "epic-1",
      currentChatId: "chat-1",
      clearsLaterMessages: false,
      comments: null,
      losesComments: false,
      onKeepComments: () => undefined,
      onSnapshot: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    },
    onEdit: () => undefined,
    onDeleteRequest: () => undefined,
    onDeleteConfirm: () => undefined,
    onDeleteCancel: () => undefined,
  };
}

export const MARKS: CourierThreadMarks = {
  dayBefore: new Map(),
  botBubbleTime: new Map(),
  personBubbleTime: new Map([
    ["message-1", { at: SENT_AT, label: courierClockLabel(SENT_AT) }],
  ]),
  afterRunEnd: new Set(),
  cardRunTime: new Map(),
  group: false,
  botFace: false,
  authorStart: new Set(),
  otherPersonRows: new Map(),
  unreadFrom: null,
  unreadReply: null,
  unreadCount: 0,
  unreadMore: false,
};

export const COURIER_SCOPE: CourierChatScope = {
  taskId: "task-1",
  chatId: "bot-1",
  hostId: TAB_HOST_ID,
  botChatId: "bot-1",
  botName: "Deploy bot",
  botTitle: "Deploy bot",
  canCreateThread: false,
};

function TestProviders({ children }: { readonly children: ReactNode }) {
  return createElement(ChatExpansionTestProviders, {
    tileInstanceId: "user-body-test-tile",
    children: createElement(TabHostProvider, {
      hostId: TAB_HOST_ID,
      children,
    }),
  });
}

export function render(ui: ReactNode) {
  return rtlRender(ui, { wrapper: TestProviders });
}

export function stubResizeObserver(): void {
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
}

export function visibleStatusTexts(): readonly string[] {
  return screen
    .queryAllByText(/^(Sending|Setting up|Sent · waiting for)/u)
    .filter((el) => el.closest(".sr-only") === null)
    .map((el) => el.textContent);
}

export function sendingBar(): HTMLElement | null {
  return screen.queryByTestId("courier-sending-bar");
}
