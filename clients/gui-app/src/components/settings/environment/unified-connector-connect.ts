import type { Query, QueryClient } from "@tanstack/react-query";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import type {
  EnvironmentConnectorSummary,
  EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  listConfigurationConnectors,
  startConfigurationConnectorInstall,
} from "@traycer-clients/shared/environment/configuration-connectors";
import {
  connectConfigurationMcpServer,
  createConfigurationOAuthMcpServer,
  listConfigurationMcpServers,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  captureRenderedConnectorServices,
  connectorServiceConnected,
  connectorServicesScopeKey,
  retireConnectorServicesRead,
  type ConnectorServicesAnswerScope,
  type ConnectorServicesAuth,
  type ConnectorServicesRenderedContinuation,
} from "@/hooks/environment/use-connector-services";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";

const REFUSED = "Couldn't connect. Try again.";

export type OwnedCatalogueId = "slack" | "sentry" | "github";

/** What the card captured. `current` is that rendered answer, not a fresh sample. */
export interface UnifiedConnectorConnectInput {
  readonly environmentId: string;
  readonly catalogueId: string;
  readonly current: () => boolean;
}

export type UnifiedConnectStep =
  | { readonly kind: "done" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "start"; readonly provider: "slack" | "sentry" }
  | { readonly kind: "github-team" }
  | {
      readonly kind: "tools";
      readonly serverId: string | null;
      readonly next: "sentry" | "github" | null;
    };

export interface UnifiedConnectorServicesRead {
  readonly client: QueryClient;
  readonly auth: object | null;
  readonly viewerId: string;
}

/** What the signed-in app supplies. The card never passes these. */
export interface UnifiedConnectorConnectRuntime {
  readonly cloud: () => EnvironmentCloud | null;
  readonly openLink: (url: string, kind: "auth" | "account") => Promise<void>;
  readonly signInUrl: string | null;
  readonly teamHandle: (environmentId: string) => string | null;
  readonly stillCurrent: (cloud: EnvironmentCloud) => boolean;
  readonly invalidate: (environmentId: string) => void;
  readonly invalidateBotConnectorSettings: () => void;
  readonly connectorRead: () => UnifiedConnectorServicesRead;
}

interface ConnectAttempt {
  readonly current: () => boolean;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly signInUrl: string | null;
  readonly teamHandle: string | null;
  readonly runtime: UnifiedConnectorConnectRuntime;
  readonly read: UnifiedConnectorServicesRead;
  readonly servicesAuth: ConnectorServicesAuth | null;
  readonly rendered: ConnectorServicesRenderedContinuation | null;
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

function nextAfterTools(
  service: EnvironmentConnectorSummary,
): "sentry" | "github" | null {
  if (service.events === null || service.events.status === "connected") {
    return null;
  }
  if (isManagedElsewhere(service.events)) {
    return service.catalogueId === "github" ? "github" : null;
  }
  if (service.catalogueId === "github") return null;
  return service.catalogueId === "sentry" ? "sentry" : null;
}

/** One resumed part. Slack with its own events is a single start. */
export function unifiedConnectStep(
  service: EnvironmentConnectorSummary,
): UnifiedConnectStep {
  if (ownedCatalogueId(service.catalogueId) === null) {
    return { kind: "unavailable" };
  }
  if (connectorServiceConnected(service)) return { kind: "done" };
  if (service.catalogueId === "slack" && hasDirectEvents(service)) {
    return { kind: "start", provider: "slack" };
  }
  const next = nextAfterTools(service);
  if (service.tools !== null && service.tools.status === "disconnected") {
    return { kind: "tools", serverId: service.tools.serverId, next };
  }
  if (next === "github") return { kind: "github-team" };
  if (next === "sentry") return { kind: "start", provider: "sentry" };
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

function isServicesAuth(auth: object): auth is ConnectorServicesAuth {
  if (!("currentAuthEra" in auth)) return false;
  if (typeof auth.currentAuthEra !== "function") return false;
  const era: unknown = Reflect.apply(auth.currentAuthEra, auth, []);
  if (typeof era !== "object" || era === null) return false;
  if (!("identity" in era) || !("credentialGeneration" in era)) return false;
  const identity = era.identity;
  const generation = era.credentialGeneration;
  return (
    (typeof identity === "string" || identity === null) &&
    typeof generation === "number"
  );
}

function renderedAnswerScope(
  query: Query,
): ConnectorServicesAnswerScope | null {
  const key = query.queryKey;
  if (key.length !== 8) return null;
  const environmentId = key[2];
  const viewerId = key[3];
  const authInstance = key[4];
  const generation = key[5];
  const authzEpoch = key[6];
  const authorized = key[7];
  if (
    typeof environmentId !== "string" ||
    typeof viewerId !== "string" ||
    typeof authInstance !== "number" ||
    typeof generation !== "number" ||
    typeof authzEpoch !== "number" ||
    typeof authorized !== "boolean"
  ) {
    return null;
  }
  const data = query.state.data;
  if (typeof data !== "object" || data === null || !("sequence" in data)) {
    return null;
  }
  const sequence = data.sequence;
  if (typeof sequence !== "number") return null;
  return {
    environmentId,
    viewerId,
    authInstance,
    generation,
    authzEpoch,
    authorized,
    sequence,
  };
}

function captureRenderedRead(input: {
  readonly client: QueryClient;
  readonly auth: ConnectorServicesAuth;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly viewerId: string;
}): ConnectorServicesRenderedContinuation | null {
  const scopeKey = connectorServicesScopeKey(
    input.environmentId,
    input.viewerId,
  );
  const queries = input.client.getQueryCache().findAll({ queryKey: scopeKey });
  for (const query of queries) {
    const answer = renderedAnswerScope(query);
    if (answer === null || answer.environmentId !== input.environmentId) {
      continue;
    }
    const captured = captureRenderedConnectorServices({
      answer,
      auth: input.auth,
      cloud: input.cloud,
      authorized: answer.authorized,
      client: input.client,
    });
    if (captured !== null) return captured;
  }
  return null;
}

async function retireMissingRead(attempt: ConnectAttempt): Promise<void> {
  const rendered = attempt.rendered;
  const auth = attempt.servicesAuth;
  if (rendered === null || auth === null) return;
  await retireConnectorServicesRead({
    client: attempt.read.client,
    auth,
    cloud: attempt.cloud,
    answer: rendered.answer,
    query: rendered.query,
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
    if (
      error instanceof EnvironmentCloudError &&
      error.kind === "not_readable"
    ) {
      await retireMissingRead(attempt);
    }
    throw error;
  }
}

async function openStartedInstall(
  attempt: ConnectAttempt,
  provider: "slack" | "sentry",
  actionSnapshot: EnvironmentConnectorSummary["actionSnapshot"],
): Promise<void> {
  proceed(attempt);
  const answer = await startConfigurationConnectorInstall(
    attempt.cloud,
    attempt.environmentId,
    provider,
    actionSnapshot,
  );
  proceed(attempt);
  attempt.runtime.invalidate(attempt.environmentId);
  await attempt.runtime.openLink(answer.url, "auth");
}

async function openGithubTeam(attempt: ConnectAttempt): Promise<void> {
  if (attempt.teamHandle === null || attempt.signInUrl === null) refuse();
  proceed(attempt);
  await attempt.runtime.openLink(
    teamGithubDashboardUrl(attempt.signInUrl, attempt.teamHandle),
    "account",
  );
}

async function serverForTools(
  attempt: ConnectAttempt,
  catalogueId: OwnedCatalogueId,
  serverId: string | null,
): Promise<string> {
  if (serverId !== null) return serverId;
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
  );
  if (created.outcome !== "saved" || created.serverId === null) refuse();
  return created.serverId;
}

async function connectTools(
  attempt: ConnectAttempt,
  catalogueId: OwnedCatalogueId,
  serverId: string | null,
): Promise<"opened" | "ready"> {
  const id = await serverForTools(attempt, catalogueId, serverId);
  proceed(attempt);
  const connected = await connectConfigurationMcpServer(
    attempt.cloud,
    attempt.environmentId,
    id,
  );
  proceed(attempt);
  if (connected.reason !== null) refuse();
  attempt.runtime.invalidate(attempt.environmentId);
  if (connected.authorizationUrl === null) {
    attempt.runtime.invalidateBotConnectorSettings();
    return "ready";
  }
  proceed(attempt);
  await attempt.runtime.openLink(connected.authorizationUrl, "auth");
  return "opened";
}

async function resumeSentryAfterTools(
  attempt: ConnectAttempt,
  catalogueId: OwnedCatalogueId,
): Promise<void> {
  const listed = await readConnectors(attempt);
  const row = listed.connectors.find(
    (item) => item.catalogueId === catalogueId,
  );
  if (row === undefined) refuse();
  const resumed = unifiedConnectStep(row);
  if (resumed.kind === "done") return;
  if (resumed.kind !== "start" || resumed.provider !== "sentry") refuse();
  await openStartedInstall(attempt, "sentry", row.actionSnapshot);
}

async function performUnifiedConnect(
  service: EnvironmentConnectorSummary,
  attempt: ConnectAttempt,
): Promise<void> {
  const step = unifiedConnectStep(service);
  if (step.kind === "done") return;
  if (step.kind === "unavailable") refuse();
  if (step.kind === "github-team") {
    await openGithubTeam(attempt);
    return;
  }
  if (step.kind === "start") {
    await openStartedInstall(attempt, step.provider, service.actionSnapshot);
    return;
  }
  const catalogueId = ownedCatalogueId(service.catalogueId);
  if (catalogueId === null) refuse();
  const tools = await connectTools(attempt, catalogueId, step.serverId);
  if (tools === "opened" || step.next === null) return;
  proceed(attempt);
  if (step.next === "github") {
    await openGithubTeam(attempt);
    return;
  }
  await resumeSentryAfterTools(attempt, catalogueId);
}

/**
 * The Connectors row's Connect, for one environment and one catalogue.
 * Re-reads that row, then resumes the missing part. Already connected
 * resolves without a request.
 */
export async function connectUnifiedConnectorService(
  input: UnifiedConnectorConnectInput,
): Promise<void> {
  const runtime = readRuntime?.() ?? null;
  if (runtime === null) refuse();
  if (!input.current()) refuse();
  const cloud = runtime.cloud();
  if (cloud === null) refuse();
  const read = runtime.connectorRead();
  const servicesAuth =
    read.auth !== null && isServicesAuth(read.auth) ? read.auth : null;
  const rendered =
    servicesAuth === null
      ? null
      : captureRenderedRead({
          client: read.client,
          auth: servicesAuth,
          cloud,
          environmentId: input.environmentId,
          viewerId: read.viewerId,
        });
  const attempt: ConnectAttempt = {
    current: input.current,
    cloud,
    environmentId: input.environmentId,
    signInUrl: runtime.signInUrl,
    teamHandle: runtime.teamHandle(input.environmentId),
    runtime,
    read,
    servicesAuth,
    rendered,
  };
  const listed = await readConnectors(attempt);
  const service = listed.connectors.find(
    (row) => row.catalogueId === input.catalogueId,
  );
  if (service === undefined) refuse();
  await performUnifiedConnect(service, attempt);
}
