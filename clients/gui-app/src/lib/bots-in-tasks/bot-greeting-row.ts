import { isBotGreetingMessage } from "@traycer/protocol/host/courier/constants";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** Whether `row` is a new bot's greeting: the reserved id, sent by Traycer. */
export function isBotGreetingRow(
  row: Pick<ChatMessage, "id" | "role" | "agentSenderInfo">,
): boolean {
  return (
    row.role === "user" &&
    isBotGreetingMessage({
      messageId: row.id,
      senderAgentId: row.agentSenderInfo?.agentId ?? null,
    })
  );
}
