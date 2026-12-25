import type { ConnectorUsageResponse } from "./connector-bindings";
import { connectorCatalogueProvider } from "./connector-catalogue";
import type { EnvironmentConnectorSummary } from "./connector-installs";

export type ConnectorUsageBot =
  ConnectorUsageResponse["installs"][number]["bots"][number];

export function usageBotKey(bot: ConnectorUsageBot): string {
  return JSON.stringify([bot.taskId, bot.botOwnerKey, bot.botChatId]);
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

/** The bots that have a webhook, or null where that couldn't be read. */
export function webhookUsageBots(
  usage: ConnectorUsageResponse | undefined,
): readonly ConnectorUsageBot[] | null {
  return usage?.webhooks?.complete === true ? usage.webhooks.bots : null;
}
