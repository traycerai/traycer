import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorServiceConnection,
  sharedJiraNeedsSignIn,
  type ConnectorServiceActionSnapshot,
  type EnvironmentConnectorSummary,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
  type GithubConnectTrip,
} from "@traycer/protocol/environment/connector-installs";
import { githubHeadView } from "@traycer/protocol/environment/github-account-view";
import {
  canContinueToEvents,
  type ConnectorReturnResult,
  type ConnectorReturnSelection,
} from "@traycer/protocol/environment/connector-returns";
import {
  isDirectStartProvider,
  listConfigurationConnectors,
  type DirectStartProvider,
  type DirectDisconnectCatalogue,
} from "@traycer-clients/shared/environment/configuration-connectors";
import {
  createConfigurationOAuthMcpServer,
  listConfigurationMcpServers,
} from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  GithubAccountToConnect,
  GithubDirectConnect,
} from "@/stores/settings/github-accounts-store";
import {
  connectorApprovalEnded,
  needsSentryFileApproval,
  connectorApprovalWait,
} from "./connector-approval";

type DirectProvider = DirectStartProvider | "sentry";

type UnifiedConnectStep =
  | { readonly kind: "done" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "start"; readonly provider: DirectProvider }
  | { readonly kind: "tools" };

export function ownedCatalogueId(
  catalogueId: string,
): Exclude<DirectDisconnectCatalogue, "github"> | null {
  if (
    catalogueId === "slack" ||
    catalogueId === "sentry" ||
    catalogueId === "linear" ||
    catalogueId === "gitlab" ||
    catalogueId === "atlassian" ||
    catalogueId === "pagerduty" ||
    catalogueId === "discord" ||
    catalogueId === "teams"
  ) {
    return catalogueId;
  }
  return null;
}

/**
 * The workspace name a service's row shows: its connected bot's. A search
 * finds the row by this name and by no other the service once had.
 */
export function connectorShownAccount(
  service: EnvironmentConnectorSummary | undefined,
): string | null {
  if (service?.events?.status !== "connected") return null;
  return (
    service.events.installs.find(
      (install) =>
        install.id === service.actionSnapshot.install?.installKey &&
        install.status === "connected",
    )?.vendorAccountLabel ?? null
  );
}

/**
 * The service ended the connection's sign-in. What is set up works on, and
 * only a Reconnect lets anything change.
 */
export function connectorAccessEnded(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  return service?.events?.installs[0]?.access === "ended";
}

export function isManagedElsewhere(
  events: EnvironmentConnectorSummary["events"],
): boolean {
  if (events === null) return false;
  const kind = "kind" in events ? events.kind : undefined;
  return kind === "managed_elsewhere";
}

/** The bots in Jira under their own names; undefined where none can be. */
export function jiraBotsOf(service: EnvironmentConnectorSummary | undefined) {
  return service !== undefined && "jiraBots" in service
    ? service.jiraBots
    : undefined;
}

export function hasBotsInJira(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  return (jiraBotsOf(service)?.count ?? 0) > 0;
}

/** Bots in Jira under their own names need no shared connection, only one that is there mended. */
export function wantsSharedConnection(
  service: EnvironmentConnectorSummary,
): boolean {
  return !hasBotsInJira(service) || sharedJiraNeedsSignIn(service);
}

/** Bots are in Jira by themselves, and Connect asks for its tools and nothing else. */
export function connectsJiraTools(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  return (
    service !== undefined &&
    service.tools !== null &&
    !wantsSharedConnection(service)
  );
}

function hasDirectEvents(service: EnvironmentConnectorSummary): boolean {
  return service.events !== null && !isManagedElsewhere(service.events);
}

function directProvider(
  service: EnvironmentConnectorSummary,
): DirectProvider | null {
  if (
    !hasDirectEvents(service) ||
    (service.events?.status === "connected" && !connectorAccessEnded(service))
  )
    return null;
  const provider = connectorCatalogueProvider(service.catalogueId);
  return provider !== null &&
    (provider === "sentry" || isDirectStartProvider(provider))
    ? provider
    : null;
}

/**
 * Whether the service's own sign-in comes before its tools': an admin's approval
 * waits to be taken up, or the bots wait for a new sign-in.
 */
function asksServiceFirst(service: EnvironmentConnectorSummary): boolean {
  return (
    connectorApprovalWait(service)?.phase === "approved" ||
    connectorAccessEnded(service)
  );
}

export function unifiedConnectStep(
  service: EnvironmentConnectorSummary,
): UnifiedConnectStep {
  if (service.catalogueId === "github") return { kind: "unavailable" };
  if (
    CONNECTOR_SERVICE_ONLY_CATALOGUE.some(
      (entry) =>
        entry.id === service.catalogueId && entry.connectScope === "bot",
    )
  ) {
    return { kind: "unavailable" };
  }
  if (
    connectorServiceConnection(service) === "connected" &&
    !connectorAccessEnded(service) &&
    (ownedCatalogueId(service.catalogueId) !== null || service.tools !== null)
  ) {
    return { kind: "done" };
  }
  if (service.catalogueId === "slack" && hasDirectEvents(service)) {
    return { kind: "start", provider: "slack" };
  }
  const provider = directProvider(service);
  if (provider !== null && asksServiceFirst(service))
    return { kind: "start", provider };
  if (service.tools !== null && service.tools.status === "disconnected") {
    return { kind: "tools" };
  }
  if (provider !== null) return { kind: "start", provider };
  return { kind: "unavailable" };
}

function reconnectConnectStep(
  service: EnvironmentConnectorSummary,
): UnifiedConnectStep {
  const { catalogueId } = service;
  // PagerDuty connected for reading is connected again for notes.
  if (
    (catalogueId === "slack" ||
      catalogueId === "pagerduty" ||
      catalogueId === "discord") &&
    hasDirectEvents(service)
  ) {
    return { kind: "start", provider: catalogueId };
  }
  if (connectorApprovalEnded(service) || needsSentryFileApproval(service)) {
    return { kind: "start", provider: "sentry" };
  }
  return unifiedConnectStep(service);
}

export function targetConnectStep(
  row: EnvironmentConnectorSummary | null,
  reconnect: boolean,
): UnifiedConnectStep | null {
  if (row === null) return null;
  return reconnect ? reconnectConnectStep(row) : unifiedConnectStep(row);
}

function catalogueServerName(id: string, names: readonly string[]): string {
  const used = new Set(names.map((name) => name.toLowerCase()));
  if (!used.has(id)) return id;
  for (let number = 2; ; number += 1) {
    const suffix = `-${number}`;
    const candidate = `${id.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

function sameInstallSnapshot(
  left: ConnectorServiceActionSnapshot["install"] | undefined,
  right: ConnectorServiceActionSnapshot["install"] | undefined,
): boolean {
  return (
    left?.installKey === right?.installKey &&
    left?.ownershipGeneration === right?.ownershipGeneration &&
    left?.credentialRevision === right?.credentialRevision
  );
}

/** Both stamps compared field by field: the action re-read may only confirm the rendered row. */
export function sameActionSnapshot(
  left: ConnectorServiceActionSnapshot,
  right: ConnectorServiceActionSnapshot,
): boolean {
  return (
    left.tools?.serverId === right.tools?.serverId &&
    left.tools?.updatedAt === right.tools?.updatedAt &&
    sameInstallSnapshot(left.install, right.install)
  );
}

export function sameOffer(
  a: EnvironmentConnectorSummary,
  b: EnvironmentConnectorSummary,
): boolean {
  return (
    a.catalogueId === b.catalogueId &&
    a.events?.status === b.events?.status &&
    isManagedElsewhere(a.events) === isManagedElsewhere(b.events) &&
    a.tools?.status === b.tools?.status &&
    sameActionSnapshot(a.actionSnapshot, b.actionSnapshot)
  );
}

export function selectedPart(
  row: EnvironmentConnectorSummary,
  tools: boolean,
): ConnectorReturnSelection {
  let part: ConnectorReturnSelection["part"] = "events";
  if (tools) part = "tools";
  else if (row.catalogueId === "slack" && row.tools !== null) part = "combined";
  return {
    catalogueId: row.catalogueId,
    part,
    serverId: tools ? (row.tools?.serverId ?? null) : null,
    offer: {
      tools: row.tools?.status ?? null,
      events: row.events?.status ?? null,
    },
    actionSnapshot: row.actionSnapshot,
  };
}

/** Asks for the events approval in the same trip, when this row still needs it. */
export function continuingToEvents(
  row: EnvironmentConnectorSummary,
  selection: ConnectorReturnSelection,
): ConnectorReturnSelection {
  return canContinueToEvents(selection) &&
    directProvider(row) !== null &&
    wantsSharedConnection(row)
    ? { ...selection, continueTo: "events" }
    : selection;
}

export class SetupRefusal extends Error {
  constructor(
    readonly code: string,
    readonly serverId: string | null,
  ) {
    super("Could not connect.");
  }
}

export async function readService(
  cloud: EnvironmentCloud,
  environmentId: string,
  catalogueId: string,
): Promise<EnvironmentConnectorSummary | undefined> {
  const listed = await listConfigurationConnectors(cloud, environmentId);
  return listed.connectors.find((row) => row.catalogueId === catalogueId);
}

/** An absence fence is spent only on create. The next write must use its own server's fresh revision. */
export async function createToolsRow(input: {
  cloud: EnvironmentCloud;
  environmentId: string;
  row: EnvironmentConnectorSummary;
  current: () => boolean;
}): Promise<EnvironmentConnectorSummary> {
  const { cloud, environmentId, row, current } = input;
  const entry = CONNECTOR_CATALOGUE.find((item) => item.id === row.catalogueId);
  if (
    !entry ||
    entry.id === "github" ||
    entry.signIn === "none" ||
    entry.id === "square"
  )
    throw new SetupRefusal("oauth_not_enabled", null);
  const { servers } = await listConfigurationMcpServers(cloud, environmentId);
  if (!current()) throw new SetupRefusal("revision_conflict", null);
  const created = await createConfigurationOAuthMcpServer(
    cloud,
    environmentId,
    catalogueServerName(
      entry.id,
      servers.map((item) => item.name),
    ),
    entry.url,
    entry.id,
    { catalogueId: entry.id, actionSnapshot: row.actionSnapshot },
  );
  if (created.outcome !== "saved" || created.serverId === null)
    throw new SetupRefusal(created.reason ?? created.outcome, null);
  if (!current()) throw new SetupRefusal("revision_conflict", created.serverId);
  const fresh = await readService(cloud, environmentId, entry.id);
  if (
    !fresh ||
    fresh.tools?.serverId !== created.serverId ||
    !sameOffer(row, {
      ...fresh,
      actionSnapshot: { ...fresh.actionSnapshot, tools: null },
    })
  )
    throw new SetupRefusal("revision_conflict", created.serverId);
  return fresh;
}

/** The account in the row that a connection made without a browser is for. */
function githubAccountFor(
  accounts: readonly GithubConnectorAccount[],
  { installationId, accountLogin }: GithubAccountToConnect,
): GithubConnectorAccount | undefined {
  return accounts.find(
    (account) =>
      account.installationId === installationId ||
      (accountLogin !== null && account.accountLogin === accountLogin),
  );
}

/** The same account once the row shows it connected. */
export function githubConnectedFor(
  accounts: readonly GithubConnectorAccount[],
  connect: GithubAccountToConnect,
): GithubConnectorAccount | null {
  const account = githubAccountFor(accounts, connect);
  return account?.status === "connected" ? account : null;
}

/** Which connections without a browser are for a listed account, and the rest. */
export function githubConnectLines(
  accounts: readonly GithubConnectorAccount[],
  connects: readonly GithubDirectConnect[],
): {
  readonly listed: ReadonlyMap<string, GithubDirectConnect>;
  readonly added: readonly GithubDirectConnect[];
} {
  const listed = new Map<string, GithubDirectConnect>();
  const added: GithubDirectConnect[] = [];
  for (const connect of connects) {
    const account = githubAccountFor(accounts, connect);
    if (account === undefined) added.push(connect);
    else listed.set(account.linkId, connect);
  }
  return { listed, added };
}

/** GitHub's install page, for an account it names if there is one. */
export function githubInstallTrip(
  accountLogin: string | null,
  linkId: string | null,
): GithubConnectTrip {
  return {
    trip: "install",
    ...(accountLogin !== null && { accountLogin }),
    ...(linkId !== null && { linkId }),
  };
}

export type GithubChoice = { kind: "connected" } & NonNullable<
  Extract<ConnectorReturnResult, { kind: "connected" }>["githubLink"]
>;

export function githubChoiceMatches(
  row: GithubConnectorSummary,
  choice: GithubChoice,
): boolean {
  return row.github.accounts.some(
    (account) =>
      account.status === "connected" &&
      account.linkId === choice.linkId &&
      account.ownershipGeneration === choice.ownershipGeneration &&
      account.revision >= choice.revision &&
      account.installKey === choice.installKey,
  );
}

/**
 * What Connect starts for GitHub: a trip to the browser, or null when the
 * person's GitHub user is known and the account list can open right away.
 */
export function githubConnectTrip({
  github,
}: GithubConnectorSummary): GithubConnectTrip | null {
  const status = github.signIn?.status;
  if (status === "linked" || status === "known") return null;
  const linkId = githubHeadView(github).signsInFor;
  return linkId === null ? { trip: "connect" } : { trip: "connect", linkId };
}

export function githubSelection(
  row: GithubConnectorSummary,
  fresh: EnvironmentConnectorSummary | undefined,
  trip: GithubConnectTrip,
): ConnectorReturnSelection {
  if (!fresh || !("github" in fresh))
    throw new SetupRefusal("connector_return_unavailable", null);
  if (
    !sameOffer(row, fresh) ||
    fresh.github.selectionVersion !== row.github.selectionVersion
  )
    throw new SetupRefusal("revision_conflict", null);
  return {
    catalogueId: "github",
    part: "events",
    selectionVersion: fresh.github.selectionVersion,
    serverId: null,
    offer: { tools: null, events: fresh.events.status },
    actionSnapshot: fresh.actionSnapshot,
    github: trip,
  };
}
