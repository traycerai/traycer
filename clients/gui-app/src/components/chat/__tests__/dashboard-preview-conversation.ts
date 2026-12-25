import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendToPerson } from "@/components/courier/__tests__/courier-send-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * What a bot's chat holds once it changed the dashboard as a person asked:
 * the person's message, and the turn with the bot's word and its call.
 */
export function dashboardPreviewConversation(
  /** What the call says beside its action, such as the request it answers. */
  input: Readonly<Record<string, string>>,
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
            entries: Object.entries({ action: "change", ...input }).map(
              ([key, value]) => ({ key, label: key, value }),
            ),
          },
          startedAt: at + 70_000,
        },
        { ...send, startedAt: at + 80_000 },
      ],
    },
  ];
}
