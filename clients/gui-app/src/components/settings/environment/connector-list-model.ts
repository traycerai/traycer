import { connectorKey } from "@traycer/protocol/environment/custom-connector-requests";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  CONNECTOR_CATALOGUE,
  catalogueEntryUrls,
  connectorOffered,
  connectorCatalogueProvider,
  isGithubMcpUrl,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorServiceConnection,
  endedToolsServerId,
  sharedJiraNeedsSignIn,
  type EnvironmentConnectorSummary,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import {
  connectorUnnamedBots,
  connectorUsageBots,
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import {
  CONNECTOR_LIST_SERVICES,
  connectorAddress,
  connectorFailureLine,
  jiraSiteName,
  connectorFullName,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import {
  linearNeed,
  linearNeedLine,
  type LinearNeed,
} from "@traycer/protocol/environment/linear-standing";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { JiraAppBot } from "@/hooks/bot-connectors/use-jira-app-bots-query";
import type {
  ConnectorServicesFencedRead,
  ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import type {
  EnvironmentMcpServer,
  GuardedConnectorFence,
} from "@/hooks/environment/team/use-mcp-servers";
import {
  connectorAccessEnded,
  connectorShownAccount,
  hasBotsInJira,
  isManagedElsewhere,
  jiraBotsOf,
  ownedCatalogueId,
  unifiedConnectStep,
} from "./connector-selection";
import {
  connectorApprovalEnded,
  connectorApprovalWait,
  connectorLost,
  connectorWebhookStopped,
} from "./connector-approval";
import type { ConnectorTone } from "./connector-list-row";
import type { ReturnView } from "./connector-return-broker";

export interface ListedConnectorModel {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly uncertain: boolean;
  readonly owned: EnvironmentConnectorSummary | undefined;
  readonly connected: boolean;
  /** An owned service holds something to disconnect and misses a part. */
  readonly partly: boolean;
}

/** A listed server as the two reads are compared: its id and its address. */
interface ListedServerAddress {
  readonly serverId: string;
  readonly url: string | null;
}

/**
 * The combined rows this page rendered, and the read they came from. They are
 * one value so that a stamp taken from a row can only be fenced to the read
 * that row was rendered from, whatever the cache holds by the time the write
 * it carries settles.
 */
export interface RenderedConnectorRows {
  readonly rows: readonly EnvironmentConnectorSummary[];
  readonly read: ConnectorServicesFencedRead | null;
}

/**
 * The two reads of one catalogue address do not agree: the combined row
 * renders no tools server yet, or the server it names is gone from the list or
 * no longer sits at this catalogue address. Either way this address has no
 * fence a write may carry, and a write sent without one is resolved by
 * address, so it would reach the row the combined read still calls canonical -
 * which, after a retarget, is a different server than the one on screen.
 */
export function toolsReadsDisagree(input: {
  readonly url: string | null;
  readonly combined: readonly EnvironmentConnectorSummary[];
  readonly listed: readonly ListedServerAddress[];
}): boolean {
  const entry = catalogueEntry(input.url);
  if (entry === undefined) return false;
  const row = input.combined.find((item) => item.catalogueId === entry.id);
  if (row === undefined || row.tools === null) return false;
  const named = row.tools.serverId;
  if (named === null) return true;
  const selected = input.listed.find((server) => server.serverId === named);
  return (
    selected === undefined || catalogueEntry(selected.url)?.id !== entry.id
  );
}

/** A catalogue create's rendered absence; "pending" while the read on screen predates a row. */
export function renderedAbsenceFence(
  combined: RenderedConnectorRows,
  catalogueId: string,
): GuardedConnectorFence | "pending" | null {
  const row = combined.rows.find((item) => item.catalogueId === catalogueId);
  if (row === undefined || row.tools === null) return null;
  if (row.tools.serverId !== null) return "pending";
  return {
    stamp: { catalogueId: row.catalogueId, actionSnapshot: row.actionSnapshot },
    read: combined.read,
  };
}

/** The selected tools row's rendered fence; "pending" while the two reads disagree. */
export function renderedToolsFence(
  combined: RenderedConnectorRows,
  server: ListedServerAddress,
  listed: readonly ListedServerAddress[],
): GuardedConnectorFence | "pending" | null {
  const service = combined.rows.find(
    (row) => row.tools?.serverId === server.serverId,
  );
  if (service === undefined) {
    return toolsReadsDisagree({
      url: server.url,
      combined: combined.rows,
      listed,
    })
      ? "pending"
      : null;
  }
  return {
    stamp: {
      catalogueId: service.catalogueId,
      actionSnapshot: service.actionSnapshot,
    },
    read: combined.read,
  };
}

export function listedConnectorModel(
  server: ConfigurationConnectorServer,
  combined: readonly EnvironmentConnectorSummary[],
  combinedUnavailable: boolean,
  listed: readonly ListedServerAddress[],
): ListedConnectorModel {
  const service = combined.find(
    (row) => row.tools?.serverId === server.serverId,
  );
  const uncertain =
    (combinedUnavailable && catalogueEntry(server.url) !== undefined) ||
    (service === undefined &&
      toolsReadsDisagree({ url: server.url, combined, listed }));
  if (service === undefined || ownedCatalogueId(service.catalogueId) === null) {
    return {
      service,
      uncertain,
      owned: undefined,
      connected: server.oauthConnected,
      partly: false,
    };
  }
  return {
    service,
    uncertain,
    owned: service,
    connected: connectorServiceConnection(service) === "connected",
    partly: partlyConnected(service, server),
  };
}

function partlyConnected(
  service: EnvironmentConnectorSummary,
  server: ConfigurationConnectorServer,
): boolean {
  const connection = connectorServiceConnection(service);
  // The server list can hold a sign-in the combined read doesn't show yet.
  // A switched-off server holds one that nothing uses.
  return (
    connection === "partly_connected" ||
    (connection === "not_connected" &&
      server.item !== null &&
      connectorSignedIn(server))
  );
}

/** A server that has what it signs in with, whether or not it is switched on. */
function connectorSignedIn(server: ConfigurationConnectorServer): boolean {
  return (
    server.authType !== "OAUTH" || server.oauthConnected || server.ownCredential
  );
}

export function connectorSwitchedOff(
  server: ConfigurationConnectorServer,
): boolean {
  return server.item === null && connectorSignedIn(server);
}

/**
 * A catalogue service with something to disconnect. Null for a connector a
 * person added by hand, and for a leftover row that holds no sign-in.
 */
function catalogueConnection(
  server: ConfigurationConnectorServer,
  model: ListedConnectorModel,
): "on" | "off" | null {
  const { service } = model;
  if (service === undefined || catalogueLabel(server) === null) return null;
  if (connectorSwitchedOff(server)) return "off";
  return connectorSignedIn(server) ||
    connectorServiceConnection(service) !== "not_connected" ||
    connectorLost(service)
    ? "on"
    : null;
}

/**
 * A pasted credential, or a server that needs none, has no sign-in to end:
 * disconnecting it removes the server.
 */
export function disconnectRemovesServer(
  server: ConfigurationConnectorServer,
  service: EnvironmentConnectorSummary,
): boolean {
  return (
    (server.authType !== "OAUTH" || server.ownCredential) &&
    (service.events === null || service.events.status === "disconnected") &&
    !hasBotsInJira(service)
  );
}

function isOAuthCatalogueServer(
  server: ConfigurationConnectorServer,
  entry: ConnectorCatalogueEntry | undefined,
): entry is ConnectorCatalogueEntry {
  return (
    entry !== undefined &&
    entry.id !== "github" &&
    entry.id !== "square" &&
    entry.signIn !== "none" &&
    server.authType === "OAUTH" &&
    !server.ownCredential
  );
}

function foldedConnectorEntry(
  server: ConfigurationConnectorServer,
  allServers: readonly ConfigurationConnectorServer[],
  serviceRows: RenderedConnectorRows["rows"],
  environmentId: string | null,
): ConnectorCatalogueEntry | null {
  const entry = catalogueEntry(server.url);
  if (
    environmentId === null ||
    server.oauthConnected ||
    !isOAuthCatalogueServer(server, entry) ||
    // Its tile is not offered, so an unfinished one keeps a row of its own.
    !connectorOffered(entry.id)
  ) {
    return null;
  }
  const service = serviceRows.find((row) => row.catalogueId === entry.id);
  if (service === undefined || service.tools?.status === "connected") {
    return null;
  }
  // Beside a connected bot only an entry without an item folds: a computer's
  // own settings hang on an item.
  if (service.events?.status === "connected" && server.item !== null) {
    return null;
  }
  const namedServerId = service.tools === null ? null : service.tools.serverId;
  if (namedServerId !== null) {
    return namedServerId === server.serverId ? entry : null;
  }
  const sameKind = allServers.filter(
    (candidate) =>
      isEntryUrl(candidate.url, entry) &&
      isOAuthCatalogueServer(candidate, entry),
  );
  return sameKind.length === 1 ? entry : null;
}

/** The names and keys behind both the Connectors page and Settings search. */
export function connectorPageListings(
  environmentId: string | null,
  services: ConnectorServicesResult,
  saved: readonly ConfigurationConnectorServer[],
  disconnecting: EnvironmentConnectorSummary | null,
) {
  const listed = saved.filter((server) => !server.omittedFromComputers);
  let rows = services.data?.connectors ?? [];
  if (
    services.isSuccess &&
    services.isViewAllowed() &&
    !services.accessRefused &&
    disconnecting
  ) {
    const index = rows.findIndex(
      (row) => row.catalogueId === disconnecting.catalogueId,
    );
    rows =
      index < 0 ? [...rows, disconnecting] : rows.with(index, disconnecting);
  }
  const { genericServers, githubServers } = githubServerRows(rows, listed);
  const listings = connectorListings({
    servers: genericServers,
    saved,
    listed,
    rows,
    readAt: services.readAt,
    environmentId,
    combinedUnavailable: environmentId !== null && services.data === undefined,
  });
  return { rows, genericServers, githubServers, listings };
}

export function githubServerRows(
  rows: RenderedConnectorRows["rows"],
  listed: readonly ConfigurationConnectorServer[],
) {
  const githubService = rows.find((row) => row.catalogueId === "github");
  const githubIds = new Set(
    githubService && "github" in githubService
      ? githubService.github.accounts.map((account) => account.toolsServerId)
      : [],
  );
  const managed: ConfigurationConnectorServer[] = [];
  const legacy: ConfigurationConnectorServer[] = [];
  const genericServers: ConfigurationConnectorServer[] = [];
  for (const server of listed) {
    if (server.managedGithub !== undefined) managed.push(server);
    else if (!githubIds.has(server.serverId)) {
      if (isGithubMcpUrl(server.url)) legacy.push(server);
      else if (server.serverId !== githubService?.tools?.serverId)
        genericServers.push(server);
    }
  }
  return {
    listed,
    genericServers,
    githubServers: { hasService: githubService !== undefined, managed, legacy },
  };
}

export function serviceActionUnavailable(
  service: EnvironmentConnectorSummary | undefined,
  server: EnvironmentMcpServer | undefined,
): boolean {
  if (service === undefined || ownedCatalogueId(service.catalogueId) === null)
    return false;
  if (
    service.tools !== null &&
    service.tools.serverId !== null &&
    server === undefined
  )
    return true;
  if (service.events === null) return false;
  if (unifiedConnectStep(service).kind === "unavailable") return true;
  return isManagedElsewhere(service.events);
}

function sameConnectorUrl(first: string | null, second: string): boolean {
  if (first === null) return false;
  try {
    const a = new URL(first);
    const b = new URL(second);
    return (
      a.search === "" &&
      a.hash === "" &&
      a.origin === b.origin &&
      a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

function isEntryUrl(
  url: string | null,
  entry: ConnectorCatalogueEntry,
): boolean {
  return catalogueEntryUrls(entry).some((own) => sameConnectorUrl(url, own));
}

export function catalogueEntry(
  url: string | null,
): ConnectorCatalogueEntry | undefined {
  return CONNECTOR_CATALOGUE.find((entry) => isEntryUrl(url, entry));
}

export function catalogueLabel(server: EnvironmentMcpServer): string | null {
  const entry = catalogueEntry(server.url);
  if (entry === undefined) return null;
  if (server.name === entry.id) return entry.name;
  const prefix = `${entry.id}-`;
  if (!server.name.startsWith(prefix)) return null;
  const suffix = server.name.slice(prefix.length);
  const number = Number(suffix);
  return Number.isSafeInteger(number) &&
    number >= 2 &&
    String(number) === suffix
    ? `${entry.name} ${suffix}`
    : null;
}

/**
 * Whether a Disconnect ends the environment's own Linear, which asks in its own
 * words. `server` is the tools entry with a row of its own: named by hand, it
 * is asked about by that name, as any other.
 */
export function endsOwnLinear(
  catalogueId: string | undefined,
  server: EnvironmentMcpServer | undefined,
): boolean {
  return (
    catalogueId === "linear" &&
    (server === undefined || catalogueLabel(server) !== null)
  );
}

export function connectorDisplayName(server: EnvironmentMcpServer): string {
  return catalogueLabel(server) ?? server.name;
}

export function availableConnectorName(
  id: string,
  names: readonly string[],
): string {
  const used = new Set(names.map((name) => connectorKey(name).toLowerCase()));
  if (!used.has(connectorKey(id).toLowerCase())) return id;
  for (let number = 2; ; number += 1) {
    const suffix = `-${number}`;
    const candidate = `${id.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(connectorKey(candidate).toLowerCase())) return candidate;
  }
}

export function canToggleConnector(
  server: {
    readonly authType: string | null;
    readonly oauthConnected: boolean;
    readonly item: unknown;
    readonly credential: { readonly kind: string };
  },
  pending: boolean,
): boolean {
  return (
    !pending &&
    (server.authType !== "OAUTH" ||
      server.oauthConnected ||
      server.credential.kind === "secret" ||
      server.item !== null)
  );
}

export function connectorConfigured(server: {
  readonly authType: string | null;
  readonly oauthConnected: boolean;
  readonly item: unknown;
}): boolean {
  return server.authType === "OAUTH"
    ? server.oauthConnected
    : server.item !== null;
}

/** How a connector stands in the list. Only an absent one is a tile. */
type ConnectorStanding =
  | "connected"
  /** Somebody's own server that is on and needs no sign-in. */
  | "plain"
  | "unfinished"
  /** The service ended the connection. */
  | "lost"
  /** It is connected, and the service sends the bots nothing. */
  | "stopped"
  /** It waits for the service's own admin. */
  | "approval"
  /** The service ended the access. Only a Reconnect lets anything change. */
  | "ended"
  | "signed-out"
  | "off"
  /** The two reads don't agree on it, or one of them failed. */
  | "unsure"
  /** A bot is on its way into Jira, and nothing else of it is connected. */
  | "bot-waits"
  | "absent";

/** Bots on their way into Jira that this person can go on with. */
export interface JiraWait {
  /** What they wait for. */
  readonly line: string;
  /** The one to go on with. Null where there are several. */
  readonly bot: JiraAppBot | null;
}

export interface ConnectorListing {
  /** Names the connector across its tile and its row. */
  readonly key: string;
  readonly name: string;
  /** The catalogue service whose mark it shows. */
  readonly catalogueId: string | null;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly server: ConfigurationConnectorServer | undefined;
  /** A sign-in left unfinished, which connecting the service takes up. */
  readonly folded: ConfigurationConnectorServer | undefined;
  readonly model: ListedConnectorModel | null;
  readonly standing: ConnectorStanding;
  /** What Linear waits for, which its row then says. */
  readonly need: LinearNeed | null;
  /** Set exactly while it stands as "bot-waits". */
  readonly jiraWait: JiraWait | null;
  /** It stands as the catalogue's service, not as a server somebody added. */
  readonly managed: boolean;
  /** Nothing can connect it as the two reads stand. */
  readonly blocked: boolean;
  /** What a search finds it by. */
  readonly words: readonly string[];
}

/** A connector that misses only teams is connected all the same. */
function needStanding(need: LinearNeed): ConnectorStanding {
  return need.kind === "teams" ? "connected" : "unfinished";
}

/** Whether today's sign-in would bring the tools. */
export function canConnectTools({
  service,
  blocked,
}: ConnectorListing): boolean {
  return (
    service !== undefined &&
    !blocked &&
    unifiedConnectStep(service).kind === "tools"
  );
}

/**
 * Bots in Jira connect Atlassian by themselves, whatever its sign-in lacks.
 * A shared connection that lost its own still has to be mended.
 */
function standingWithBots(
  standing: ConnectorStanding,
  service: EnvironmentConnectorSummary | undefined,
): ConnectorStanding {
  if (service === undefined || jiraBotsOf(service) === undefined)
    return standing;
  if (sharedJiraNeedsSignIn(service))
    return standing === "absent" ? "unfinished" : standing;
  if (!hasBotsInJira(service)) return standing;
  switch (standing) {
    case "absent":
    case "unfinished":
    case "signed-out":
      return "connected";
    default:
      return standing;
  }
}

/** Whether a bot on its way into Jira would make this tile a row. */
export function takesJiraWait({
  standing,
  service,
}: ConnectorListing): boolean {
  return standing === "absent" && jiraBotsOf(service) !== undefined;
}

/** `listing` with bots in Jira that a newer read than the services' has found. */
export function withBotsInJira(
  listing: ConnectorListing,
  siteUrls: readonly string[],
): ConnectorListing {
  const { service } = listing;
  if (service === undefined || !takesJiraWait(listing)) return listing;
  const sites = [...new Set(siteUrls)];
  return {
    ...listing,
    service: {
      ...service,
      jiraBots: { count: siteUrls.length, siteUrls: sites },
    },
    standing: "connected",
    words: [...listing.words, ...sites.map(jiraSiteName)],
  };
}

/** `listing` while `wait` holds: Atlassian stands as a row that goes on with it. */
export function withJiraWait(
  listing: ConnectorListing,
  wait: JiraWait,
): ConnectorListing {
  return takesJiraWait(listing)
    ? { ...listing, standing: "bot-waits", jiraWait: wait }
    : listing;
}

function serverStanding(
  server: ConfigurationConnectorServer,
  model: ListedConnectorModel,
  managed: boolean,
  need: LinearNeed | null,
): ConnectorStanding {
  if (model.uncertain) return "unsure";
  const interrupted = interruptedStanding(model.service);
  if (interrupted !== null) return interrupted;
  if (connectorAccessEnded(model.owned)) return "ended";
  if (connectorSwitchedOff(server)) return "off";
  if (need !== null) return needStanding(need);
  if (model.owned !== undefined && (model.connected || model.partly))
    return model.connected ? "connected" : "unfinished";
  if (managed || server.oauthConnected) return "connected";
  return connectorSignedIn(server) ? "plain" : "signed-out";
}

/** A connection somebody has to act on before it works, whatever its tools have. */
function interruptedStanding(
  service: EnvironmentConnectorSummary | undefined,
): "lost" | "stopped" | "approval" | null {
  if (connectorApprovalWait(service) !== null) return "approval";
  if (connectorWebhookStopped(service) !== null) return "stopped";
  return connectorLost(service) ? "lost" : null;
}

/** Stands in for the item a Turn on is still writing. */
const PENDING_SERVER_ITEM: NonNullable<ConfigurationConnectorServer["item"]> = {
  key: "",
  revision: 0,
  toolToggles: {},
  offFor: [],
};

/** `server` as it reads once it is switched to `enabled`. */
export function serverWithEnabled(
  server: ConfigurationConnectorServer,
  enabled: boolean,
): ConfigurationConnectorServer {
  if ((server.item !== null) === enabled) return server;
  return { ...server, item: enabled ? PENDING_SERVER_ITEM : null };
}

/** `listing` as it stands with `server` in the state `serverWithEnabled` gave it. */
export function listingWithEnabled(
  listing: ConnectorListing,
  server: ConfigurationConnectorServer,
): ConnectorListing {
  if (listing.model === null || listing.server === server) return listing;
  const { owned } = listing.model;
  const model: ListedConnectorModel = {
    ...listing.model,
    partly: owned !== undefined && partlyConnected(owned, server),
  };
  return {
    ...listing,
    model,
    standing: serverStanding(server, model, listing.managed, listing.need),
  };
}

function serviceStanding(
  service: EnvironmentConnectorSummary | undefined,
  need: LinearNeed | null,
): ConnectorStanding {
  if (service === undefined) return "absent";
  const interrupted = interruptedStanding(service);
  if (interrupted !== null) return interrupted;
  if (need !== null) return needStanding(need);
  const connection = connectorServiceConnection(service);
  // Its connection is a server's, and that server isn't in the list yet.
  if (ownedCatalogueId(service.catalogueId) === null)
    return connection === "not_connected" ? "absent" : "unsure";
  if (connectorAccessEnded(service)) return "ended";
  switch (connection) {
    case "connected":
      return "connected";
    case "partly_connected":
      return "unfinished";
    case "not_connected":
      return "absent";
  }
}

function serverWords(
  server: ConfigurationConnectorServer | undefined,
): readonly string[] {
  return server === undefined ? [] : [server.name, connectorAddress(server)];
}

/** The key of a listing that has no service to name it. */
export function serverListingKey(serverId: string): string {
  return `server:${serverId}`;
}

/**
 * A listed server without the sign-in that the combined read, being the newer
 * one, shows ended. After a Disconnect the list can be the last to answer.
 */
function withoutEndedSignIn(
  server: ConfigurationConnectorServer,
  rows: readonly EnvironmentConnectorSummary[],
): ConfigurationConnectorServer {
  const service = rows.find(
    ({ actionSnapshot }) => actionSnapshot.tools?.serverId === server.serverId,
  );
  const stamp = service?.actionSnapshot.tools?.updatedAt;
  return service !== undefined &&
    stamp !== undefined &&
    server.oauthConnected &&
    server.updatedAt !== undefined &&
    Date.parse(stamp) > server.updatedAt &&
    connectorServiceConnection(service) === "not_connected"
    ? { ...server, oauthConnected: false }
    : server;
}

const LISTED_SERVICE_IDS: ReadonlySet<string> = new Set(
  CONNECTOR_LIST_SERVICES.map(({ id }) => id),
);

/** Every connector but GitHub, each once: the services in the list's order, then the rest. */
export function connectorListings(input: {
  readonly servers: readonly ConfigurationConnectorServer[];
  readonly saved: readonly ConfigurationConnectorServer[];
  /** `servers` and GitHub's own. */
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly rows: readonly EnvironmentConnectorSummary[];
  /** When `rows` was read. */
  readonly readAt: number;
  readonly environmentId: string | null;
  readonly combinedUnavailable: boolean;
}): readonly ConnectorListing[] {
  const { listed, rows, environmentId, combinedUnavailable } = input;
  const ended = new Set(rows.map(endedToolsServerId));
  const servers = input.servers.flatMap((server) =>
    ended.has(server.serverId) &&
    server.authType === "OAUTH" &&
    !server.ownCredential
      ? []
      : [withoutEndedSignIn(server, rows)],
  );
  const folded = new Map<string, ConfigurationConnectorServer>();
  const own: ConnectorListing[] = [];
  const named = new Map<string, ConnectorListing>();
  for (const server of servers) {
    const entry = foldedConnectorEntry(
      server,
      input.saved,
      rows,
      environmentId,
    );
    if (entry !== null) {
      folded.set(entry.id, server);
      continue;
    }
    const model = listedConnectorModel(
      server,
      rows,
      combinedUnavailable,
      listed,
    );
    const { service } = model;
    const managed = catalogueConnection(server, model) !== null;
    const catalogueId =
      service?.catalogueId ?? catalogueEntry(server.url)?.id ?? null;
    const name = connectorDisplayName(server);
    const need = linearNeed(service, input.readAt);
    const standing = standingWithBots(
      serverStanding(server, model, managed, need),
      service,
    );
    const listing: ConnectorListing = {
      key: service?.catalogueId ?? serverListingKey(server.serverId),
      name,
      catalogueId,
      service,
      server,
      folded: undefined,
      model,
      standing,
      need,
      jiraWait: null,
      managed,
      blocked: serviceActionUnavailable(service, server),
      words: [
        name,
        catalogueCategory(catalogueId),
        ...accountWords(standing, service, need),
        ...serverWords(server),
      ],
    };
    if (service === undefined) own.push(listing);
    else named.set(service.catalogueId, listing);
  }
  const services = CONNECTOR_LIST_SERVICES.flatMap(
    ({ id, name, category }): readonly ConnectorListing[] => {
      if (id === "github") return [];
      const listing = named.get(id);
      if (listing !== undefined) return [listing];
      const service = rows.find((row) => row.catalogueId === id);
      const entry = CONNECTOR_CATALOGUE.find((item) => item.id === id);
      const offered =
        environmentId === null
          ? entry !== undefined &&
            !own.some(({ server }) => isEntryUrl(server?.url ?? null, entry))
          : service !== undefined &&
            (entry !== undefined || service.events !== null);
      if (!offered) return [];
      const unfinished = folded.get(id);
      const need = linearNeed(service, input.readAt);
      const standing = standingWithBots(
        serviceStanding(service, need),
        service,
      );
      if (standing === "absent" && !connectorOffered(id)) return [];
      return [
        {
          key: id,
          name,
          catalogueId: id,
          service,
          server: undefined,
          folded: unfinished,
          model: null,
          standing,
          need,
          jiraWait: null,
          managed: true,
          blocked:
            serviceActionUnavailable(service, unfinished) ||
            listed.some(
              ({ url }) =>
                catalogueEntry(url)?.id === id &&
                toolsReadsDisagree({ url, combined: rows, listed }),
            ),
          words: [
            name,
            connectorFullName(id) ?? "",
            category ?? "",
            ...accountWords(standing, service, need),
            ...serverWords(unfinished),
          ],
        },
      ];
    },
  );
  // The server can name a service that this app is too old to know.
  const unlisted = [...named].flatMap(([id, listing]) =>
    LISTED_SERVICE_IDS.has(id) ? [] : [listing],
  );
  return [...services, ...unlisted, ...own];
}

export interface ConnectorEnds {
  readonly catalogueId: string | null;
  readonly serverId: string | null;
}

/** Whether the row that holds a service or its tools server can't be confirmed. */
export function rowUnsure(
  listings: readonly ConnectorListing[],
  { catalogueId, serverId }: ConnectorEnds,
): boolean {
  return listings.some(
    ({ key, server, standing }) =>
      standing === "unsure" &&
      (key === catalogueId ||
        (server !== undefined && server.serverId === serverId)),
  );
}

function accountShown(
  standing: ConnectorStanding,
  service: EnvironmentConnectorSummary | undefined,
): string | null {
  if (standing === "approval")
    return connectorApprovalWait(service)?.place ?? null;
  return standing === "connected" || standing === "ended"
    ? connectorShownAccount(service)
    : null;
}

/** An account is found by its name only while the row shows it. */
function accountWords(
  standing: ConnectorStanding,
  service: EnvironmentConnectorSummary | undefined,
  need: LinearNeed | null,
): readonly string[] {
  if (standing === "connected" && hasBotsInJira(service))
    return (jiraBotsOf(service)?.siteUrls ?? []).map(jiraSiteName);
  const account =
    standing === "unfinished"
      ? (need?.workspace ?? null)
      : accountShown(standing, service);
  return account === null ? [] : [account];
}

export interface SlackStanding {
  /** What to send the workspace's admins, who have yet to approve. */
  readonly request: string | null;
  /** The person who connected it has left: somebody else connects it. */
  readonly connectAgain: boolean;
  /** Bots that were removed here and that Slack has kept. */
  readonly leftBehind: readonly string[];
}

/** What Slack's own row says beyond the connectors list. */
export function slackStanding(
  { catalogueId, standing }: ConnectorListing,
  read: SlackServiceResponse | null,
): SlackStanding {
  const slack = catalogueId === "slack" ? read : null;
  const connected = standing === "connected";
  return {
    request: connected ? null : (slack?.waiting?.requestText ?? null),
    connectAgain: connected && slack?.connectAgain === true,
    leftBehind: slack?.stillInSlack ?? [],
  };
}

/**
 * The accounts' tools that have a line of their own. They come from another read
 * than the accounts, and either can be older, so only the accounts have lines.
 * While those can't be read, the tools stay reachable by themselves.
 */
export function githubToolsAlone(
  { row }: Pick<GithubConnection, "row">,
  managed: readonly ConfigurationConnectorServer[],
): readonly ConfigurationConnectorServer[] {
  return row === undefined ? managed : [];
}

/** The services that stand as tiles whose press connects them. */
export function offeredServices(
  listings: readonly ConnectorListing[],
  github: Pick<GithubConnection, "row">,
  handAdded: number,
): readonly string[] {
  const accounts = github.row?.github.accounts.length;
  return [
    ...listings.flatMap(({ key, service, standing, blocked }) =>
      service !== undefined && standing === "absent" && !blocked ? [key] : [],
    ),
    ...(accounts === 0 && handAdded === 0 ? ["github"] : []),
  ];
}

function catalogueCategory(catalogueId: string | null): string {
  return (
    CONNECTOR_LIST_SERVICES.find((item) => item.id === catalogueId)?.category ??
    ""
  );
}

/** Whether a search finds something by any of its words. */
export function matchesSearch(
  search: string,
  words: readonly string[],
): boolean {
  const needle = search.trim().toLowerCase();
  return words.some((word) => word.toLowerCase().includes(needle));
}

/** Whether a listed server has a sign-in, or a bots' connection, to start or end. */
export function serverActionOffered(listing: ConnectorListing): boolean {
  const { server, service } = listing;
  return (
    server !== undefined &&
    !isGithubMcpUrl(server.url) &&
    (server.authType === "OAUTH" || (service?.events ?? null) !== null)
  );
}

/** How a failed attempt reads in this list, and what its row offers. */
export function attemptFailure(
  { failure }: Pick<ReturnView, "failure">,
  connector: Parameters<typeof connectorFailureLine>[1],
): ConnectorFailureLine {
  return connectorFailureLine(
    failure ?? { code: "unknown", reason: null, approvalUrl: null },
    connector,
  );
}

/**
 * Whether an attempt that ran out installed Traycer all the same: the account
 * then says so on a line of its own.
 */
export function attemptInstalledAccount(
  { failure }: Pick<ReturnView, "failure">,
  accounts: readonly Pick<GithubConnectorAccount, "reason">[],
): boolean {
  return (
    failure?.code === "connector_state_expired" &&
    accounts.some(({ reason }) => reason === "installed_not_connected")
  );
}

/** `more`: they follow bots that are named. */
export function botCount(count: number, more: boolean): string {
  return `${count} ${more ? "more " : ""}${count === 1 ? "bot" : "bots"}`;
}

/** What the usage read says of a connected service. */
export interface ConnectorUse {
  readonly configuredOnly?: boolean;
  readonly environmentId: string;
  /** The connected account shown on the service row, when known. */
  readonly place?: string | null;
  /** Null for several GitHub accounts, which are an install each. */
  readonly installKey: string | null;
  /** The account ID of who connected it, where that is known. */
  readonly connectedBy: string | null;
  /** Whether it is connected now. A paused trigger can't go on before. */
  readonly connected: boolean;
  readonly bots: readonly ConnectorUsageBot[];
  /** Those set up on Channels whatever the service, by `usageBotKey`. */
  readonly inChannels?: ReadonlySet<string>;
  /** Those on their way into Jira that this person can go on with. */
  readonly onTheirWay?: readonly JiraAppBot[];
  /** Bots that `bots` doesn't name. They are counted, and can't be opened. */
  readonly more: number;
}

/** "unread" when the bots couldn't be read. Null where there is none to say. */
export type ConnectorBots = ConnectorUse | "unread" | null;

/** A service's own rows in a usage answer: one, or one for a GitHub account. */
function usageInstalls(
  service: EnvironmentConnectorSummary,
  usage: ConnectorUsageResponse,
) {
  const provider = connectorCatalogueProvider(service.catalogueId);
  const installKey = service.events?.installs[0]?.id;
  return usage.installs.filter(
    (row) =>
      row.provider === provider &&
      (provider === "github" || row.installKey === installKey),
  );
}

/** Whether a bot can be given it: not while its connection needs a repair. */
export function takesBots(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  return (
    service?.events?.status === "connected" &&
    !connectorApprovalEnded(service) &&
    connectorWebhookStopped(service) === null
  );
}

/**
 * What a row that is drawn anew may say of its bots. While they are read again
 * that is the `last` answer, unless the connection is newer than it.
 */
export function usageForRow(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
  last: ConnectorUsageRead,
): ConnectorUsageRead {
  return usage === "loading" &&
    last !== "loading" &&
    last !== undefined &&
    service !== undefined &&
    usageInstalls(service, last).length > 0
    ? last
    : usage;
}

/** Whether a connected service's bots have yet to be read. */
export function awaitsBots(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
): boolean {
  return usage === "loading" && service?.events?.status === "connected";
}

export function connectorBots(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
): ConnectorBots {
  if (service === undefined || usage === "loading") return null;
  const connected = service.events?.status === "connected";
  if (!connected && interruptedStanding(service) === null) return null;
  const bots = connectorUsageBots(service, usage);
  if (usage === undefined || bots === null) return connected ? "unread" : null;
  return connectorUse(service, usage, bots);
}

function connectorUse(
  service: EnvironmentConnectorSummary,
  usage: ConnectorUsageResponse,
  bots: readonly ConnectorUsageBot[],
): ConnectorUse | null {
  const installs = usageInstalls(service, usage);
  // "None" offers the connector to a bot. Bots this person may not see can use
  // it too, and then "none" would be wrong.
  if (
    bots.length === 0 &&
    (!takesBots(service) || installs.some(({ moreBots }) => moreBots))
  )
    return null;
  const only = installs.length === 1 ? installs[0] : undefined;
  return {
    environmentId: usage.environmentId,
    place: connectorShownAccount(service),
    installKey: only?.installKey ?? null,
    ...(installs.some(
      (row) => row.complete && row.githubNamedBots === null,
    ) && { configuredOnly: true }),
    connectedBy: only?.connectedBy ?? null,
    connected: service.events?.status === "connected",
    bots,
    more: connectorUnnamedBots(service, usage),
  };
}

/**
 * A row's bots together with those in Jira under their own names, each once.
 * `shared` is what the shared connection's read says, null where it says none.
 */
export function withJiraBots(
  shared: ConnectorUse | null,
  environmentId: string,
  apps: readonly JiraAppBot[],
): ConnectorUse | null {
  const bots = new Map(shared?.bots.map((bot) => [usageBotKey(bot), bot]));
  const inChannels = new Set<string>();
  for (const { jiraApp, ...bot } of apps) {
    const key = usageBotKey(bot);
    if (jiraApp.state !== "connected" || bots.has(key)) continue;
    bots.set(key, bot);
    inChannels.add(key);
  }
  if (inChannels.size === 0) return shared;
  return {
    environmentId,
    place: shared?.place ?? null,
    installKey: shared?.installKey ?? null,
    connectedBy: shared?.connectedBy ?? null,
    connected: shared?.connected ?? false,
    bots: [...bots.values()],
    inChannels,
    more: shared?.more ?? 0,
  };
}

/** The bots to list under a row. */
export function listedBots(usedBy: ConnectorBots): ConnectorUse | null {
  return usedBy === "unread" ? null : usedBy;
}

const ADD_TO_BOT_TITLES: ReadonlyMap<string | null, string> = new Map([
  ["github", "Add GitHub to a bot"],
  ["sentry", "Add Sentry to a bot"],
  ["pagerduty", "Add PagerDuty to a bot"],
]);

/** What the picker is called for a connector that its row adds to a bot. */
export function addToBotTitle(catalogueId: string | null): string | null {
  return ADD_TO_BOT_TITLES.get(catalogueId) ?? null;
}

/** Every bot that stops with a service. Null where the read can't tell. */
export function botsStopping(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
): readonly ConnectorUsageBot[] | null {
  if (service === undefined || usage === "loading" || usage === undefined)
    return null;
  return usageInstalls(service, usage).some(({ moreBots }) => moreBots)
    ? null
    : connectorUsageBots(service, usage);
}

/** The bots a row keeps while its connection is being repaired. */
export function repairedBots(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
): ConnectorBots {
  return interruptedStanding(service) !== null ||
    connectorApprovalEnded(service)
    ? connectorBots(service, usage)
    : null;
}

/** Whether the bots were read, and none uses it. */
function hasNoBots(
  service: EnvironmentConnectorSummary | undefined,
  usage: ConnectorUsageRead,
): boolean {
  const usedBy = connectorBots(service, usage);
  return usedBy !== null && usedBy !== "unread" && usedBy.bots.length === 0;
}

/**
 * Whether the row offers to stop waiting for a Linear admin. A Personal's
 * agents work by then, so there it waits only once a link was copied.
 */
export function endsAdminWait(
  need: LinearNeed | null,
  personal: boolean,
): boolean {
  return need?.kind === "admin" && (need.asked !== null || !personal);
}

/** What Linear waits for, as its row and its card in a chat say it. */
export function linearStandingLine(
  need: LinearNeed,
  personal: boolean,
): { readonly tone: ConnectorTone; readonly line: string } {
  const asked = need.kind === "admin" && need.asked !== null;
  return {
    tone: asked ? "busy" : "waiting",
    line: linearNeedLine(need, personal),
  };
}

/** Whether the connection's status should say it has no bots yet. */
export function showsNoBots(
  { service, standing, need }: ConnectorListing,
  usage: ConnectorUsageRead,
): boolean {
  return (
    (service?.catalogueId === "linear" || service?.catalogueId === "slack") &&
    standing === "connected" &&
    need === null &&
    hasNoBots(service, usage)
  );
}

/** Whether a GitHub account's tools can be listed and switched. */
export function hasGithubTools(server: ConfigurationConnectorServer): boolean {
  const { item, managedGithub } = server;
  return (
    item !== null &&
    managedGithub !== undefined &&
    item.key === managedGithub.nativeKey
  );
}
