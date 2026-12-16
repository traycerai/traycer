import type { ReactNode } from "react";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import type {
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const NOW = 1_700_000_000_000;
const MODEL_FACING_TEXT =
  "The person replied through Traycer: continue with option zebra-17.";

export type RequestAnswerScope =
  | {
      readonly kind: "attachment";
      readonly value: ChatAttachmentScopeValue;
    }
  | {
      readonly kind: "courier";
      readonly value: CourierChatScope;
      readonly skin: boolean;
      readonly epicSession: OpenEpicStoreHandle;
    };

export function withScope(
  children: ReactNode,
  scope: RequestAnswerScope,
): ReactNode {
  const scoped =
    scope.kind === "attachment" ? (
      <ChatAttachmentScopeContext.Provider value={scope.value}>
        {children}
      </ChatAttachmentScopeContext.Provider>
    ) : (
      <EpicSessionContext value={scope.epicSession}>
        <CourierChatScopeContext value={scope.value}>
          <CourierSkinContext value={scope.skin}>{children}</CourierSkinContext>
        </CourierChatScopeContext>
      </EpicSessionContext>
    );
  return <TooltipProvider>{scoped}</TooltipProvider>;
}

export function seatAskingBlock(
  session: RequestSession,
  stamp: ChatRequestStamp,
  command: string | null,
): void {
  const message: OpenMessage = {
    role: "assistant",
    messageId: "turn-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Agent",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "approval",
        blockId: "ask-block",
        status: "completed",
        timestamp: NOW,
        toolName: "bash",
        description: null,
        inputSummary: command,
        inputDetail: command === null ? null : { kind: "command", command },
        decision: null,
        request: stamp,
      },
    ],
    startedAt: NOW,
    timestamp: NOW,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
  session.handle.store.setState({ messages: [message] });
}

export function row(
  id: string,
  role: ChatMessage["role"],
  segments: ChatMessage["segments"],
): ChatMessage {
  return {
    id,
    role,
    content: "",
    segments,
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: id,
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

export function answerRow(
  requestId: string,
  sentAt: number | null,
): ChatMessage {
  return {
    ...row(`request-answer:${requestId}`, "user", []),
    content: MODEL_FACING_TEXT,
    ...(sentAt === null ? {} : { sentAt }),
    agentSenderInfo: {
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
}

export function askingRow(
  id: string,
  requestId: string,
  settled: ChatRequestSettlement,
): ChatMessage {
  return {
    ...row(`asking-${id}`, "assistant", []),
    segments: [
      {
        id: `segment-${id}`,
        kind: "approval",
        toolName: "bash",
        description: null,
        inputSummary: null,
        inputDetail: null,
        decision: null,
        request: stampOf(requestId, null, settled),
      },
    ],
  };
}
