import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import type {
  ConnectorServiceActionSnapshot,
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
import type { UnifiedConnectorConnectInput } from "@/components/chat/segments/connector-proposal-connect";
import {
  connectorServiceConnected,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import {
  attemptRunning,
  endConnectorAttempt,
  type ConnectorAttemptSubject,
  type ConnectorAttemptToken,
} from "@/hooks/environment/connector-attempt-owner";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";

const REFUSED = "Couldn't connect. Try again.";

export type OwnedCatalogueId = "slack" | "sentry" | "github";

export type UnifiedConnectStep =
  | { readonly kind: "done" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "start"; readonly provider: "slack" }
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
  /**
   * After a browser hand-off: starts the attempt that owns the return, which
   * supersedes the press that opened the page. The returned watch reads on its
   * own captured sign-in and view and the press's lifetime, refreshes bot reads
   * only once a fresh row reads the written part connected, and starts the step
   * this service still owes against that fresh row.
   */
  readonly watchReturn: (subject: ConnectorAttemptSubject) => void;
}

interface ConnectAttempt {
  readonly current: () => boolean;
  /** The press's sign-in and view, which a refreshed read does not end. */
  readonly lifetime: () => boolean;
  /** The press's attempt, compared at every step that would have an effect. */
  readonly token: ConnectorAttemptToken;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly signInUrl: string | null;
  readonly teamHandle: string | null;
  readonly runtime: UnifiedConnectorConnectRuntime;
  /**
   * The rendered read the press's stamps come from, for the reload a spend
   * needs. The owner holds the same read as this attempt's armed answer and is
   * the only thing that retires it.
   */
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

/** Sentry's own events start is not offered until its start union and server land together. */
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
  return { kind: "unavailable" };
}

function refuse(): never {
  throw new EnvironmentCloudError("no_response", REFUSED);
}

/**
 * Before a write: the row on screen must still be the one that was read, and
 * this press must still be the service's current attempt - a later press on
 * the same service stops this one here rather than sending beside it.
 */
function proceed(attempt: ConnectAttempt): void {
  if (!attempt.current() || !attemptRunning(attempt.token)) refuse();
}

/**
 * After a write: the rendered answer is gone by design, so the press's sign-in
 * and view decide whether its follow-on step may run, together with this
 * attempt still being the service's current one.
 */
function proceedAfterWrite(attempt: ConnectAttempt): void {
  if (!attempt.lifetime() || !attemptRunning(attempt.token)) refuse();
}

/**
 * Between placing a return watch and opening the page it waits for: the watch's
 * own attempt has superseded this press by then, which is the hand-off working
 * as intended, so only the press's sign-in and view are read again here.
 */
function proceedToPage(attempt: ConnectAttempt): void {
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

/**
 * The list itself is no longer readable on this sign-in: the attempt ends and
 * the owner retires the read it was fenced to outright, since no reload of it
 * can answer.
 */
async function retireMissingRead(attempt: ConnectAttempt): Promise<void> {
  await endConnectorAttempt(attempt.token, "unreadable");
}

/**
 * Refreshes the read the press was fenced to and ends the attempt as a spend.
 * A refresh that leaves that same answer in place - a rejected body, a failed
 * reload - has the owner retire it, so a manual retry has to wait for a read
 * that rendered after this attempt.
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
  await endConnectorAttempt(attempt.token, "refused");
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
  readonly next: "github" | null;
}

/** The return attempt's own facts: the part written, and the press's lifetime. */
function handoffOf(
  attempt: ConnectAttempt,
  subject: HandoffSubject,
): ConnectorAttemptSubject {
  return {
    environmentId: attempt.environmentId,
    catalogueId: subject.catalogueId,
    part: subject.part,
    serverId: subject.serverId,
    owed: subject.next === "github" ? { kind: "github-team" } : null,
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
  attempt.runtime.watchReturn(handoffOf(attempt, subject));
  proceedToPage(attempt);
  await attempt.runtime.openLink(url, "auth");
}

async function openStartedInstall(
  attempt: ConnectAttempt,
  provider: "slack",
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<void> {
  proceed(attempt);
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
    { catalogueId: provider, part: "events", serverId: null, next: null },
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
    handoffOf(attempt, {
      catalogueId: "github",
      part: "events",
      serverId: null,
      next: null,
    }),
  );
  proceedToPage(attempt);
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
  let created: {
    readonly outcome: string;
    readonly serverId: string | null;
  };
  try {
    created = await createConfigurationOAuthMcpServer(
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
  } catch (error) {
    // This create left, and whether it committed is unknown: the absence this
    // press read may not fence another send either way, so the attempt spends
    // it here rather than only on a returned outcome.
    if (definitiveReadRefusal(error)) {
      await retireMissingRead(attempt);
    } else {
      await refreshCapturedServices(attempt);
    }
    throw error;
  }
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
  readonly next: "github" | null;
}

async function connectTools(
  attempt: ConnectAttempt,
  step: ToolsConnectStep,
): Promise<"opened" | "ready"> {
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
    return "ready";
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
    await openGithubTeam(attempt, false);
    return;
  }
  if (step.kind === "start") {
    await openStartedInstall(attempt, step.provider, rendered);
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
  if (tools === "opened" || step.next === null) return;
  await openGithubTeam(attempt, true);
}

/**
 * The Connectors row's Connect, for one environment and one catalogue.
 * Re-reads that row and continues only while it still carries the rendered
 * snapshot; a moved row reloads the rendered read and sends nothing.
 * Already connected resolves without a write.
 *
 * The press mints the attempt this runs under and ends it on every exit; each
 * step here compares that attempt with the service's current one before it
 * writes, so a later press on the same service stops this one instead of
 * sending beside it.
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
    token: input.token,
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
