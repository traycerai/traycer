import { use } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";

/**
 * Whether the bot's settings can open in the task session around the caller.
 * Missing chats are conclusive only after the session has projected its first
 * list. A failed re-point may still be establishing a successor.
 */
export function useUsageBotStatus(
  bot: Pick<ConnectorUsageBot, "botChatId" | "botOwnerKey">,
): "pending" | "ready" | "failed" {
  const presentation = use(EpicSessionPresentationContext);
  const listed = useMaybeEpicStore((state) => {
    if (state.chatRecordListFailed) return "failed";
    if (!state.snapshotLoaded || !state.chatRecordListAuthoritative)
      return "pending";
    const chat = chatRow(state.chats.byId, bot.botChatId);
    return chat !== null &&
      chat.userId === bot.botOwnerKey &&
      chat.archivedAt === null
      ? "ready"
      : "failed";
  }, "pending");
  if (presentation?.kind === "establishing") return "pending";
  if (presentation?.kind === "failed")
    return presentation.successorPending || presentation.retryAtCapacity
      ? "pending"
      : "failed";
  return listed;
}
