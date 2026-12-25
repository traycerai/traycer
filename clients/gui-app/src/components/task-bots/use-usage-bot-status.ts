import { use } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";

type HeldTaskStatus = "pending" | "ready" | "failed";

/**
 * Whether the task session around the caller has read which chats it has. A
 * failed re-point may still be establishing a successor.
 */
export function useHeldTaskStatus(): HeldTaskStatus {
  const presentation = use(EpicSessionPresentationContext);
  const listed = useMaybeEpicStore<HeldTaskStatus>((state) => {
    if (state.chatRecordListFailed) return "failed";
    return state.snapshotLoaded && state.chatRecordListAuthoritative
      ? "ready"
      : "pending";
  }, "pending");
  if (presentation?.kind === "establishing") return "pending";
  if (presentation?.kind === "failed")
    return presentation.successorPending || presentation.retryAtCapacity
      ? "pending"
      : "failed";
  return listed;
}

/**
 * Whether the bot's settings can open in the task session around the caller.
 * A missing chat is conclusive only once the task has read its chats.
 */
export function useUsageBotStatus(
  bot: Pick<ConnectorUsageBot, "botChatId" | "botOwnerKey">,
): HeldTaskStatus {
  const task = useHeldTaskStatus();
  const listed = useMaybeEpicStore((state) => {
    const chat = chatRow(state.chats.byId, bot.botChatId);
    return (
      chat !== null &&
      chat.userId === bot.botOwnerKey &&
      chat.archivedAt === null
    );
  }, false);
  return task === "ready" && !listed ? "failed" : task;
}
