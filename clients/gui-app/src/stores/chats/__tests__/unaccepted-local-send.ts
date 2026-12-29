import { renderHook } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { PendingUserMessage } from "@/stores/chats/chat-session-store";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * A person's send the host has not accepted yet, as the transcript draws it:
 * the row the product's own `useRenderedMessages` builds from a pending user
 * message, not a hand-written row, so a label or shape the producer changes
 * reaches every test that stands for "a local send" through here.
 */

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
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
};

interface LocalSendInput {
  readonly messageId: string;
  readonly text: string;
  /** This device's clock when it was sent. */
  readonly timestamp: number;
}

export function unacceptedLocalSend(input: LocalSendInput): ChatMessage {
  return localSend(input, false);
}

/** The same send once the host has acknowledged it: waiting for the bot. */
export function acceptedLocalSend(input: LocalSendInput): ChatMessage {
  return localSend(input, true);
}

export function pendingLocalSend(
  input: LocalSendInput,
  hostAcknowledged: boolean,
): PendingUserMessage {
  const content: JsonContent = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: input.text }] },
    ],
  };
  return {
    clientActionId: `action-${input.messageId}`,
    messageId: input.messageId,
    content,
    attachments: [],
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    timestamp: input.timestamp,
    restore: { content, browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged,
  };
}

function localSend(
  input: LocalSendInput,
  hostAcknowledged: boolean,
): ChatMessage {
  const pending = pendingLocalSend(input, hostAcknowledged);
  const value: RenderedMessagesInput = {
    messages: [],
    events: [],
    rowContext: {},
    pendingUserMessages: [pending],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-1",
    ownerId: "owner-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const { result } = renderHook(() =>
    useRenderedMessages(value, DISPLAY_CONTEXT),
  );
  if (result.current.length !== 1) {
    throw new Error("the pending send did not render as one row");
  }
  return result.current[0];
}
