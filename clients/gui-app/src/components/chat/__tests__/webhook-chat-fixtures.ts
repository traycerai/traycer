import type {
  WebhookRequestDrawing,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessage } from "./chat-message-fixtures";

const BINDING_ID = "44444444-4444-4444-8444-444444444444";

export const WEBHOOK_STAMP: WebhookStamp = {
  kind: "ask",
  bindingId: BINDING_ID,
  name: "Alerts",
  instruction: "Investigate each alert.",
  receiverChatId: null,
  state: "waiting",
  reason: null,
};

/** The persisted call that leaves a webhook's card. */
export function webhookCall(
  toolName: string,
  webhook: WebhookStamp | undefined,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "tool-webhook",
    status: "completed",
    timestamp: 3000,
    startedAt: 2000,
    endedAt: 3000,
    toolName,
    inputSummary: null,
    inputDetail: null,
    error: null,
    ...(webhook === undefined ? {} : { webhook }),
  };
}

export const WEBHOOK_REQUEST: WebhookRequestDrawing = {
  bindingId: BINDING_ID,
  name: "Alerts",
  title: "Checkout errors",
  fields: [{ label: "Service", value: "web-checkout" }],
  raw: '{"title":"Checkout errors","Service":"web-checkout","trace":"hidden-trace"}',
  cut: false,
  test: false,
};

/** What the agent reads for that request, which the chat never draws. */
const AGENT_TEXT = "Investigate each alert.\n\nagent-only words";

export function webhookRow(
  webhook: WebhookRequestDrawing,
  sentAt: number,
): ChatMessage {
  return {
    ...makeMessage(1, "user"),
    content: AGENT_TEXT,
    createdAt: sentAt,
    externalMessage: {
      sender: { displayName: null, provider: "webhook" },
      replyable: false,
      late: false,
      webhook,
    },
  };
}
