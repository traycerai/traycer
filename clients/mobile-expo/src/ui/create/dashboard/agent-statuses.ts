import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useMemo } from "react";
import { needsYouAsk } from "@/components/task-bots/task-panel/task-thread-state";
import type { AgentRow } from "@/lib/factory-dashboard/dashboard-agents";
import { useScopeLive, useScopeRows } from "./scope";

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
  agentIds: readonly string[],
): ReadonlyMap<string, AgentStatus> {
  const { rows: chats, activity, needsYou, role } = useScopeLive();
  return useMemo(() => {
    const listed = new Set(agentIds);
    const parents = new Map(chats.map((chat) => [chat.id, chat.parentId]));
    const rowOf = (chatId: string): string | null => {
      const seen = new Set<string>();
      let at: string | null = chatId;
      while (at !== null && !seen.has(at)) {
        if (listed.has(at)) return at;
        seen.add(at);
        at = parents.get(at) ?? null;
      }
      return null;
    };
    const statuses = new Map<string, AgentStatus>();
    const update = (
      chatId: string,
      change: (now: AgentStatus) => AgentStatus,
    ) => {
      const agentId = rowOf(chatId);
      if (agentId !== null)
        statuses.set(agentId, change(statuses.get(agentId) ?? NOTHING_TO_SAY));
    };
    for (const chatId of activity.working)
      update(chatId, (now) => ({
        ...now,
        working: true,
        workingSince: earliest(
          now.workingSince,
          activity.since?.get(chatId) ?? null,
        ),
      }));
    if (grantedRole(role) !== null)
      for (const [chatId, reason] of needsYou)
        update(chatId, (now) => ({
          ...now,
          needsYou: { chatId, ask: needsYouAsk(reason) },
        }));
    return statuses;
  }, [activity, agentIds, chats, needsYou, role]);
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * The name of the bot each listed thread is of, by thread. Empty while the
 * list holds one bot's work, whose name would say nothing on every row.
 */
export function useThreadBotNames(
  agents: readonly AgentRow[],
): ReadonlyMap<string, string> {
  const rows = useScopeRows();
  return useMemo(() => {
    const byId = new Map(rows.map((chat) => [chat.id, chat]));
    const botIds = new Map<string, string>();
    for (const { agentId, kind } of agents) {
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
  }, [agents, rows]);
}
