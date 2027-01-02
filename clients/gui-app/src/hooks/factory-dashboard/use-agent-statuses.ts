import { useMemo } from "react";
import {
  useOpenTaskChatRows,
  useTaskNeedsYou,
} from "@/components/task-bots/task-panel/use-task-bots";
import { needsYouAsk } from "@/components/task-bots/task-panel/task-thread-state";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  useEpicAgentActivity,
  useEpicAgentRunStarts,
} from "@/stores/agent-activity-store";

export interface AgentStatus {
  /** The chat that waits for the person, and what it asks of them. */
  readonly needsYou: { readonly chatId: string; readonly ask: string } | null;
  readonly working: boolean;
  /** The earliest start among its runs; `null` until a computer says. */
  readonly workingSince: number | null;
}

const NOTHING_TO_SAY: AgentStatus = {
  needsYou: null,
  working: false,
  workingSince: null,
};

function earliest(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return a ?? b;
  return Math.min(a, b);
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
  const starts = useEpicAgentRunStarts(epicId);
  const canAnswer = isEditableRole(useEpicPermissionRole());
  const offer = useBuyingOffer();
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
    const update = (
      chatId: string,
      change: (current: AgentStatus) => AgentStatus,
    ): void => {
      const agentId = rowOf(chatId);
      if (agentId === null) return;
      statuses.set(agentId, change(statuses.get(agentId) ?? NOTHING_TO_SAY));
    };
    for (const chatId of working) {
      const startedAt = starts.get(chatId) ?? null;
      update(chatId, (current) => ({
        ...current,
        working: true,
        workingSince: earliest(current.workingSince, startedAt),
      }));
    }
    if (canAnswer) {
      for (const [chatId, reason] of reasons) {
        update(chatId, (current) => ({
          ...current,
          needsYou: { chatId, ask: needsYouAsk(reason, offer) },
        }));
      }
    }
    return statuses;
  }, [agentIds, canAnswer, chats, offer, reasons, starts, working]);
}
