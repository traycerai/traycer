import { useMemo } from "react";
import {
  useOpenTaskChatRows,
  useTaskNeedsYou,
} from "@/components/task-bots/task-panel/use-task-bots";
import { needsYouAsk } from "@/components/task-bots/task-panel/task-thread-state";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";

export interface AgentStatus {
  /** The chat that waits for the person, and what it asks of them. */
  readonly needsYou: { readonly chatId: string; readonly ask: string } | null;
  readonly working: boolean;
}

/**
 * What the listed agents are doing now, by agent id. A worker's state is its
 * bot's or thread's, as its figures are. Nobody "needs" a person who may only
 * look.
 */
export function useAgentStatuses(
  epicId: string,
  agentIds: readonly string[],
): ReadonlyMap<string, AgentStatus> {
  const chats = useOpenTaskChatRows();
  const reasons = useTaskNeedsYou(epicId, chats);
  const { working } = useEpicAgentActivity(epicId);
  const canAnswer = isEditableRole(useEpicPermissionRole());
  return useMemo(() => {
    const listed = new Set(agentIds);
    const parents = new Map(chats.map((chat) => [chat.id, chat.parentId]));
    const rowOf = (chatId: string): string | null => {
      const seen = new Set<string>();
      let at: string | null | undefined = chatId;
      while (at !== null && at !== undefined && !seen.has(at)) {
        if (listed.has(at)) return at;
        seen.add(at);
        at = parents.get(at);
      }
      return null;
    };
    const statuses = new Map<string, AgentStatus>();
    const add = (chatId: string, change: Partial<AgentStatus>): void => {
      const agentId = rowOf(chatId);
      if (agentId === null) return;
      const current = statuses.get(agentId) ?? {
        needsYou: null,
        working: false,
      };
      statuses.set(agentId, { ...current, ...change });
    };
    for (const chatId of working) add(chatId, { working: true });
    if (canAnswer) {
      for (const [chatId, reason] of reasons) {
        add(chatId, { needsYou: { chatId, ask: needsYouAsk(reason) } });
      }
    }
    return statuses;
  }, [agentIds, canAnswer, chats, reasons, working]);
}
