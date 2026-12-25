import type { ExternalEvent } from "@/components/chat/external-sender-label";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";

export const INCIDENT: ExternalEvent = {
  title: "Checkout API error rate above 5%",
  url: "https://acme.pagerduty.com/incidents/Q1CHECKOUT",
  reference: "#27",
  facts: ["Incident triggered", "High", "checkout-api"],
  triggers: [{ bindingId: "trigger-1", line: "checkout-api · High urgency" }],
  batch: null,
};

/** The message a computer sends for an incident that happened at `at`. */
export function incidentMessage(
  index: number,
  at: number,
  event: ExternalEvent,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", at),
    externalMessage: {
      sender: { displayName: null, provider: "pagerduty" },
      replyable: false,
      late: false,
      occurredAt: at,
      event,
    },
  };
}
