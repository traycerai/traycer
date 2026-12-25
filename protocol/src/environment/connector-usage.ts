import type { ConnectorUsageResponse } from "./connector-bindings";
import { connectorCatalogueProvider } from "./connector-catalogue";
import type { EnvironmentConnectorSummary } from "./connector-installs";
import { TEAMS_OWN_APPS_USAGE_KEY } from "./connector-teams-app";

export type ConnectorUsageBot =
  ConnectorUsageResponse["installs"][number]["bots"][number];

export function usageBotKey(bot: ConnectorUsageBot): string {
  return JSON.stringify([bot.taskId, bot.botOwnerKey, bot.botChatId]);
}

/** The bots in Teams, through the shared app or one of their own. */
export interface TeamsUsage {
  readonly bots: readonly ConnectorUsageBot[];
  /** Bots that `bots` doesn't name. Null where the server doesn't count them. */
  readonly more: number | null;
}

/** Null where they can't be read, or none can have an app of its own. */
export function teamsUsage(usage: ConnectorUsageResponse): TeamsUsage | null {
  const rows = usage.installs.filter(({ provider }) => provider === "teams");
  const own = rows.find(
    ({ installKey }) => installKey === TEAMS_OWN_APPS_USAGE_KEY,
  );
  if (!own?.complete || rows.some(({ complete }) => !complete)) return null;
  return {
    bots: [
      ...new Map(
        rows.flatMap(({ bots }) => bots.map((bot) => [usageBotKey(bot), bot])),
      ).values(),
    ],
    more: own.more ?? null,
  };
}

/**
 * Managed GitHub accounts have no install IDs in the service list. The
 * server supplies the complete account set together or withholds it. For
 * direct installs a stale answer from before reconnect must never match.
 */
export function connectorUsageBots(
  service: EnvironmentConnectorSummary,
  usage: ConnectorUsageResponse | undefined,
): readonly ConnectorUsageBot[] | null {
  if (service.events?.status !== "connected" || !usage) return null;
  const provider = connectorCatalogueProvider(service.catalogueId);
  const current = service.events.installs[0];
  const snapshot = service.actionSnapshot.install;
  // Discord can retain its install key across a new guild authorization.
  if (
    provider !== "github" &&
    (current === undefined ||
      current.environmentId !== usage.environmentId ||
      current.provider !== provider ||
      current.id !== snapshot?.installKey)
  )
    return null;
  // No install that the list names counts the bots with apps of their own.
  const teams = provider === "teams" ? teamsUsage(usage) : null;
  if (teams !== null) return teams.bots;
  const rows = usage.installs.filter(
    (row) =>
      row.provider === provider &&
      (provider === "github" || row.installKey === current?.id),
  );
  if (!rows.length) return null;
  const bots = new Map<string, ConnectorUsageBot>();
  for (const row of rows) {
    if (!row.complete) return null;
    if (
      provider !== "github" &&
      (snapshot === null ||
        row.ownershipGeneration !== snapshot.ownershipGeneration)
    )
      return null;
    for (const bot of row.bots) bots.set(usageBotKey(bot), bot);
  }
  return [...bots.values()];
}
