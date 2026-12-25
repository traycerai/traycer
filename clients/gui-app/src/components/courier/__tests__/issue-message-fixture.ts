import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** An issue a trigger brought, as the row at `index`. */
export function issueMessage(
  index: number,
  reference: string,
  createdAt: number,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", createdAt),
    content: "TypeError in checkout",
    externalMessage: {
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: {
        title: "TypeError in checkout",
        url: null,
        reference,
        facts: [],
        triggers: [],
        batch: null,
      },
    },
  };
}
