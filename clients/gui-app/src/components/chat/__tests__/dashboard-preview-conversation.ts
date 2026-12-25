import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendToPerson } from "@/components/courier/__tests__/courier-send-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * What a bot's chat holds once it answered a dashboard request with a preview:
 * the person's message, and the turn with the bot's word and its call.
 */
export function dashboardPreviewConversation(
  requestId: string,
  at: number,
): readonly ChatMessage[] {
  const send = sendToPerson({
    id: "send-1",
    message: "The new layout is ready to look at.",
    status: "completed",
    parentId: null,
  });
  return [
    {
      ...makeMessageAt(0, "user", at),
      content: "Show tokens by model on Usage",
    },
    {
      ...makeMessageAt(1, "assistant", at + 60_000),
      completedAt: at + 90_000,
      segments: [
        {
          ...send,
          id: "call-1",
          toolName: "mcp__traycer_a2a__traycer_dashboard",
          agentMessageSend: null,
          inputDetail: {
            kind: "fields",
            entries: [
              { key: "action", label: "Action", value: "change" },
              { key: "requestId", label: "Request", value: requestId },
            ],
          },
          startedAt: at + 70_000,
        },
        { ...send, startedAt: at + 80_000 },
      ],
    },
  ];
}
