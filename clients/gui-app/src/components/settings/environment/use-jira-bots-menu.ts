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
import { useConfigurationIsPersonal } from "./configuration-source";
import { canConnectTools, type ConnectorListing } from "./connector-list-model";
import type {
  ConnectorMenuEntry,
  ConnectorMenuItem,
} from "./connector-list-row";
import { jiraBotsOf } from "./connector-selection";
import { useConfigurationName } from "./mcp-servers-model";

/** Atlassian's menu while bots are in Jira under their own names; any other's as it is. */
export function useJiraBotsMenu(
  listing: ConnectorListing,
  page: {
    readonly canEdit: boolean;
    readonly environmentId: string | null;
    /** Starts today's sign-in, for the tools alone. */
    readonly onPress: (listing: ConnectorListing, opener: HTMLElement) => void;
  },
  items: readonly ConnectorMenuEntry[],
): readonly ConnectorMenuEntry[] {
  const openLink = useOpenLink();
  const personal = useConfigurationIsPersonal();
  const team = useConfigurationName();
  const { count, siteUrls } = jiraBotsOf(listing.service) ?? {
    count: 0,
    siteUrls: [],
  };
  const { data: bots = [] } = useJiraAppBotsQuery(
    count > 0 ? page.environmentId : null,
  );
  if (count === 0) return items;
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
    ...(page.canEdit &&
    listing.standing === "connected" &&
    canConnectTools(listing)
      ? [
          item(JIRA_APP_COPY.connectTools, (menu) =>
            page.onPress(listing, menu),
          ),
        ]
      : []),
    ...items.map((entry) =>
      entry.label === COPY.disconnect && !personal
        ? {
            ...entry,
            label: `${COPY.disconnect} for ${team}`,
            destructive: true,
          }
        : entry,
    ),
  ];
}
