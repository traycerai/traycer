import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useJiraAppBotsQuery } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import {
  connectorBots,
  withJiraBots,
  type ConnectorBots,
  type ConnectorListing,
} from "./connector-list-model";
import { jiraBotsOf } from "./connector-selection";

/**
 * The bots a row counts and lists. Atlassian's takes in the ones that are in
 * Jira under their own names, which its shared connection doesn't know of.
 */
export function useRowBots(
  service: ConnectorListing["service"],
  usage: ConnectorUsageRead,
  currentEnvironmentId: string | null,
): ConnectorBots {
  const shared = connectorBots(service, usage);
  const count = jiraBotsOf(service)?.count ?? 0;
  const environmentId = count > 0 ? currentEnvironmentId : null;
  const { data, isError, isFetched } = useJiraAppBotsQuery(environmentId);
  if (environmentId === null) return shared;
  // Without a shared install the service summary already counts every
  // connected bot. Keep that count while the failed list is asked for again.
  if (
    data === undefined &&
    isFetched &&
    service?.events?.status === "disconnected" &&
    service.events.installs.length === 0
  ) {
    return {
      environmentId,
      installKey: null,
      connectedBy: null,
      connected: false,
      bots: [],
      more: count,
    };
  }
  // Half a count is a wrong one.
  if (usage === "loading") return null;
  if (shared === "unread") return "unread";
  if (data === undefined) return isError ? "unread" : null;
  return withJiraBots(shared, environmentId, data);
}
