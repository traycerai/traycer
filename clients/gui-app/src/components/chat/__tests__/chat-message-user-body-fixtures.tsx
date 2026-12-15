import type { ReactNode } from "react";
import { render as rtlRender, screen } from "@testing-library/react";
import { vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type {
  ChatMessageDeliveryPhase,
  ChatMessageUserActions,
} from "@/components/chat/chat-message";
import { LayoutOverrideContext } from "@/lib/layout-overrides";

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

export const MARKS: CourierThreadMarks = {
  dayBefore: new Map(),
  botBubbleTime: new Map(),
  personBubbleTime: new Map([
    ["message-1", { at: SENT_AT, label: courierClockLabel(SENT_AT) }],
  ]),
  afterRunEnd: new Set(),
  cardRunTime: new Map(),
  group: false,
  authorStart: new Set(),
  otherPersonRows: new Map(),
  unreadFrom: null,
};

const scope: CourierChatScope = {
  taskId: "task-1",
  chatId: "bot-1",
  hostId: TAB_HOST_ID,
  botChatId: "bot-1",
  botName: "Deploy bot",
  botTitle: "Deploy bot",
  canCreateThread: false,
};

export function Conversation(props: {
  readonly bubbles: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <CourierSkinContext value={props.bubbles}>
      <CourierChatScopeContext value={scope}>
        {props.children}
      </CourierChatScopeContext>
    </CourierSkinContext>
  );
}

export function Stamped(props: {
  readonly bubbles: boolean;
  readonly hidden: boolean;
  readonly message: ChatMessageModel;
}): ReactNode {
  return (
    <LayoutOverrideContext
      value={
        props.hidden ? { values: { timestamps: { shown: "hidden" } } } : {}
      }
    >
      <CourierThreadContext value={MARKS}>
        <Conversation bubbles={props.bubbles}>
          <UserMessageBody actions={null} message={props.message} />
        </Conversation>
      </CourierThreadContext>
    </LayoutOverrideContext>
  );
}

export function TestProviders({ children }: { readonly children: ReactNode }) {
  return (
    <ChatExpansionTestProviders tileInstanceId="user-body-test-tile">
      <TabHostProvider hostId={TAB_HOST_ID}>{children}</TabHostProvider>
    </ChatExpansionTestProviders>
  );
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
