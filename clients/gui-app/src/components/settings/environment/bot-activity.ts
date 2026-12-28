import { sub } from "date-fns";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
export type Unit = "days" | "weeks" | "months";
export interface Age {
  readonly amount: number;
  readonly unit: Unit;
}
export type BotFilter = Age | null;
export function matchingBots(
  bots: readonly ConnectorUsageBot[],
  now: number,
  filter: BotFilter,
) {
  if (!filter) return bots;
  const limit = sub(now, { [filter.unit]: filter.amount }).getTime();
  return bots.filter(({ activity }) => {
    if (!activity) return false;
    const at = activity.lastAt ?? activity.addedAt;
    return at === null || Date.parse(at) < limit;
  });
}

// Discord servers and individual Jira apps list bots independently of usage.
export function withServiceActivity(
  bots: readonly ConnectorUsageBot[],
  provider: "discord" | "jira",
  usage: ConnectorUsageRead,
  environmentId: string,
): readonly ConnectorUsageBot[] {
  if (!usage || usage === "loading" || usage.environmentId !== environmentId)
    return bots;
  const activity = new Map<
    string,
    NonNullable<ConnectorUsageBot["activity"]>
  >();
  for (const row of usage.installs) {
    if (!row.complete || row.provider !== provider) continue;
    for (const entry of row.bots)
      if (entry.activity) activity.set(usageBotKey(entry), entry.activity);
  }
  return bots.map((bot) => {
    const found = activity.get(usageBotKey(bot));
    return found ? { ...bot, activity: found } : bot;
  });
}
