import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import {
  CONNECTOR_LIST_COPY as COPY,
  jiraSiteName,
} from "@traycer/protocol/environment/connector-list";
import {
  jiraAppsPages,
  useJiraAppBotsQuery,
} from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { useOpenLink } from "@/lib/links/open-link";
import { canConnectTools, type ConnectorListing } from "./connector-list-model";
import type { ConnectorMenuItem } from "./connector-list-row";
import type { ConnectorListPage } from "./connector-settled-row";
import { jiraBotsOf } from "./connector-selection";

/**
 * Atlassian's menu while bots are in Jira under their own names, or on their way
 * there; any other's as it is.
 */
export function useJiraBotsMenu(
  listing: ConnectorListing,
  page: {
    readonly canEdit: boolean;
    readonly environmentId: string | null;
    /** Starts today's sign-in, for the tools alone. */
    readonly onPress: (listing: ConnectorListing, opener: HTMLElement) => void;
    readonly onAddJiraBot: ConnectorListPage["onAddJiraBot"];
  },
  items: readonly ConnectorMenuItem[],
): readonly ConnectorMenuItem[] {
  const openLink = useOpenLink();
  const { count, siteUrls } = jiraBotsOf(listing.service) ?? {
    count: 0,
    siteUrls: [],
  };
  const { data: bots = [] } = useJiraAppBotsQuery(
    count > 0 ? page.environmentId : null,
  );
  const waits = listing.standing === "bot-waits";
  if (count === 0 && !waits) return items;
  const item = (
    label: string,
    onSelect: ConnectorMenuItem["onSelect"],
  ): ConnectorMenuItem => ({
    label,
    onSelect,
    opensPanel: false,
    destructive: false,
  });
  const open = (label: string, url: string): ConnectorMenuItem =>
    item(label, () => void openLink(url, "account", null));
  return [
    ...siteUrls.map((url) =>
      open(
        siteUrls.length === 1 ? COPY.openJira : `Open ${jiraSiteName(url)}`,
        url,
      ),
    ),
    ...jiraAppsPages(bots).map(({ label, url }) => open(label, url)),
    // The row's own button goes on with the bots on their way.
    ...(page.canEdit && waits
      ? [
          item(JIRA_APP_COPY.addBot, (menu) =>
            page.onAddJiraBot(listing, menu, null),
          ),
        ]
      : []),
    ...(page.canEdit &&
    (listing.standing === "connected" || waits) &&
    canConnectTools(listing)
      ? [
          item(JIRA_APP_COPY.connectTools, (menu) =>
            page.onPress(listing, menu),
          ),
        ]
      : []),
    ...items,
  ];
}
