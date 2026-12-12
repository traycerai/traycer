import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorSummary,
  EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  listConfigurationConnectors,
  startConfigurationConnectorInstall,
  isDirectStartProvider,
  type DirectStartProvider,
  type DirectDisconnectCatalogue,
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
import type { UnifiedConnectorConnectInput } from "@/components/chat/segments/connector-proposal-connect";
import {
  connectorServiceConnected,
  retireConnectorServicesRead,
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import type {
  ConnectorHandoff,
  ConnectorOwedStep,
} from "@/hooks/environment/use-direct-connector-action";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";

const REFUSED = "Couldn't connect. Try again.";

export type OwnedCatalogueId = DirectDisconnectCatalogue;

export type UnifiedConnectStep =
  | { readonly kind: "done" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "start"; readonly provider: DirectStartProvider }
  | { readonly kind: "github-team" }
  | {
      readonly kind: "tools";
      readonly serverId: string | null;
      readonly next: "github" | DirectStartProvider | null;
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
  /**
   * After a browser hand-off: on its own captured sign-in and view lifetime
   * and the press's, not the rendered answer the write was fenced to, which
   * this attempt's own refresh retires. Refreshes bot reads only once a fresh
   * row reads the written part connected, and starts the step this service
   * still owes against that fresh row.
   */
  readonly watchReturn: (
    environmentId: string,
    handoff: ConnectorHandoff,
  ) => void;
}

interface ConnectAttempt {
  readonly current: () => boolean;
  /** The press's sign-in and view, which a refreshed read does not end. */
  readonly lifetime: () => boolean;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly signInUrl: string | null;
  readonly teamHandle: string | null;
  readonly runtime: UnifiedConnectorConnectRuntime;
  readonly captured: ConnectorServicesFencedRead;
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
    catalogueId === "github" ||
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

function directProvider(
  service: EnvironmentConnectorSummary,
): DirectStartProvider | null {
  if (!hasDirectEvents(service) || service.events?.status === "connected")
    return null;
  const provider = connectorCatalogueProvider(service.catalogueId);
  return provider !== null && isDirectStartProvider(provider) ? provider : null;
}

function nextAfterTools(
  service: EnvironmentConnectorSummary,
): "github" | DirectStartProvider | null {
  if (service.events === null || service.events.status !== "disconnected")
    return null;
  if (service.catalogueId === "github" && isManagedElsewhere(service.events))
    return "github";
  return directProvider(service);
}

export function unifiedConnectStep(
  service: EnvironmentConnectorSummary,
): UnifiedConnectStep {
  if (
    CONNECTOR_SERVICE_ONLY_CATALOGUE.some(
      (entry) =>
        entry.id === service.catalogueId && entry.connectScope === "bot",
    )
  ) {
    return { kind: "unavailable" };
  }
  if (
    connectorServiceConnected(service) &&
    (ownedCatalogueId(service.catalogueId) !== null || service.tools !== null)
  ) {
    return { kind: "done" };
  }
  if (service.catalogueId === "slack" && hasDirectEvents(service)) {
    return { kind: "start", provider: "slack" };
  }
  const provider = directProvider(service);
  if (provider !== null && service.events?.status === "awaiting_approval") {
    return { kind: "start", provider };
  }
  const next = nextAfterTools(service);
  if (service.tools !== null && service.tools.status === "disconnected") {
    return { kind: "tools", serverId: service.tools.serverId, next };
  }
  if (next === "github") return { kind: "github-team" };
  if (provider !== null) return { kind: "start", provider };
  return { kind: "unavailable" };
}

function refuse(): never {
  throw new EnvironmentCloudError("no_response", REFUSED);
}

/** Before a write: the row on screen must still be the one that was read. */
function proceed(attempt: ConnectAttempt): void {
  if (!attempt.current()) refuse();
}

/**
 * After a write: the rendered answer is gone by design, so only the press's
 * sign-in and view decide whether its follow-on step may run.
 */
function proceedAfterWrite(attempt: ConnectAttempt): void {
  if (!attempt.lifetime()) refuse();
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

/**
 * Refreshes the read the press was fenced to. A refresh that leaves that same
 * answer in place - a rejected body, a failed reload - retires it instead, so
 * a manual retry has to wait for a read that rendered after this attempt.
 */
async function refreshCapturedServices(attempt: ConnectAttempt): Promise<void> {
  const captured = attempt.captured;
  try {
    await captured.client.invalidateQueries({
      queryKey: captured.query.queryKey,
    });
  } catch {
    await retireMissingRead(attempt);
    return;
  }
  await retireUnreplacedConnectorRead(captured);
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
    if (definitiveReadRefusal(error)) {
      await retireMissingRead(attempt);
    } else {
      // A refused body - an answer this build cannot read - leaves the
      // rendered snapshot stale but readable. It may not fence a retry.
      await refreshCapturedServices(attempt);
    }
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

/** The part a hand-off wrote, and what the service still owes after it. */
interface HandoffSubject {
  readonly catalogueId: string;
  readonly part: "tools" | "events";
  readonly serverId: string | null;
  readonly next: "github" | DirectStartProvider | null;
}

function owedStep(next: HandoffSubject["next"]): ConnectorOwedStep | null {
  if (next === null) return null;
  if (next === "github") return { kind: "github-team" };
  return { kind: "direct-start", provider: next };
}

/** The watch's own fence: the part written, and the press's lifetime. */
function handoffOf(
  attempt: ConnectAttempt,
  subject: HandoffSubject,
): ConnectorHandoff {
  return {
    catalogueId: subject.catalogueId,
    part: subject.part,
    serverId: subject.serverId,
    owed: owedStep(subject.next),
    lifetime: attempt.lifetime,
  };
}

/**
 * The hand-off: the watch is registered first, then the press's lifetime is
 * read again, so a sign-in that moved while the watch was being placed opens
 * no page.
 */
async function openAuthorization(
  attempt: ConnectAttempt,
  subject: HandoffSubject,
  url: string,
): Promise<void> {
  proceedAfterWrite(attempt);
  attempt.runtime.watchReturn(
    attempt.environmentId,
    handoffOf(attempt, subject),
  );
  proceedAfterWrite(attempt);
  await attempt.runtime.openLink(url, "auth");
}

interface StartInstallStep {
  readonly provider: DirectStartProvider;
  readonly catalogueId: string;
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
  readonly afterWrite: boolean;
}

async function openStartedInstall(
  attempt: ConnectAttempt,
  step: StartInstallStep,
): Promise<void> {
  const { provider, catalogueId, actionSnapshot, afterWrite } = step;
  if (afterWrite) proceedAfterWrite(attempt);
  else proceed(attempt);
  let answer: { readonly url: string };
  try {
    answer = await startConfigurationConnectorInstall(
      attempt.cloud,
      attempt.environmentId,
      provider,
      actionSnapshot,
    );
  } catch (error) {
    // Same rule as the tools send: a start that left spends the snapshot it
    // carried, and a conflict is only the case the server names.
    if (definitiveReadRefusal(error)) {
      await retireMissingRead(attempt);
    } else {
      await refreshCapturedServices(attempt);
    }
    throw error;
  }
  proceedAfterWrite(attempt);
  attempt.runtime.invalidate(attempt.environmentId);
  // A provider start writes the install, which the row reads as its events.
  await openAuthorization(
    attempt,
    { catalogueId, part: "events", serverId: null, next: null },
    answer.url,
  );
}

/**
 * GitHub's own install page: a hand-off like any other, so the return from it
 * is watched too. A press that opens it as its first action is still held to
 * the row on screen; one resumed after this service's tools write is held to
 * the press's lifetime, which that write's refresh ends.
 */
async function openGithubTeam(
  attempt: ConnectAttempt,
  afterWrite: boolean,
): Promise<void> {
  if (attempt.teamHandle === null || attempt.signInUrl === null) refuse();
  if (afterWrite) {
    proceedAfterWrite(attempt);
  } else {
    proceed(attempt);
  }
  attempt.runtime.watchReturn(
    attempt.environmentId,
    handoffOf(attempt, {
      catalogueId: "github",
      part: "events",
      serverId: null,
      next: null,
    }),
  );
  proceedAfterWrite(attempt);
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
  if (created.outcome !== "saved" || created.serverId === null) {
    // A refused fence, and a create that answered anything but saved: the
    // absence this press read is no longer what the next one may send.
    await refreshCapturedServices(attempt);
    refuse();
  }
  return created.serverId;
}

/** The snapshot on the fresh row whose tools id is the server create just returned. */
async function freshToolsFence(
  attempt: ConnectAttempt,
  catalogueId: string,
  serverId: string,
): Promise<RenderedMcpServerFence | null> {
  if (!attempt.lifetime()) return null;
  let listed: EnvironmentConnectorsResponse;
  try {
    listed = await listConfigurationConnectors(
      attempt.cloud,
      attempt.environmentId,
    );
  } catch (error) {
    // The create is committed either way: the absence this press read may not
    // fence another send, whether the read was refused or merely unreadable.
    if (definitiveReadRefusal(error)) {
      await retireMissingRead(attempt);
    } else {
      await refreshCapturedServices(attempt);
    }
    throw error;
  }
  if (!attempt.lifetime()) return null;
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

/** One service's tools part: the row read, and the step it still owes after it. */
interface ToolsConnectStep {
  readonly catalogueId: string;
  readonly serverId: string | null;
  readonly rendered: ConnectorServiceActionSnapshot;
  readonly next: "github" | DirectStartProvider | null;
}

async function connectTools(
  attempt: ConnectAttempt,
  step: ToolsConnectStep,
): Promise<{ readonly kind: "opened" | "ready"; readonly serverId: string }> {
  const { catalogueId, rendered } = step;
  const created = step.serverId === null;
  const createdId =
    step.serverId ?? (await createAbsentServer(attempt, catalogueId, rendered));
  const fence = created
    ? await freshToolsFence(attempt, catalogueId, createdId)
    : { catalogueId, actionSnapshot: rendered };
  if (fence === null) {
    // The create is committed, and no fresh row names it: the absence this
    // press read is spent either way.
    await refreshCapturedServices(attempt);
    refuse();
  }
  if (created) {
    proceedAfterWrite(attempt);
  } else {
    proceed(attempt);
  }
  let connected: {
    readonly authorizationUrl: string | null;
    readonly reason: string | null;
  };
  try {
    connected = await connectConfigurationMcpServer(
      attempt.cloud,
      attempt.environmentId,
      createdId,
      fence,
    );
  } catch (error) {
    // This send left, so the rendered absence or snapshot it was fenced to is
    // spent whatever came back - a refusal, or a body this build cannot read.
    // Only a returned reason reaches the branch below, so a throw has to
    // reload that read here or a retry would send the same stamp again.
    if (definitiveReadRefusal(error)) {
      await retireMissingRead(attempt);
    } else {
      await refreshCapturedServices(attempt);
    }
    throw error;
  }
  if (connected.reason !== null) {
    await refreshCapturedServices(attempt);
    refuse();
  }
  proceedAfterWrite(attempt);
  attempt.runtime.invalidate(attempt.environmentId);
  if (connected.authorizationUrl === null) {
    attempt.runtime.invalidateBotConnectorSettings();
    return { kind: "ready", serverId: createdId };
  }
  await openAuthorization(
    attempt,
    {
      catalogueId,
      part: "tools",
      serverId: createdId,
      next: step.next,
    },
    connected.authorizationUrl,
  );
  return { kind: "opened", serverId: createdId };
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
    await openGithubTeam(attempt, false);
    return;
  }
  if (step.kind === "start") {
    await openStartedInstall(attempt, {
      provider: step.provider,
      catalogueId: service.catalogueId,
      actionSnapshot: rendered,
      afterWrite: false,
    });
    return;
  }
  // An authorization page takes the rest of this service with it: the watch
  // the hand-off registered carries the step that is still owed.
  const tools = await connectTools(attempt, {
    catalogueId: service.catalogueId,
    serverId: step.serverId,
    rendered,
    next: step.next,
  });
  if (tools.kind === "opened" || step.next === null) return;
  if (step.next === "github") {
    await openGithubTeam(attempt, true);
    return;
  }
  proceedAfterWrite(attempt);
  let fresh: EnvironmentConnectorsResponse;
  try {
    fresh = await listConfigurationConnectors(
      attempt.cloud,
      attempt.environmentId,
    );
  } catch (error) {
    await refreshCapturedServices(attempt);
    throw error;
  }
  proceedAfterWrite(attempt);
  const row = fresh.connectors.find(
    (item) =>
      item.catalogueId === service.catalogueId &&
      item.tools?.serverId === tools.serverId &&
      item.tools.status === "connected",
  );
  if (row === undefined || directProvider(row) !== step.next) {
    await refreshCapturedServices(attempt);
    refuse();
  }
  await openStartedInstall(attempt, {
    provider: step.next,
    catalogueId: row.catalogueId,
    actionSnapshot: row.actionSnapshot,
    afterWrite: true,
  });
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
  if (!input.current() || !input.lifetime()) refuse();
  const cloud = runtime.cloud();
  if (cloud === null) refuse();
  const attempt: ConnectAttempt = {
    current: input.current,
    lifetime: input.lifetime,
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
  if (service === undefined) {
    // The read answered, and the pressed row is not in it: the snapshot the
    // press holds names a row this environment no longer offers.
    await refreshCapturedServices(attempt);
    refuse();
  }
  if (!sameActionSnapshot(service.actionSnapshot, input.actionSnapshot)) {
    await refreshCapturedServices(attempt);
    refuse();
  }
  await performUnifiedConnect(service, attempt, input.actionSnapshot);
}
