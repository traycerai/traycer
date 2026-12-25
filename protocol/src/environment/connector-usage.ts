import type { ConnectorUsageResponse } from "./connector-bindings";
import { connectorCatalogueProvider } from "./connector-catalogue";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "./connector-installs";

export type ConnectorUsageBot =
  ConnectorUsageResponse["installs"][number]["bots"][number];

export function usageBotKey(
  bot: Pick<ConnectorUsageBot, "taskId" | "botOwnerKey" | "botChatId">,
): string {
  return JSON.stringify([bot.taskId, bot.botOwnerKey, bot.botChatId]);
}

/** Whether bots still hang on this service: connected, waiting or lost. */
function holdsBots(
  events: NonNullable<EnvironmentConnectorSummary["events"]>,
): boolean {
  return (
    events.status !== "disconnected" ||
    events.installs[0]?.statusReason === CONNECTOR_ACCESS_ENDED
  );
}

/**
 * Managed GitHub accounts have no install IDs in the service list. The
 * server supplies the complete account set together or withholds it. For
 * direct installs a stale answer from before reconnect must never match. A
 * waiting or lost install has no connection for the answer to be stale about.
 *
 * Null means that the bots are not known. The server answers for a waiting and
 * a lost install as it does for a connected one, so there too a missing row is
 * an answer that couldn't be read, never "no bots".
 */
export function connectorUsageBots(
  service: EnvironmentConnectorSummary,
  usage: ConnectorUsageResponse | undefined,
): readonly ConnectorUsageBot[] | null {
  const { events } = service;
  if (!events || !holdsBots(events) || !usage) return null;
  const provider = connectorCatalogueProvider(service.catalogueId);
  const current = events.installs[0];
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
      events.status === "connected" &&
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
