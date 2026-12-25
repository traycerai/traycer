import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useJiraAppBotsQuery } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import {
  connectorBots,
  withJiraBots,
  type ConnectorBots,
  type ConnectorListing,
} from "./connector-list-model";
import { hasBotsInJira } from "./connector-selection";
import { useLastUsage } from "./use-row-panel";

/**
 * The bots a row counts and lists. Atlassian's takes in the ones that are in
 * Jira under their own names, which its shared connection doesn't know of.
 */
export function useRowBots(
  service: ConnectorListing["service"],
  page: {
    readonly usage: ConnectorUsageRead;
    readonly environmentId: string | null;
  },
): ConnectorBots {
  const usage = useLastUsage(page.usage);
  const shared = connectorBots(service, usage);
  const environmentId = hasBotsInJira(service) ? page.environmentId : null;
  const { data, isError } = useJiraAppBotsQuery(environmentId);
  if (environmentId === null) return shared;
  // Half a count is a wrong one.
  if (usage === "loading") return null;
  if (shared === "unread") return "unread";
  if (data === undefined) return isError ? "unread" : null;
  return withJiraBots(shared, environmentId, data);
}
