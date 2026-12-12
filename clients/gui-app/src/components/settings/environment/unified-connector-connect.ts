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
  type RenderedMcpServerFence,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  connectorServiceConnected,
  retireConnectorServicesRead,
  type ConnectorServicesAnswerScope,
  type ConnectorServicesAuth,
} from "@/hooks/environment/use-connector-services";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";

const REFUSED = "Couldn't connect. Try again.";

export type OwnedCatalogueId = "slack" | "sentry" | "github";

/** The rendered answer a caller already holds. The action never searches for one. */
export interface UnifiedConnectorConnectCapture {
  readonly client: QueryClient;
  readonly auth: ConnectorServicesAuth;
  readonly answer: ConnectorServicesAnswerScope;
  readonly query: Query;
}

/** What the card captured. `current` is that rendered answer, not a fresh sample. */
export interface UnifiedConnectorConnectInput {
  readonly environmentId: string;
  readonly catalogueId: string;
  readonly current: () => boolean;
  readonly captured?: UnifiedConnectorConnectCapture | null;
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

/** What the signed-in app supplies. The card never passes these. */
export interface UnifiedConnectorConnectRuntime {
  readonly cloud: () => EnvironmentCloud | null;
  readonly openLink: (url: string, kind: "auth" | "account") => Promise<void>;
  readonly signInUrl: string | null;
  readonly teamHandle: (environmentId: string) => string | null;
  readonly stillCurrent: (cloud: EnvironmentCloud) => boolean;
  readonly invalidate: (environmentId: string) => void;
  readonly invalidateBotConnectorSettings: () => void;
}

interface ConnectAttempt {
  readonly current: () => boolean;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly signInUrl: string | null;
  readonly teamHandle: string | null;
  readonly runtime: UnifiedConnectorConnectRuntime;
  readonly captured: UnifiedConnectorConnectCapture | null;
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

function renderedFence(
  service: EnvironmentConnectorSummary,
): RenderedMcpServerFence {
  return {
    catalogueId: service.catalogueId,
    actionSnapshot: service.actionSnapshot,
  };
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
  if (captured === null) return;
  await retireConnectorServicesRead({
    client: captured.client,
    auth: captured.auth,
    cloud: attempt.cloud,
    answer: captured.answer,
    query: captured.query,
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
  proceed(attempt);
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
  fence: RenderedMcpServerFence,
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
    fence,
  );
  if (created.outcome !== "saved" || created.serverId === null) refuse();
  return created.serverId;
}

async function connectTools(
  attempt: ConnectAttempt,
  catalogueId: OwnedCatalogueId,
  serverId: string | null,
  fence: RenderedMcpServerFence,
): Promise<"opened" | "ready"> {
  const id = await serverForTools(attempt, catalogueId, serverId, fence);
  proceed(attempt);
  const connected = await connectConfigurationMcpServer(
    attempt.cloud,
    attempt.environmentId,
    id,
    fence,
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
  const tools = await connectTools(
    attempt,
    catalogueId,
    step.serverId,
    renderedFence(service),
  );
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
  const attempt: ConnectAttempt = {
    current: input.current,
    cloud,
    environmentId: input.environmentId,
    signInUrl: runtime.signInUrl,
    teamHandle: runtime.teamHandle(input.environmentId),
    runtime,
    captured: input.captured ?? null,
  };
  const listed = await readConnectors(attempt);
  const service = listed.connectors.find(
    (row) => row.catalogueId === input.catalogueId,
  );
  if (service === undefined) refuse();
  await performUnifiedConnect(service, attempt);
}
