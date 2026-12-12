import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorSummary,
  EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  listConfigurationConnectors,
  startConfigurationConnectorInstall,
  startSentryConnectorInstall,
} from "@traycer-clients/shared/environment/configuration-connectors";
import {
  connectConfigurationMcpServer,
  createConfigurationOAuthMcpServer,
  listConfigurationMcpServers,
  type RenderedMcpServerFence,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  UnifiedConnectorConnectCapture,
  UnifiedConnectorConnectInput,
} from "@/components/chat/segments/connector-proposal-connect";
import {
  connectorServiceConnected,
  retireConnectorServicesRead,
} from "@/hooks/environment/use-connector-services";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";

const REFUSED = "Couldn't connect. Try again.";

export type OwnedCatalogueId = "slack" | "sentry" | "github";

export type UnifiedConnectStep =
  | { readonly kind: "done" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "start"; readonly provider: "slack" | "sentry" }
  | { readonly kind: "github-team" }
  | {
      readonly kind: "tools";
      readonly serverId: string | null;
      readonly next: "github" | null;
    };

/** What the signed-in app supplies. The card never passes these. */
export interface UnifiedConnectorConnectRuntime {
  readonly cloud: () => EnvironmentCloud | null;
  readonly openLink: (url: string, kind: "auth" | "account") => Promise<void>;
  readonly signInUrl: string | null;
  readonly teamHandle: (environmentId: string) => string | null;
  readonly stillCurrent: (cloud: EnvironmentCloud) => boolean;
  readonly invalidate: (environmentId: string) => void;
  readonly invalidateBotConnectorSettings: () => void;
  /** After a browser hand-off: refreshes bot reads only once the row reads connected. */
  readonly watchReturn: (
    environmentId: string,
    catalogueId: string,
    current: () => boolean,
  ) => void;
}

interface ConnectAttempt {
  readonly current: () => boolean;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly signInUrl: string | null;
  readonly teamHandle: string | null;
  readonly runtime: UnifiedConnectorConnectRuntime;
  readonly captured: UnifiedConnectorConnectCapture;
}

let readRuntime: (() => UnifiedConnectorConnectRuntime | null) | null = null;

/** Replaces the previous reader. The returned function clears only this reader. */
export function bindUnifiedConnectorConnectRuntime(
  read: () => UnifiedConnectorConnectRuntime | null,
): () => void {
  readRuntime = read;
  return () => {
    if (readRuntime === read) readRuntime = null;
  };
}

export function ownedCatalogueId(catalogueId: string): OwnedCatalogueId | null {
  if (
    catalogueId === "slack" ||
    catalogueId === "sentry" ||
    catalogueId === "github"
  ) {
    return catalogueId;
  }
  return null;
}

export function isManagedElsewhere(
  events: EnvironmentConnectorSummary["events"],
): boolean {
  if (events === null) return false;
  const kind = "kind" in events ? events.kind : undefined;
  return kind === "managed_elsewhere";
}

function hasDirectEvents(service: EnvironmentConnectorSummary): boolean {
  return service.events !== null && !isManagedElsewhere(service.events);
}

/** Only a navigation follows tools in the same press; a second write waits for a fresh render. */
function nextAfterTools(service: EnvironmentConnectorSummary): "github" | null {
  if (service.events === null || service.events.status === "connected") {
    return null;
  }
  return service.catalogueId === "github" && isManagedElsewhere(service.events)
    ? "github"
    : null;
}

/** One resumed part. Slack with its own events is a single start. */
export function unifiedConnectStep(
  service: EnvironmentConnectorSummary,
): UnifiedConnectStep {
  if (
    connectorServiceConnected(service) &&
    (ownedCatalogueId(service.catalogueId) !== null || service.tools !== null)
  ) {
    return { kind: "done" };
  }
  if (service.catalogueId === "slack" && hasDirectEvents(service)) {
    return { kind: "start", provider: "slack" };
  }
  const next = nextAfterTools(service);
  if (service.tools !== null && service.tools.status === "disconnected") {
    return { kind: "tools", serverId: service.tools.serverId, next };
  }
  if (ownedCatalogueId(service.catalogueId) === null) {
    return { kind: "unavailable" };
  }
  if (next === "github") return { kind: "github-team" };
  if (service.catalogueId === "sentry" && hasDirectEvents(service)) {
    return { kind: "start", provider: "sentry" };
  }
  return { kind: "unavailable" };
}

function refuse(): never {
  throw new EnvironmentCloudError("no_response", REFUSED);
}

function proceed(attempt: ConnectAttempt): void {
  if (!attempt.current()) refuse();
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

function definitiveReadRefusal(error: unknown): error is EnvironmentCloudError {
  return (
    error instanceof EnvironmentCloudError &&
    (error.kind === "not_readable" ||
      error.kind === "unauthorized" ||
      error.kind === "forbidden")
  );
}

async function retireMissingRead(attempt: ConnectAttempt): Promise<void> {
  const captured = attempt.captured;
  await retireConnectorServicesRead({
    client: captured.client,
    auth: captured.auth,
    cloud: attempt.cloud,
    answer: captured.answer,
    query: captured.query,
  });
}

async function reloadCapturedServices(attempt: ConnectAttempt): Promise<void> {
  await attempt.captured.client.invalidateQueries({
    queryKey: attempt.captured.query.queryKey,
  });
}

async function readConnectors(
  attempt: ConnectAttempt,
): Promise<EnvironmentConnectorsResponse> {
  proceed(attempt);
  try {
    return await listConfigurationConnectors(
      attempt.cloud,
      attempt.environmentId,
    );
  } catch (error) {
    if (definitiveReadRefusal(error)) await retireMissingRead(attempt);
    throw error;
  }
}

/** Both stamps compared field by field: the action re-read may only confirm the rendered row. */
function sameActionSnapshot(
  left: ConnectorServiceActionSnapshot,
  right: ConnectorServiceActionSnapshot,
): boolean {
  return (
    left.tools?.serverId === right.tools?.serverId &&
    left.tools?.updatedAt === right.tools?.updatedAt &&
    left.install?.installKey === right.install?.installKey &&
    left.install?.ownershipGeneration === right.install?.ownershipGeneration &&
    left.install?.credentialRevision === right.install?.credentialRevision
  );
}

async function openAuthorization(
  attempt: ConnectAttempt,
  catalogueId: string,
  url: string,
): Promise<void> {
  proceed(attempt);
  attempt.runtime.watchReturn(
    attempt.environmentId,
    catalogueId,
    attempt.current,
  );
  await attempt.runtime.openLink(url, "auth");
}

async function startedInstallUrl(
  attempt: ConnectAttempt,
  provider: "slack" | "sentry",
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<string | null> {
  if (provider === "slack") {
    const answer = await startConfigurationConnectorInstall(
      attempt.cloud,
      attempt.environmentId,
      provider,
      actionSnapshot,
    );
    return answer.url;
  }
  const answer = await startSentryConnectorInstall(
    attempt.cloud,
    attempt.environmentId,
    actionSnapshot,
  );
  return answer.kind === "authorization_required" ? answer.url : null;
}

/** A start answering connected has nothing to open: that is the confirmed change. */
async function openStartedInstall(
  attempt: ConnectAttempt,
  provider: "slack" | "sentry",
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<void> {
  proceed(attempt);
  const url = await startedInstallUrl(attempt, provider, actionSnapshot);
  proceed(attempt);
  attempt.runtime.invalidate(attempt.environmentId);
  if (url === null) {
    attempt.runtime.invalidateBotConnectorSettings();
    return;
  }
  await openAuthorization(attempt, provider, url);
}

async function openGithubTeam(attempt: ConnectAttempt): Promise<void> {
  if (attempt.teamHandle === null || attempt.signInUrl === null) refuse();
  proceed(attempt);
  await attempt.runtime.openLink(
    teamGithubDashboardUrl(attempt.signInUrl, attempt.teamHandle),
    "account",
  );
}

async function createAbsentServer(
  attempt: ConnectAttempt,
  catalogueId: string,
  rendered: ConnectorServiceActionSnapshot,
): Promise<string> {
  const entry = CONNECTOR_CATALOGUE.find((row) => row.id === catalogueId);
  if (entry === undefined || entry.signIn === "none") refuse();
  proceed(attempt);
  const listed = await listConfigurationMcpServers(
    attempt.cloud,
    attempt.environmentId,
  );
  proceed(attempt);
  const created = await createConfigurationOAuthMcpServer(
    attempt.cloud,
    attempt.environmentId,
    catalogueServerName(
      entry.id,
      listed.servers.map((server) => server.name),
    ),
    entry.url,
    entry.id,
    { catalogueId: entry.id, actionSnapshot: rendered },
  );
  if (created.reason === "revision_conflict") {
    await reloadCapturedServices(attempt);
    refuse();
  }
  if (created.outcome !== "saved" || created.serverId === null) refuse();
  return created.serverId;
}

/** The snapshot on the fresh row whose tools id is the server create just returned. */
async function freshToolsFence(
  attempt: ConnectAttempt,
  catalogueId: string,
  serverId: string,
): Promise<RenderedMcpServerFence | null> {
  if (!attempt.current()) return null;
  let listed: EnvironmentConnectorsResponse;
  try {
    listed = await listConfigurationConnectors(
      attempt.cloud,
      attempt.environmentId,
    );
  } catch (error) {
    if (definitiveReadRefusal(error)) await retireMissingRead(attempt);
    throw error;
  }
  if (!attempt.current()) return null;
  const row = listed.connectors.find(
    (item) =>
      item.catalogueId === catalogueId && item.tools?.serverId === serverId,
  );
  if (row === undefined) return null;
  return {
    catalogueId: row.catalogueId,
    actionSnapshot: row.actionSnapshot,
  };
}

async function connectTools(
  attempt: ConnectAttempt,
  catalogueId: string,
  serverId: string | null,
  rendered: ConnectorServiceActionSnapshot,
): Promise<"opened" | "ready"> {
  const createdId =
    serverId ?? (await createAbsentServer(attempt, catalogueId, rendered));
  const fence =
    serverId === null
      ? await freshToolsFence(attempt, catalogueId, createdId)
      : { catalogueId, actionSnapshot: rendered };
  if (fence === null) refuse();
  proceed(attempt);
  const connected = await connectConfigurationMcpServer(
    attempt.cloud,
    attempt.environmentId,
    createdId,
    fence,
  );
  if (connected.reason === "revision_conflict") {
    await reloadCapturedServices(attempt);
    refuse();
  }
  proceed(attempt);
  if (connected.reason !== null) refuse();
  attempt.runtime.invalidate(attempt.environmentId);
  if (connected.authorizationUrl === null) {
    attempt.runtime.invalidateBotConnectorSettings();
    return "ready";
  }
  await openAuthorization(attempt, catalogueId, connected.authorizationUrl);
  return "opened";
}

async function performUnifiedConnect(
  service: EnvironmentConnectorSummary,
  attempt: ConnectAttempt,
  rendered: ConnectorServiceActionSnapshot,
): Promise<void> {
  const step = unifiedConnectStep(service);
  if (step.kind === "done") return;
  if (step.kind === "unavailable") refuse();
  if (step.kind === "github-team") {
    await openGithubTeam(attempt);
    return;
  }
  if (step.kind === "start") {
    await openStartedInstall(attempt, step.provider, rendered);
    return;
  }
  const tools = await connectTools(
    attempt,
    service.catalogueId,
    step.serverId,
    rendered,
  );
  if (tools === "opened" || step.next === null) return;
  await openGithubTeam(attempt);
}

/**
 * The Connectors row's Connect, for one environment and one catalogue.
 * Re-reads that row and continues only while it still carries the rendered
 * snapshot; a moved row reloads the rendered read and sends nothing.
 * Already connected resolves without a write.
 */
export async function connectUnifiedConnectorService(
  input: UnifiedConnectorConnectInput,
): Promise<void> {
  const runtime = readRuntime?.() ?? null;
  if (runtime === null) refuse();
  if (!input.current()) refuse();
  const cloud = runtime.cloud();
  if (cloud === null) refuse();
  const attempt: ConnectAttempt = {
    current: input.current,
    cloud,
    environmentId: input.environmentId,
    signInUrl: runtime.signInUrl,
    teamHandle: runtime.teamHandle(input.environmentId),
    runtime,
    captured: input.captured,
  };
  const listed = await readConnectors(attempt);
  const service = listed.connectors.find(
    (row) => row.catalogueId === input.catalogueId,
  );
  if (service === undefined) refuse();
  if (!sameActionSnapshot(service.actionSnapshot, input.actionSnapshot)) {
    await reloadCapturedServices(attempt);
    refuse();
  }
  await performUnifiedConnect(service, attempt, input.actionSnapshot);
}
