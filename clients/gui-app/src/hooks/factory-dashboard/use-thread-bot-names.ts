import { useMemo } from "react";
import { useOpenTaskChatRows } from "@/components/task-bots/task-panel/use-task-bots";
import type { AgentRow } from "@/lib/factory-dashboard/dashboard-agents";

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * The name of the bot each listed thread is of, by thread. Empty while the
 * list holds one bot's work, whose name would say nothing on every row.
 */
export function useThreadBotNames(
  rows: readonly AgentRow[],
): ReadonlyMap<string, string> {
  const chats = useOpenTaskChatRows();
  return useMemo(() => {
    const byId = new Map(chats.map((chat) => [chat.id, chat]));
    const botIds = new Map<string, string>();
    for (const { agentId, kind } of rows) {
      const botId =
        kind === "thread" ? (byId.get(agentId)?.threadOf ?? null) : agentId;
      if (botId !== null) botIds.set(agentId, botId);
    }
    if (new Set(botIds.values()).size < 2) return NO_NAMES;
    const names = new Map<string, string>();
    for (const [agentId, botId] of botIds) {
      const name = byId.get(botId)?.title.trim() ?? "";
      if (agentId !== botId && name !== "") names.set(agentId, name);
    }
    return names;
  }, [chats, rows]);
}
