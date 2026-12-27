import {
  CONNECTOR_LIST_SERVICES,
  connectorFullName,
  connectorNameParts,
} from "@traycer/protocol/environment/connector-list";
import { useEnvironmentMcpServersQuery } from "@/hooks/environment/team/use-mcp-servers";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import {
  configurationOf,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { alwaysAvailable } from "@/lib/settings/settings-availability";
import type { SettingsSearchEntry } from "@/lib/settings-search/settings-definitions";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { useConfigurationTarget } from "./use-configuration-target";
import type { GithubListing } from "./environment-connector-list";
import { connectorPageListings } from "./connector-list-model";
import { ownAppsListings } from "./teams-connection-model";
import { useListedTeamsConnection } from "./use-teams-listing";
import { useTelegramListing } from "./use-telegram-listing";

function connectorEntry(key: string, name: string): SettingsSearchEntry {
  const parts = connectorNameParts(name);
  const full = connectorFullName(key);
  return {
    section: "mcp-servers",
    kind: "setting",
    anchor: connectorAnchor(key),
    label: name,
    keywords: [
      ...(parts.detail === null
        ? []
        : [parts.name, ...parts.detail.split(", ")]),
      ...(full === null ? [] : [full]),
    ],
    group: null,
    region: null,
    description: null,
    availableWhen: alwaysAvailable,
  };
}

/** Only read the selected configuration while searching. Never index addresses or account data. */
export function useConnectorSearchEntries(
  pick: EnvironmentPick | null,
): readonly SettingsSearchEntry[] | null {
  const target = pick === null ? null : configurationOf(pick);
  const { list, descriptor } = useConfigurationTarget(target);
  const environmentId = list.isEnabled
    ? (descriptor?.environmentId ?? null)
    : null;
  const services = useConnectorServices(environmentId);
  const servers = useEnvironmentMcpServersQuery(environmentId, false);
  const { connection } = useListedTeamsConnection(environmentId);
  const telegram = useTelegramListing(environmentId);
  // The page itself remains a destination while its rows load or need a retry.
  if (target === null || !list.isEnabled) return null;
  if (environmentId === null) return list.isSuccess ? null : [];
  if (!services.isViewAllowed() || services.accessRefused) return null;
  if (services.data === undefined || !servers.isSuccess) return [];

  const { listings, githubServers } = connectorPageListings(
    environmentId,
    services,
    servers.data,
    null,
  );
  return searchEntries(
    ownAppsListings(listings, connection ?? "unread"),
    githubServers,
    telegram.offered,
  );
}

function searchEntries(
  listings: readonly { readonly key: string; readonly name: string }[],
  githubServers: Pick<GithubListing, "hasService" | "managed" | "legacy">,
  telegram: boolean,
): readonly SettingsSearchEntry[] {
  const github =
    githubServers.hasService ||
    githubServers.managed.length > 0 ||
    githubServers.legacy.length > 0;
  const entries = new Map(
    listings.map(({ key, name }) => [key, connectorEntry(key, name)] as const),
  );
  // GitHub groups its accounts into one row. Telegram and Webhook belong to bots.
  for (const { id, name } of CONNECTOR_LIST_SERVICES) {
    if (
      id === "webhook" ||
      (id === "telegram" && telegram) ||
      (id === "github" && github)
    )
      entries.set(id, connectorEntry(id, name));
  }
  return [...entries.values()];
}
