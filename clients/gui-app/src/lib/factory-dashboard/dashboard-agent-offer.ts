import type { FactoryDashboardNotice } from "@traycer/protocol/host/factory-dashboard";

/** Why an agent is the one a request goes to unless the person picks another. */
export type AgentOfferReason = "lastChange" | "lastWritten";

export interface AgentOffer {
  readonly chatId: string;
  readonly reason: AgentOfferReason | null;
}

/**
 * Whom the form names first: the agent that last changed this dashboard,
 * while it is idle, else the last one the person wrote to, else `fallback`.
 */
export function offeredAgent(input: {
  /** The agents the person can write to. */
  readonly chatIds: readonly string[];
  /** Newest first. */
  readonly notices: readonly FactoryDashboardNotice[];
  readonly isWorking: (chatId: string) => boolean;
  readonly lastWrittenChatId: string | null;
  readonly fallbackChatId: string | null;
}): AgentOffer | null {
  const { chatIds, fallbackChatId, isWorking, lastWrittenChatId } = input;
  const last = lastChanger(input.notices, chatIds);
  if (last !== null && !isWorking(last))
    return { chatId: last, reason: "lastChange" };
  if (lastWrittenChatId !== null && chatIds.includes(lastWrittenChatId))
    return { chatId: lastWrittenChatId, reason: "lastWritten" };
  return fallbackChatId === null
    ? null
    : { chatId: fallbackChatId, reason: null };
}

/** The agent of the newest change made by one the person can write to. */
export function lastChanger(
  notices: readonly FactoryDashboardNotice[],
  chatIds: readonly string[],
): string | null {
  for (const { actor } of notices) {
    if (actor.agentId !== null && chatIds.includes(actor.agentId))
      return actor.agentId;
  }
  return null;
}

/** What the chosen agent is doing, and why it is the one offered. */
export function agentStatusText(
  working: boolean,
  reason: AgentOfferReason | null,
): string {
  if (working) return "Working, starts after its current work";
  switch (reason) {
    case "lastChange":
      return "Idle, made the last change here";
    case "lastWritten":
      return "Idle, the last one you wrote to";
    case null:
      return "Idle";
  }
}
