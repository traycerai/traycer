import { withServiceActivity } from "./bot-activity";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import {
  useWaitingJiraAppBots,
  type JiraAppBot,
} from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { jiraAppOnItsWay } from "@/components/task-bots/bot-channels/jira-app-view";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import {
  connectorBots,
  withJiraBots,
  type ConnectorUse,
  type ConnectorBots,
  type ConnectorListing,
} from "./connector-list-model";
import { jiraBotsOf } from "./connector-selection";

/**
 * The bots a row counts and lists. Atlassian's takes in the ones that are in
 * Jira under their own names, which its shared connection doesn't know of, and
 * those that somebody started to add.
 */
export function useRowBots(
  service: ConnectorListing["service"],
  usage: ConnectorUsageRead,
  page: { readonly environmentId: string | null; readonly canEdit: boolean },
): ConnectorBots {
  const shared = connectorBots(service, usage);
  const count = jiraBotsOf(service)?.count ?? 0;
  const environmentId = count > 0 ? page.environmentId : null;
  const { data, isError, isFetched } = useWaitingJiraAppBots(environmentId);
  if (environmentId === null) return shared;
  const withJira = (
    list: ConnectorUse | null,
    apps: readonly JiraAppBot[],
  ): ConnectorUse | null => {
    const inJira = withActivity(withJiraBots(list, environmentId, apps), usage);
    return page.canEdit
      ? withBotsOnTheirWay(inJira, environmentId, apps)
      : inJira;
  };
  // Without a shared install only Jira apps count. Keep the summary after a
  // failed read and show recovered names even if shared usage is still loading.
  if (
    service?.events?.status === "disconnected" &&
    service.events.installs.length === 0
  ) {
    if (data !== undefined) {
      return withJira(null, data);
    }
    if (!isFetched) return null;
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
  return withJira(shared, data);
}

function withBotsOnTheirWay(
  list: ConnectorUse | null,
  environmentId: string,
  apps: readonly JiraAppBot[],
): ConnectorUse | null {
  const onTheirWay = apps.filter(
    ({ canEdit, jiraApp }) => canEdit && jiraAppOnItsWay(jiraApp) !== null,
  );
  if (onTheirWay.length === 0) return list;
  const keys = new Set(onTheirWay.map(usageBotKey));
  const inJira: ConnectorUse = list ?? {
    environmentId,
    installKey: null,
    connectedBy: null,
    connected: false,
    bots: [],
    more: 0,
  };
  return {
    ...inJira,
    // One on the shared connection stands here once.
    bots: inJira.bots.filter((bot) => !keys.has(usageBotKey(bot))),
    onTheirWay,
  };
}

function withActivity(list: ConnectorUse | null, usage: ConnectorUsageRead) {
  return list
    ? {
        ...list,
        bots: withServiceActivity(list.bots, "jira", usage, list.environmentId),
      }
    : null;
}
