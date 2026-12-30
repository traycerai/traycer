import { firstConnectMarker } from "./connector-first-connect";
import { teamsConnectionKey } from "@/hooks/environment/use-teams-connection";
import type { TeamsConnection } from "@traycer/protocol/environment/connector-teams-app";
import {
  CONNECTOR_POLL_MS,
  onConnectorServicesRead,
  pollConnectorServices,
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import type { GithubListAsker } from "@/stores/settings/github-accounts-store";
import type { QueryClient } from "@tanstack/react-query";
import {
  connectorCatalogueName,
  isGithubMcpUrl,
} from "@traycer/protocol/environment/connector-catalogue";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnStore,
  ConnectorReturnDelivery,
} from "@traycer-clients/shared/platform/connector-return";
import {
  deriveCodeChallenge,
  generateCodeVerifier,
} from "@traycer-clients/shared/auth/pkce";
import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import {
  ConnectorReturnRefusal,
  type ConnectorReturnAdmission,
  cancelConnectorReturn,
  chooseConnectorReturn,
  prepareConnectorReturn,
  previewConnectorReturn,
  readConnectorReturnStatus,
  redeemConnectorReturn,
  relaunchConnectorReturn,
  requireConnectorReturnCapability,
  startConnectorReturn,
} from "@traycer-clients/shared/environment/configuration-connector-returns";
import { ConnectorStartRefusal } from "@traycer-clients/shared/environment/configuration-connectors";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import type { EnvironmentHandOver } from "@/lib/environment/environment-cloud-calls";
import {
  listConfigurationMcpServers,
  type ConfigurationConnectorServer,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_ACCOUNT_COPY,
  GITHUB_CONNECT_COPY,
  connectorServiceConnection,
  type EnvironmentConnectorSummary,
  type GithubConnectorSummary,
  type GithubConnectTrip,
  type ConnectorServiceActionSnapshot,
} from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_LIST_COPY,
  type ConnectorFailure,
} from "@traycer/protocol/environment/connector-list";
import type {
  ConnectorReturnEnvelope,
  ConnectorReturnPurpose,
  ConnectorReturnResult,
  ConnectorReturnSelection,
  ConnectorReturnStartBody,
  TeamsApproval,
} from "@traycer/protocol/environment/connector-returns";
import {
  CONNECT_FAILED,
  connectRefusalLine,
  githubRefusalLine,
  isAccessDenial,
  teamsRefusalLine,
} from "./connector-refusal";
import { readTeamsConnection } from "@traycer-clients/shared/environment/configuration-teams-connection";
import {
  continuingToEvents,
  createToolsRow,
  githubChoiceMatches,
  githubSelection,
  type GithubChoice,
  readService,
  sameActionSnapshot,
  sameOffer,
  selectedPart,
  SetupRefusal,
  targetConnectStep,
  unifiedConnectStep,
  wantsSharedConnection,
} from "./connector-selection";
import { runConnectorOperation } from "./connector-return-operation";
import { sameConnectorBot } from "@/hooks/bot-connectors/connector-bot-key";

/**
 * What a refresh does with the bots' own reads: nothing, start them again, or
 * also wait for what they answer.
 */
export type BotsReread = "none" | "started" | "awaited";

export interface ConnectorRuntime {
  readonly client: QueryClient;
  readonly scope: ConnectorAttemptScope;
  readonly store: ConnectorReturnStore;
  readonly scheme: string | null;
  readonly openLaunch: (
    nonce: string,
    current: () => boolean,
  ) => Promise<boolean>;
  readonly copyLaunch: (nonce: Promise<string | null>) => Promise<void>;
  readonly stillCurrent: (cloud: EnvironmentCloud) => boolean;
  readonly refresh: (
    environmentId: string,
    bots: BotsReread,
    githubChanged: boolean,
    fresh: boolean,
  ) => Promise<void>;
  readonly handOver: EnvironmentHandOver;
  /** Shows the accounts the person can connect in that environment. */
  readonly openGithubAccounts: (
    environmentId: string,
    cloud: EnvironmentCloud,
    askers: GithubTarget["askers"],
  ) => void;
  /** Brings GitHub's row into sight, unless something of it already is. */
  readonly showGithub: (environmentId: string) => void;
  /** The person is back from GitHub, with an answer. */
  readonly githubReturned: (
    environmentId: string,
    cloud: EnvironmentCloud,
  ) => void;
}

interface GithubTarget {
  readonly kind: "github";
  readonly row: GithubConnectorSummary;
  readonly trip: GithubConnectTrip;
  readonly askers: readonly GithubListAsker[];
  /** It leaves from the list for an account the list doesn't have. */
  readonly fromList: boolean;
}

/** The bot that a trip to Discord's page completes. */
export interface DiscordTrip {
  /** Settings remembers which servers already had this bot before the press. */
  readonly priorServers?: ReadonlyMap<string, boolean>;
  readonly bot: ConnectorBotKey;
  readonly waitingId: string;
  /** Its name on the page. */
  readonly botName: string;
  /** Null: the person picks a server on the page. */
  readonly serverId: string | null;
}

/** One server of an environment that may hold several: its page is told which. */
export interface DiscordStart {
  /** The server to install in again. Null: the person picks one. */
  readonly server: Pick<DiscordServer, "install" | "state"> | null;
  readonly trip: DiscordTrip | null;
}

/** How an attempt ended that no line explains. */
export type ReturnEnd = "connected" | "cancelled" | "awaiting_approval";

export interface ConnectorPress {
  readonly environmentId: string;
  readonly cloud: EnvironmentCloud;
  readonly name: string;
  readonly current: () => boolean;
  readonly lifetime: () => boolean;
  readonly refused: (
    code: string,
    serverId: string | null,
    failed: ReturnView | null,
  ) => void;
  readonly read: ConnectorServicesFencedRead | null;
  readonly target:
    | GithubTarget
    | {
        kind: "service";
        row: EnvironmentConnectorSummary;
        reconnect?: boolean;
        /** Only says who the person is in the workspace that is connected. */
        person?: boolean;
        discord?: DiscordStart;
      }
    | { kind: "custom"; serverId: string; updatedAt: string }
    | TeamsTarget;
  /** The bot it was pressed for, which the server can put on by itself. */
  readonly bot?: ConnectorBotKey;
  /**
   * Told once: while the page that pressed is still there, or whatever became
   * of the page where the press names its bot. `cancelledHere`: in the app, and
   * not on the service's own page.
   */
  readonly ended?: (end: ReturnEnd, cancelledHere: boolean) => void;
  /** A bot may follow up only on the installation verified by this return. */
  readonly approvedInstall?: (installKey: string) => void;
  /**
   * Whether the page goes on with what the bots can use, so that it has to be
   * read before the attempt ends. That can take seconds.
   */
  readonly needsBots: boolean;
}

interface TeamsTarget {
  readonly kind: "teams";
  readonly approval: TeamsApproval;
  /** The bot whose row began it. Null from Settings. */
  readonly botAddress: string | null;
}

/** Whether it was pressed for a service that is already connected. */
function startsAgain(target: ConnectorPress["target"]): boolean {
  return (
    target.kind === "service" &&
    (target.reconnect === true || target.person === true)
  );
}

/** What a connection was started for, so it can start again from a fresh read. */
type Origin =
  | {
      readonly kind: "service";
      readonly catalogueId: string;
      readonly reconnect: boolean;
      readonly person: boolean;
      readonly discord: DiscordStart | null;
    }
  | { readonly kind: "custom"; readonly serverId: string }
  | {
      readonly kind: "github";
      readonly trip: GithubConnectTrip;
      readonly fromList: boolean;
    }
  | TeamsTarget;

function pressedOrigin(target: ConnectorPress["target"]): Origin {
  switch (target.kind) {
    case "github":
      return { kind: "github", trip: target.trip, fromList: target.fromList };
    case "custom":
      return { kind: "custom", serverId: target.serverId };
    case "teams":
      return target;
    case "service":
      return {
        kind: "service",
        catalogueId: target.row.catalogueId,
        reconnect: target.reconnect === true,
        person: target.person === true,
        discord: target.discord ?? null,
      };
  }
}

type Sites = Extract<ConnectorReturnResult, { kind: "choose-site" }>["sites"];
type State =
  /** Another GitHub user came back, and something here goes with the first. */
  | Extract<ConnectorReturnResult, { kind: "github-switch" }>
  | { kind: "starting" }
  | { kind: "rereading" }
  | { kind: "cancel-retry" }
  | { kind: "waiting"; copied: boolean }
  | { kind: "pending" }
  | { kind: "sites"; sites: Sites }
  | { kind: "failed" };

/** What the app is busy with while an attempt can't be acted on. */
type Doing = "opening" | "copying" | "connecting" | "checking" | "cancelling";

export interface ReturnView {
  readonly github: boolean;
  /** Who is told once a GitHub account is connected. */
  readonly askers: readonly GithubListAsker[];
  readonly key: string;
  readonly name: string;
  readonly catalogueId: string | null;
  readonly phase: number;
  readonly state: State;
  readonly busy: boolean;
  readonly doing: Doing | null;
  /** This attempt submitted a proof or received its own connection result. */
  readonly ownReturn?: boolean;
  /** Why it failed, for a surface with words of its own. */
  readonly failure: ConnectorFailure | null;
  /** The sign-in page never opened, so only a copied link reaches it. */
  readonly browserFailed: boolean;
  /** The first approval is in, and the browser asks for the second. */
  readonly second: boolean;
  /** A cancel is on its way to the server. Another press would do nothing. */
  readonly cancelling: boolean;
  readonly exhausted: boolean;
  readonly copyLimit: boolean;
  readonly line: string | null;
  /** The workspace the typed code verified for a second approval. */
  readonly workspace: string | null;
  /** What the browser has approved, while it asks once more. */
  readonly approvedPlace: string | null;
  /** The bots it was pressed for. */
  readonly bots: readonly ConnectorBotKey[];
  /** The server's lists don't have it. Null for a trip an earlier run of the app began. */
  readonly discord: DiscordTrip | null;
  /** The install of the Discord server it is for. Null: the person picks one. */
  readonly discordInstall: string | null;
  /** What a trip for bots' own Teams apps asks for. Null after a restart. */
  readonly teamsApproval: TeamsApproval | null;
}

type Attempt = ConnectorAttemptRecord;
type NextAttempt = NonNullable<
  Extract<ConnectorReturnResult, { kind: "connected" }>["next"]
>;
const RETENTION_MS = 86_400_000;
const SLOW_RECHECK_MS = 15_000;
const SLOW_RECHECK_AFTER_MS = 30_000;
/** The browser can end an attempt and never come back to say so. */
const OPEN_RECHECK_MS = 5_000;
/** The first read after an attempt's deadline, by when the server has ended it. */
const EXPIRED_RECHECK_MS = 1_000;
/** How long after its deadline an attempt is still read: a lost read or a fast clock gets another. */
const EXPIRED_RECHECK_FOR_MS = 120_000;

export function connectorKey(
  environmentId: string,
  catalogueId: string | null,
  serverId: string | null,
): string {
  return JSON.stringify([
    environmentId,
    catalogueId,
    catalogueId === null ? serverId : null,
  ]);
}

function genericServer(server: ConfigurationConnectorServer): boolean {
  return !server.managedGithub && !isGithubMcpUrl(server.url);
}

async function restoredServerName(
  cloud: EnvironmentCloud,
  record: Attempt,
): Promise<string | null> {
  const listed = await listConfigurationMcpServers(
    cloud,
    record.environmentId,
  ).catch(() => null);
  const server = listed?.servers.find(
    (item) => item.serverId === record.selection.serverId,
  );
  return server && genericServer(server) ? server.name : null;
}

// This module lives in one renderer. Only the presentation crosses into React.
const owners = new Map<string, Connection>();

/**
 * An attempt this window started and saw end. Its page can still send the
 * person back, or ask for another try, long after its row is gone.
 */
interface EndedAttempt {
  readonly key: string;
  readonly live: () => boolean;
  readonly timer: number;
  /** Starts the same connector again. Null once any later attempt began. */
  again: (() => void) | null;
}
const endedAttempts = new Map<string, EndedAttempt>();

function forgetEndedAttempt(attemptId: string): boolean {
  const existing = endedAttempts.get(attemptId);
  if (!existing) return false;
  window.clearTimeout(existing.timer);
  endedAttempts.delete(attemptId);
  return true;
}

function rememberEndedAttempt(
  attemptId: string,
  expiresAtMs: number,
  ended: Pick<EndedAttempt, "key" | "live" | "again">,
): void {
  forgetEndedAttempt(attemptId);
  const entry: EndedAttempt = {
    ...ended,
    timer: window.setTimeout(
      () => {
        if (endedAttempts.get(attemptId) === entry) {
          endedAttempts.delete(attemptId);
          publish();
        }
      },
      Math.max(0, expiresAtMs + RETENTION_MS - Date.now()),
    ),
  };
  endedAttempts.set(attemptId, entry);
}

/** Whether a status says the attempt is still open: undecided and in time. */
function stillOpen({ result, expiresAtMs }: ConnectorReturnEnvelope): boolean {
  return (
    (result.kind === "waiting" ||
      result.kind === "choose-site" ||
      result.kind === "github-switch") &&
    expiresAtMs > Date.now()
  );
}

/** A connector's new attempt makes every earlier page's Try again a used one. */
function spendRetries(key: string): void {
  for (const entry of endedAttempts.values())
    if (entry.key === key) entry.again = null;
}

function activeOwner(key: string): Connection | undefined {
  const owner = owners.get(key);
  return owner?.live() && owner.view.state.kind !== "failed"
    ? owner
    : undefined;
}

export async function restoreConnectorReturns(
  app: ConnectorRuntime,
  cloud: EnvironmentCloud,
): Promise<void> {
  await runConnectorOperation(app.client, async () => {
    if (!app.stillCurrent(cloud)) return;
    let records: readonly Attempt[];
    try {
      records = await app.store.restore(app.scope);
    } catch {
      return;
    }
    // Reconcile each stored owner before admitting a later record for its key.
    const remaining = records.values();
    async function restoreNext(): Promise<void> {
      const next = remaining.next();
      if (next.done || !app.stillCurrent(cloud)) return;
      await restoreRecord(app, cloud, next.value);
      return restoreNext();
    }
    await restoreNext();
  });
}

async function restoreRecord(
  app: ConnectorRuntime,
  cloud: EnvironmentCloud,
  record: Attempt,
): Promise<void> {
  const { environmentId, selection } = record;
  // An app before this one could link the person's own GitHub account. Such an
  // attempt still finishes, apart from GitHub's row, which has no place for it.
  const key =
    selection.part === "person" && selection.catalogueId === "github"
      ? JSON.stringify([environmentId, "github", "person"])
      : connectorKey(environmentId, selection.catalogueId, selection.serverId);
  // An owner that is only rereading for its refusal line gives way to a saved attempt.
  const held = () => {
    const owner = activeOwner(key);
    return owner !== undefined && owner.view.state.kind !== "rereading";
  };
  if (held()) return;
  if (record.expiresAtMs + RETENTION_MS <= Date.now()) {
    firstConnectMarker(record, app.scope).forget();
    await app.store.remove(app.scope, record.attemptId).catch(() => undefined);
    return;
  }
  const name =
    selection.catalogueId === null
      ? await restoredServerName(cloud, record)
      : connectorCatalogueName(selection.catalogueId);
  if (!name || !app.stillCurrent(cloud) || held()) return;
  const current = () => app.stillCurrent(cloud);
  const owner = new Connection(
    {
      key,
      github: record.provider === "github" ? { askers: [] } : null,
      origin: savedOrigin(selection),
    },
    {
      cloud,
      environmentId,
      name,
      ...(record.provider === "discord" &&
        record.forBot && { bot: record.forBot }),
      current,
      lifetime: current,
      read: null,
      refused: () => {},
      needsBots: true,
    },
    app,
  );
  spendRetries(key);
  owners.get(key)?.remove();
  recentInstalls.delete(key);
  owners.set(key, owner);
  await owner.restore(record);
}

/** Only an untargeted first connection can finish on the service list alone. */
function firstConnection(
  origin: Origin,
  { part, offer }: Attempt["selection"],
  bots: ReturnView["bots"],
) {
  if (bots.length > 0 || part === "person") return false;
  if (
    part === "tools"
      ? offer.tools === "connected"
      : offer.events === "connected"
  )
    return false;
  switch (origin.kind) {
    case "teams":
      return origin.botAddress === null && origin.approval === "full";
    case "service":
      return !origin.reconnect && !origin.person && origin.discord === null;
    case "github":
      return !origin.trip.linkId && !origin.trip.accountLogin;
    case "custom":
      return false;
  }
}

/**
 * A saved attempt names no reconnect and no GitHub trip: older apps refuse
 * both. What it was offered tells a reconnect: the bots were connected then.
 */
function savedOrigin(selection: Attempt["selection"]): Origin {
  const { actionSnapshot, catalogueId, part, serverId, offer } = selection;
  if (catalogueId === "github")
    return { kind: "github", trip: { trip: "connect" }, fromList: false };
  if (catalogueId === "discord") {
    const { install } = actionSnapshot;
    const state = offer.events === "connected" ? "connected" : "removed";
    return {
      kind: "service",
      catalogueId,
      reconnect: true,
      person: false,
      discord: { server: install && { install, state }, trip: null },
    };
  }
  return catalogueId === null
    ? { kind: "custom", serverId: serverId ?? "" }
    : {
        kind: "service",
        catalogueId,
        reconnect:
          part !== "tools" && part !== "person" && offer.events === "connected",
        person: part === "person",
        discord: null,
      };
}

// A service read ends the waiting row before the query publishes its replacement.
// Keep just the installation identity across that gap, scoped to the original sign-in.
interface RecentInstall {
  readonly installKey: string;
  readonly ownershipGeneration?: string;
}

export function serviceInstall(
  service: EnvironmentConnectorSummary,
): RecentInstall | null {
  if ("github" in service) {
    const { accounts } = service.github;
    const account = accounts.length === 1 ? accounts[0] : undefined;
    return account?.status === "connected" && account.installKey
      ? { installKey: account.installKey }
      : null;
  }
  return service.actionSnapshot.install;
}

const recentInstalls = new Map<
  string,
  RecentInstall & { live: () => boolean }
>();

function rememberConnection(
  key: string,
  service: EnvironmentConnectorSummary,
  app: ConnectorRuntime,
  cloud: EnvironmentCloud,
): void {
  const install = serviceInstall(service);
  if (!install) return;
  const recent = {
    ...install,
    live: () => cloud.onOriginSignIn() && app.stillCurrent(cloud),
  };
  recentInstalls.set(key, recent);
  window.setTimeout(() => {
    if (recentInstalls.get(key) !== recent) return;
    recentInstalls.delete(key);
    publish();
  }, 60_000);
}

export function justConnected(
  environmentId: string,
  service: EnvironmentConnectorSummary,
): boolean {
  const key = connectorKey(environmentId, service.catalogueId, null);
  const recent = recentInstalls.get(key);
  if (!recent || !recent.live()) return false;
  const install = serviceInstall(service);
  return (
    install?.installKey === recent.installKey &&
    install.ownershipGeneration === recent.ownershipGeneration
  );
}

const listeners = new Set<() => void>();
let sequence = 0;
// React reads these during render, so each needs to be one array until it changes.
const environmentViews = new Map<string, readonly ReturnView[]>();
function publish(): void {
  environmentViews.clear();
  for (const listener of listeners) listener();
}
export function subscribeReturns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function returnView(key: string): ReturnView | null {
  const owner = owners.get(key);
  return owner?.live() ? owner.view : null;
}
export function selectConnectorReturn(
  byService: ReturnView | null,
  byServer: ReturnView | null,
): ReturnView | null {
  if (byService !== null && byService.state.kind !== "failed") return byService;
  if (byServer !== null && byServer.state.kind !== "failed") return byServer;
  return byService ?? byServer;
}
export function canCancelReturn(view: ReturnView): boolean {
  const { kind } = view.state;
  return (
    (kind === "pending" && !view.busy && !view.cancelling) ||
    kind === "waiting" ||
    kind === "sites" ||
    kind === "github-switch" ||
    kind === "cancel-retry"
  );
}

/** Whether GitHub still owes this trip its answer. */
export function waitsForGithub(view: ReturnView): boolean {
  const { state, doing, cancelling } = view;
  return (
    !cancelling &&
    doing !== "connecting" &&
    (state.kind === "waiting" || state.kind === "pending")
  );
}

/** What an open attempt has to say beyond how it stands. */
export function returnNotice(view: ReturnView): string | null {
  return view.state.kind === "failed" ||
    view.line === null ||
    STATE_LINES.includes(view.line)
    ? null
    : view.line;
}

/** Every attempt of an environment, open or failed. */
export function environmentReturns(
  environmentId: string,
): readonly ReturnView[] {
  const cached = environmentViews.get(environmentId);
  if (cached) return cached;
  const views = [...owners.values()].flatMap((owner) =>
    owner.environmentId === environmentId && owner.live() ? [owner.view] : [],
  );
  environmentViews.set(environmentId, views);
  return views;
}

export function dismissFailedReturn(view: ReturnView): void {
  const owner = owners.get(view.key);
  if (view.state.kind === "failed" && owner?.view === view && owner.live())
    owner.remove();
}
export function ownedAttempts(): string[] {
  const ids = new Set<string>();
  for (const owner of owners.values()) {
    if (!owner.live()) continue;
    for (const id of owner.ownedAttemptIds()) ids.add(id);
  }
  for (const [attemptId, entry] of endedAttempts) {
    if (entry.live()) ids.add(attemptId);
  }
  return [...ids];
}
export function retireSignedOutConnections(): void {
  for (const owner of owners.values()) if (!owner.live()) owner.remove();
  let retired = false;
  for (const [attemptId, entry] of endedAttempts) {
    if (!entry.live()) {
      forgetEndedAttempt(attemptId);
      retired = true;
    }
  }
  if (retired) publish();
}
export function refreshConnectorReturns(): void {
  for (const owner of owners.values()) owner.refresh();
}
/**
 * Hands over what the return page sent, and says whether this window knows the
 * attempt. Any web page can send one, so without a receipt it can do no more
 * than start again, once, what the person started here themselves.
 */
export function deliverConnectorReturn(
  delivery: ConnectorReturnDelivery,
): boolean {
  const { attemptId, receipt } = delivery;
  for (const owner of owners.values()) {
    if (!owner.answersTo(attemptId) || !owner.live()) continue;
    if (receipt === null) owner.startAgainIfEnded();
    else owner.deliver(receipt);
    return true;
  }
  const ended = endedAttempts.get(attemptId);
  if (!ended?.live()) return false;
  if (receipt === null) ended.again?.();
  return true;
}

function refusalCode(error: unknown): string {
  if (
    error instanceof ConnectorReturnRefusal ||
    error instanceof ConnectorStartRefusal ||
    error instanceof SetupRefusal
  )
    return error.code;
  if (error instanceof EnvironmentCloudError) {
    if (error.kind === "not_readable") return "environment_not_found";
    if (error.kind === "unavailable" || error.kind === "no_response")
      return "connector_return_unavailable";
    return error.kind;
  }
  return "invalid";
}

function refusalOf(error: unknown): ConnectorFailure {
  return {
    code: refusalCode(error),
    reason: error instanceof ConnectorReturnRefusal ? error.reason : null,
    approvalUrl: null,
  };
}

const COPY_REFUSED = "Finish connecting in the browser where you started.";
const EXHAUSTED = "Too many incorrect codes. Start again from Connectors.";
const BROWSER_FAILED = "Couldn't open your browser. Try again.";
/** A browser that blocked the new tab. It stands as the attempt's own status. */
export const BROWSER_NEEDS_CLICK =
  "Your browser needs a click to open this. Copy the link instead.";
/** What the view itself already says by `exhausted` and `browserFailed`. */
const STATE_LINES: readonly string[] = [
  EXHAUSTED,
  BROWSER_FAILED,
  BROWSER_NEEDS_CLICK,
  GITHUB_CONNECT_COPY.browserFailed,
];

export type ConnectorPreview =
  | { kind: "verified"; label: string | null }
  | { kind: "wrong_code" | "error"; line: string };

export type ReturnCodeNotice =
  | ConnectorPreview
  | { kind: "status"; line: string };

function wrongCodeLine(github: boolean): string {
  return github ? GITHUB_ACCOUNT_COPY.wrongCode : CONNECTOR_LIST_COPY.wrongCode;
}

/** A refused relaunch can still be waiting for approval or for its return. */
export function returnCodeNotice(
  view: ReturnView,
  asked: boolean,
): ReturnCodeNotice | null {
  const line = returnNotice(view);
  if (line === null) return null;
  if (line === COPY_REFUSED)
    return {
      kind: "status",
      line: asked
        ? line
        : "Return to the approval page. If it shows a code, enter it here.",
    };
  return {
    kind: line === wrongCodeLine(view.github) ? "wrong_code" : "error",
    line,
  };
}

function refuseCapability(error: unknown): never {
  // Older deployments answer the capabilities read with an untyped 404.
  const code = refusalCode(error);
  if (
    code === "connector_app_update_required" ||
    code === "oauth_client_unconfigured" ||
    code === "environment_not_found" ||
    code === "connector_callback_forbidden" ||
    code === "connector_authority_changed" ||
    code === "environment_action_forbidden"
  )
    throw error;
  if (
    error instanceof EnvironmentCloudError &&
    (error.kind === "unauthorized" || error.kind === "forbidden")
  )
    throw new SetupRefusal(error.kind, null);
  throw new SetupRefusal("connector_return_unavailable", null);
}

type ReturnSource =
  | "start"
  | "status"
  | "preview"
  | "claim"
  | "cancel"
  | "open"
  | CopyRequest;

function requireCurrentOffer(
  row: EnvironmentConnectorSummary,
  read: EnvironmentConnectorSummary | undefined,
  current: () => boolean,
): void {
  if (!current() || !read || !sameOffer(row, read))
    throw new SetupRefusal("revision_conflict", null);
}

function requireCustomServer(
  servers: readonly ConfigurationConnectorServer[],
  target: Extract<ConnectorPress["target"], { kind: "custom" }>,
  current: () => boolean,
): void {
  const server = servers.find((item) => item.serverId === target.serverId);
  if (
    !current() ||
    !server ||
    server.updatedAt === undefined ||
    server.updatedAt !== Date.parse(target.updatedAt)
  )
    throw new SetupRefusal("revision_conflict", null);
  if (!genericServer(server))
    throw new SetupRefusal("github_connect_required", null);
}

function discordSelection(
  row: EnvironmentConnectorSummary,
  { server, trip }: DiscordStart,
  admission: ConnectorReturnAdmission,
): ConnectorReturnSelection {
  // An older service would connect the new server in the first one's place.
  if (!admission.discordBots)
    throw new SetupRefusal("connector_return_unavailable", null);
  // What the row says is about one server, which may be another.
  return {
    ...selectedPart(row, false),
    offer: {
      tools: null,
      events: server?.state === "connected" ? "connected" : "disconnected",
    },
    actionSnapshot: { tools: null, install: server?.install ?? null },
    ...(trip === null
      ? {}
      : { discord: { waitingId: trip.waitingId, botName: trip.botName } }),
  };
}

async function selectStart(
  target: Exclude<ConnectorPress["target"], GithubTarget | TeamsTarget>,
  admission: ConnectorReturnAdmission,
  current: () => boolean,
): Promise<ConnectorReturnSelection> {
  if (target.kind === "custom") {
    const { serverId, updatedAt } = target;
    return {
      catalogueId: null,
      part: "tools",
      serverId,
      offer: { tools: "disconnected", events: null },
      actionSnapshot: { tools: { serverId, updatedAt }, install: null },
    };
  }
  const { cloud, environmentId, provider } = admission;
  const tools = provider === "mcp";
  let row = target.row;
  if (tools && row.tools?.serverId === null) {
    row = await createToolsRow({ cloud, environmentId, row, current });
    if (!current()) throw new SetupRefusal("revision_conflict", null);
  }
  if (target.discord !== undefined)
    return discordSelection(row, target.discord, admission);
  const selection: ConnectorReturnSelection =
    target.person === true
      ? { ...selectedPart(row, false), part: "person" }
      : selectedPart(row, tools);
  return admission.continuesToEvents
    ? continuingToEvents(row, selection)
    : selection;
}

function startFailure(
  error: unknown,
  selection: ConnectorReturnSelection | null,
) {
  return {
    failure: refusalOf(error),
    serverId:
      error instanceof SetupRefusal
        ? error.serverId
        : (selection?.serverId ?? null),
  };
}

async function freshServerTarget(
  cloud: EnvironmentCloud,
  environmentId: string,
  serverId: string,
): Promise<ConnectorPress["target"] | null> {
  const { servers } = await listConfigurationMcpServers(cloud, environmentId);
  const server = servers.find((item) => item.serverId === serverId);
  if (server === undefined)
    throw new SetupRefusal("mcp_server_not_found", null);
  if (server.oauthConnected) return null;
  if (server.updatedAt === undefined)
    throw new SetupRefusal("connector_return_unavailable", null);
  return {
    kind: "custom",
    serverId,
    updatedAt: new Date(server.updatedAt).toISOString(),
  };
}

/** Null when the service is connected and nothing asks to connect it again. */
function freshServiceTarget(
  row: EnvironmentConnectorSummary,
  origin: Extract<Origin, { readonly kind: "service" }>,
): ConnectorPress["target"] | null {
  const { discord, person, reconnect } = origin;
  if (!reconnect && !person && connectorServiceConnection(row) === "connected")
    return null;
  return {
    kind: "service",
    row,
    reconnect,
    person,
    ...(discord === null ? {} : { discord }),
  };
}

/**
 * The same connector as it stands now, to start again. Null when there is
 * nothing left to connect.
 */
async function freshTarget(input: {
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly origin: Origin;
  readonly askers: GithubTarget["askers"];
}): Promise<ConnectorPress["target"] | null> {
  const { cloud, environmentId, origin, askers } = input;
  if (origin.kind === "custom")
    return freshServerTarget(cloud, environmentId, origin.serverId);
  if (origin.kind === "teams") return origin;
  if (origin.kind === "service" && origin.catalogueId === "teams") {
    // A saved attempt doesn't tell whether it was for bots' own apps.
    const connection = await readTeamsConnection(cloud, environmentId);
    if (connection.state === "connected" && connection.signIn === null)
      return null;
    if (connection.state !== "unavailable")
      return { kind: "teams", approval: "full", botAddress: null };
  }
  const row = await readService(
    cloud,
    environmentId,
    origin.kind === "github" ? "github" : origin.catalogueId,
  );
  if (row === undefined) throw new SetupRefusal("revision_conflict", null);
  if (origin.kind === "service") return freshServiceTarget(row, origin);
  if (!("github" in row))
    throw new SetupRefusal("connector_return_unavailable", null);
  const { trip, fromList } = origin;
  const done = row.github.accounts.some(
    (item) => item.linkId === trip.linkId && item.status === "connected",
  );
  return done ? null : { kind: "github", row, trip, askers, fromList };
}

function matchesCommittedInstall(
  row: EnvironmentConnectorSummary,
  expected: ConnectorServiceActionSnapshot["install"],
): boolean {
  // Discord's row names one of the environment's servers, which may be another.
  if (row.catalogueId === "discord") return expected !== null;
  const observed = row.actionSnapshot.install;
  if (
    !expected ||
    !observed ||
    expected.installKey !== observed.installKey ||
    expected.ownershipGeneration !== observed.ownershipGeneration ||
    observed.credentialRevision < expected.credentialRevision
  )
    return false;
  return (
    row.events?.status === "connected" &&
    row.events.installs.some(
      (install) =>
        install.status === "connected" && install.id === expected.installKey,
    )
  );
}

function matchesCommittedTools(
  row: EnvironmentConnectorSummary,
  expected: ConnectorServiceActionSnapshot["tools"],
): boolean {
  const observed = row.actionSnapshot.tools;
  if (
    !expected ||
    !observed ||
    observed.serverId !== expected.serverId ||
    Date.parse(observed.updatedAt) < Date.parse(expected.updatedAt)
  )
    return false;
  return (
    row.tools?.status === "connected" &&
    row.tools.serverId === expected.serverId
  );
}

function matchesCommittedService(
  selection: ConnectorReturnSelection,
  committed: ConnectorServiceActionSnapshot,
  row: EnvironmentConnectorSummary | undefined,
): boolean {
  return (
    row !== undefined &&
    (selection.part === "tools" ||
      matchesCommittedInstall(row, committed.install)) &&
    (selection.part === "events" || matchesCommittedTools(row, committed.tools))
  );
}

/** A tools-only approval does not verify an events installation. */
function approvedBotInstall(
  selection: ConnectorReturnSelection,
  committed: ConnectorServiceActionSnapshot,
): string | null {
  if (selection.catalogueId === null || selection.part === "tools") return null;
  return committed.install?.installKey ?? null;
}

function matchesCommittedServer(
  servers: readonly ConfigurationConnectorServer[],
  expected: NonNullable<ConnectorServiceActionSnapshot["tools"]>,
): boolean {
  const server = servers.find((item) => item.serverId === expected.serverId);
  if (
    !server?.oauthConnected ||
    !genericServer(server) ||
    !server.item ||
    server.updatedAt === undefined ||
    server.updatedAt < Date.parse(expected.updatedAt)
  )
    return false;
  return true;
}

function claimAllowed(
  action: Claim,
  view: ReturnView,
  copies: number,
): boolean {
  const { state } = view;
  if (action.kind === "github-switch") return state.kind === "github-switch";
  if (action.kind === "jira")
    return (
      state.kind === "sites" &&
      state.sites.some((site) => site.cloudId === action.cloudId)
    );
  if (state.kind !== "waiting") return false;
  if (action.kind === "code" && view.exhausted) return false;
  return !relaunches(action) || copies < 5;
}

function relaunches(action: Claim): boolean {
  return action.kind === "copy" || action.kind === "open";
}

/** Whether this is an answer that GitHub sends the person back with. */
function bringsBack(result: ConnectorReturnResult): boolean {
  switch (result.kind) {
    case "refused":
      // A trip that ran out ends wherever the person is.
      return result.code !== "connector_state_expired";
    case "github-accounts":
    case "github-switch":
    case "connected":
    case "awaiting_approval":
      return true;
    default:
      return false;
  }
}

/** Refusals of a claim that no other claim of the attempt can get past. */
const END_CODES = new Set([
  "connector_app_update_required",
  "github_connect_required",
]);

function claimDoing(action: Claim): Doing {
  switch (action.kind) {
    case "copy":
      return "copying";
    case "open":
      return "opening";
    default:
      return "connecting";
  }
}

/** Whether a refusal settles the claim, rather than asking for it later. */
function claimDecided(action: Claim, error: unknown): boolean {
  return (
    !relaunches(action) &&
    error instanceof ConnectorReturnRefusal &&
    error.kind !== "unavailable" &&
    error.code !== "connector_return_limited"
  );
}

/** Whether the person came back in time with a claim that is refused. */
function refusedReturn(action: Claim, error: unknown): boolean {
  return (
    action.kind === "receipt" &&
    claimDecided(action, error) &&
    error instanceof ConnectorReturnRefusal &&
    error.code !== "connector_state_expired"
  );
}

function nonFinalReturnResult(result: ConnectorReturnResult): boolean {
  return (
    result.kind === "authorize" ||
    result.kind === "waiting" ||
    result.kind === "choose-site" ||
    result.kind === "github-switch" ||
    result.kind === "pending"
  );
}

const PURPOSES = {
  tools: "tools",
  events: "install",
  combined: "install",
  person: "person-link",
} as const satisfies Record<
  ConnectorReturnSelection["part"],
  ConnectorReturnPurpose
>;

/** The connector an attempt is for, and what it was started from. */
interface ConnectionSubject {
  readonly key: string;
  readonly github: Pick<GithubTarget, "askers"> | null;
  readonly origin: Origin;
}

type Follower = Pick<
  ConnectorPress,
  "bot" | "ended" | "approvedInstall" | "lifetime" | "needsBots" | "refused"
>;

class Connection {
  view: ReturnView;
  attempt: Attempt | null = null;
  private epoch = 0;
  private cancelling = false;
  /** A cancel of this attempt didn't go through, so cancelling again is all that's left. */
  private cancelOnly = false;
  /** Why the app, not the person, cancelled this attempt. */
  private withdrawn: string | null = null;
  private retirement: number | undefined;
  private recheck: number | undefined;
  private stopReadingServices: (() => void) | undefined;
  /** When the server first left this attempt's status undecided. */
  private undecidedSince: number | null = null;
  private queuedReceipt: string | null = null;
  private claimingReceipt: string | null = null;
  private checking: number | null = null;
  /** The status read a refresh began, until it has settled. */
  private statusRead: Promise<void> | null = null;
  private restored = false;
  private previewing: number | null = null;
  private launched = false;
  /** Whether the browser trip under way asks for the events approval. */
  private askedForEvents = false;
  /** The attempt whose question about another GitHub user stands. */
  private askedToSwitch: Attempt | null = null;
  /** The person is known to be back from where the browser last opened. */
  private back = false;
  /** The GitHub account this attempt is for, for its refusal. */
  private boundLogin: string | null = null;
  /** What claimed this tools attempt. The second approval of its trip takes the same. */
  private proof: Proof | null = null;
  /** The first approval's proof, until the server decides its claim on this one. */
  private inherited: InheritedProof | null = null;
  /** The first attempt ID of an active one-trip Connect, kept until the row ends. */
  private firstAttemptId: string | null = null;
  /** The person asked for a status read that may send a lost claim again. */
  private resend = false;
  /** Whether the server holds this attempt, so a cancel has something to end. */
  private prepared = false;
  /** The person wants a new attempt as soon as this one is over. */
  private againOnceEnded = false;
  private browserFailed = false;
  private second = false;
  private approvedPlace: string | null = null;
  private cancellingRun: Promise<boolean> | null = null;
  /** Another press takes this trip's place, for whoever waits for its account. */
  private givesWay = false;
  /** GitHub's answer connected the account of this trip. */
  private accountConnected = false;
  /** The list opens again when the person is back from GitHub. */
  private listReturns: boolean;
  /** Settles once this trip has left its row. */
  private readonly gone = Promise.withResolvers<void>();
  /** Presses made elsewhere while this attempt was already open. */
  private readonly followers: Follower[] = [];
  private readonly cloud: EnvironmentCloud;
  readonly environmentId: string;

  readonly key: string;
  private readonly github: Pick<GithubTarget, "askers"> | null;
  /** Every end of a Teams trip can change what its bots' rows say. */
  private readonly botsReread: BotsReread;
  /** Whether the connector's own row is drawn from the bots' reads. */
  private readonly rowNeedsBots: boolean;

  constructor(
    private readonly subject: ConnectionSubject,
    private readonly press: Omit<ConnectorPress, "target">,
    private readonly app: ConnectorRuntime,
  ) {
    const { key, github, origin } = subject;
    const discord = origin.kind === "service" ? origin.discord : null;
    this.key = key;
    this.github = github;
    this.listReturns = origin.kind === "github" && origin.fromList;
    const service = origin.kind === "service" ? origin.catalogueId : null;
    this.botsReread =
      origin.kind === "teams" || service === "teams" ? "awaited" : "none";
    this.rowNeedsBots = this.botsReread === "awaited" || service === "discord";
    this.cloud = press.cloud;
    this.environmentId = press.environmentId;
    this.view = {
      key,
      name: press.name,
      catalogueId: null,
      github: github !== null,
      askers: github?.askers ?? [],
      phase: ++sequence,
      exhausted: false,
      copyLimit: false,
      state: { kind: "starting" },
      busy: true,
      doing: "opening",
      failure: null,
      browserFailed: false,
      second: false,
      cancelling: false,
      line: null,
      workspace: null,
      approvedPlace: null,
      bots: press.bot === undefined ? [] : [press.bot],
      discord: discord?.trip ?? null,
      discordInstall: discord?.server?.install.installKey ?? null,
      teamsApproval: origin.kind === "teams" ? origin.approval : null,
    };
  }
  /** The trip's return link always names its first attempt. */
  answersTo(attemptId: string): boolean {
    return (
      this.attempt?.attemptId === attemptId ||
      this.inherited?.firstAttemptId === attemptId ||
      (this.cancelling && this.firstAttemptId === attemptId)
    );
  }
  ownedAttemptIds(): string[] {
    if (!this.attempt) return [];
    const prior =
      this.inherited?.firstAttemptId ??
      (this.cancelling ? this.firstAttemptId : null);
    return prior && prior !== this.attempt.attemptId
      ? [this.attempt.attemptId, prior]
      : [this.attempt.attemptId];
  }
  live(): boolean {
    return (
      owners.get(this.key) === this &&
      this.cloud.onOriginSignIn() &&
      this.app.stillCurrent(this.cloud)
    );
  }
  private update(state: State, doing: Doing | null, line: string | null): void {
    if (!this.live()) return;
    this.view = {
      ...this.view,
      state,
      busy: doing !== null,
      doing,
      browserFailed: this.browserFailed,
      second: this.second || this.approvedPlace !== null,
      approvedPlace: this.approvedPlace,
      cancelling: this.cancelling,
      line,
      catalogueId: this.attempt?.selection.catalogueId ?? this.view.catalogueId,
      copyLimit: (this.attempt?.copies ?? 0) >= 5,
    };
    this.watch();
    publish();
    if (doing === null) this.readEnd();
  }
  /** How long until an open or undecided attempt is read again. */
  private recheckStep(now: number, deadline: number): number {
    // A watched browser trip keeps the pace of an undecided one.
    if (this.view.state.kind === "waiting" && !this.watchesBrowser()) {
      this.undecidedSince = null;
      return OPEN_RECHECK_MS;
    }
    this.undecidedSince ??= now;
    return now < deadline && now - this.undecidedSince < SLOW_RECHECK_AFTER_MS
      ? CONNECTOR_POLL_MS
      : SLOW_RECHECK_MS;
  }
  /**
   * Sentry asks for its second approval in the browser that gave the first, so
   * a read can bring news of it. One would take away the line of a failed press.
   */
  private watchesBrowser(): boolean {
    return (
      this.view.state.kind === "waiting" &&
      this.view.catalogueId === "sentry" &&
      this.view.line === null
    );
  }
  /**
   * Reads an open or undecided attempt again with no press until it changes:
   * every few seconds while it lasts, then for a while after its deadline.
   * Returns whether a read is due now.
   */
  private watch(): boolean {
    window.clearTimeout(this.recheck);
    this.recheck = undefined;
    const now = Date.now();
    const deadline = this.attempt?.expiresAtMs;
    const { kind } = this.view.state;
    if (
      (kind !== "pending" && kind !== "waiting") ||
      (kind === "waiting" &&
        this.view.catalogueId === "sentry" &&
        !this.watchesBrowser()) ||
      this.view.busy ||
      deadline === undefined ||
      now > deadline + EXPIRED_RECHECK_FOR_MS ||
      !this.live()
    ) {
      this.undecidedSince = null;
      return false;
    }
    const step = this.recheckStep(now, deadline);
    const expired = deadline + EXPIRED_RECHECK_MS;
    const due = now + step < deadline || now >= expired ? now + step : expired;
    if (due <= deadline + EXPIRED_RECHECK_FOR_MS)
      this.recheck = window.setTimeout(() => {
        if (!this.watch() || document.visibilityState !== "visible") return;
        this.refresh();
        // Let a return carrying our own receipt finish first. A still-open
        // attempt can also be overtaken by a connection on another page.
        if (this.stopReadingServices && this.statusRead)
          void this.statusRead.then(() => {
            if (
              this.live() &&
              this.stopReadingServices &&
              this.view.state.kind === "waiting" &&
              !this.view.busy &&
              document.visibilityState === "visible"
            )
              pollConnectorServices(
                this.app.client,
                this.environmentId,
                this.app.scope.userId,
                this.view.catalogueId === "teams"
                  ? teamsConnectionKey(
                      this.environmentId,
                      this.app.scope.userId,
                    )
                  : null,
              );
          });
      }, due - now);
    return true;
  }
  /** From submission on, only this return can settle the attempt. A status
   * read can also deliver its result after a restart or a lost response. */
  private takeOwnReturn(): void {
    this.stopReadingServices?.();
    this.stopReadingServices = undefined;
    this.view = { ...this.view, ownReturn: true };
  }

  /** Only a first connection can be satisfied by the service alone. Another
   * account, a bot's own app or a personal sign-in needs its own return. */
  private watchService(selection: Attempt["selection"]): void {
    this.stopReadingServices?.();
    this.stopReadingServices = undefined;
    const { catalogueId } = selection;
    const { origin } = this.subject;
    if (
      this.view.ownReturn ||
      catalogueId === null ||
      !firstConnection(origin, selection, this.view.bots)
    )
      return;
    const { client, scope } = this.app;
    const teamsKey = teamsConnectionKey(this.environmentId, scope.userId);
    if (
      origin.kind === "teams" &&
      client.getQueryData<TeamsConnection>(teamsKey)?.state === "connected"
    )
      return;

    const connected = (service: EnvironmentConnectorSummary | null) => {
      if (!this.live() || this.cancelling) return;
      const remember = () => {
        if (service)
          rememberConnection(this.key, service, this.app, this.cloud);
      };
      if (
        this.view.state.kind === "failed" ||
        this.view.state.kind === "rereading"
      ) {
        remember();
        this.remove();
      } else if (
        this.attempt?.selection === selection &&
        this.view.state.kind === "waiting" &&
        !this.view.busy
      ) {
        remember();
        this.finishFromRead();
      }
    };
    const stopList = onConnectorServicesRead(
      (client, environment, viewer, services) => {
        if (
          client !== this.app.client ||
          environment !== this.environmentId ||
          viewer !== this.app.scope.userId
        )
          return;
        const row = services.connectors.find(
          (service) => service.catalogueId === catalogueId,
        );
        if (row && connectorServiceConnection(row) === "connected")
          connected(row);
      },
    );
    // Teams' own apps have their own read under the services key.
    const cache = client.getQueryCache();
    const stopTeams =
      catalogueId === "teams"
        ? cache.subscribe((event) => {
            if (
              event.type !== "updated" ||
              event.action.type !== "success" ||
              event.action.manual
            )
              return;
            if (
              event.query === cache.find({ queryKey: teamsKey, exact: true }) &&
              client.getQueryData<TeamsConnection>(teamsKey)?.state ===
                "connected"
            )
              connected(null);
          })
        : undefined;
    this.stopReadingServices = () => {
      stopList();
      stopTeams?.();
    };
  }

  private retain(attempt: Attempt): void {
    forgetEndedAttempt(attempt.attemptId);
    if (this.attempt !== attempt)
      this.view = { ...this.view, ownReturn: false };
    this.attempt = attempt;
    if (!this.restored || firstConnectMarker(attempt, this.app.scope).matches())
      this.watchService(attempt.selection);
    window.clearTimeout(this.retirement);
    this.retirement = window.setTimeout(
      () => {
        if (this.attempt === attempt) this.remove();
      },
      Math.max(0, attempt.expiresAtMs + RETENTION_MS - Date.now()),
    );
  }
  private clearInherited(): void {
    if (!this.inherited) return;
    this.inherited = null;
    publish();
  }
  private forget(keepWatching: boolean): void {
    if (!keepWatching) {
      this.stopReadingServices?.();
      this.stopReadingServices = undefined;
    }
    window.clearTimeout(this.recheck);
    window.clearTimeout(this.retirement);
    this.retirement = undefined;
    const attempt = this.attempt;
    this.attempt = null;
    this.proof = null;
    this.inherited = null;
    this.claimingReceipt = null;
    this.approvedPlace = null;
    if (attempt && this.live()) {
      firstConnectMarker(attempt, this.app.scope).forget();
      const { store, scope, client } = this.app;
      void runConnectorOperation(client, async () => {
        await store.remove(scope, attempt.attemptId).catch(() => undefined);
      });
    }
  }
  private rememberEnded(attempt: Attempt, expiresAtMs: number): void {
    if (!this.live()) return;
    const deadline = Math.max(attempt.expiresAtMs, expiresAtMs);
    const ended = {
      key: this.key,
      live: () =>
        this.cloud.onOriginSignIn() && this.app.stillCurrent(this.cloud),
      again: () => this.beginAgain(),
    };
    rememberEndedAttempt(attempt.attemptId, deadline, ended);
    if (
      this.firstAttemptId !== null &&
      this.firstAttemptId !== attempt.attemptId
    ) {
      rememberEndedAttempt(this.firstAttemptId, deadline, ended);
    }
  }

  /**
   * A new attempt for the same connector, where none is under way. The page
   * that was pressed may be gone, so then the sign-in alone bounds it.
   */
  private beginAgain(): void {
    // The rows it starts from are being read again. It starts once they are.
    if (this.view.state.kind === "rereading") this.againOnceEnded = true;
    if (activeOwner(this.key)) return;
    const { app, cloud, press } = this;
    const session = () => app.stillCurrent(cloud);
    const live = press.lifetime();
    const next = new Connection(
      { ...this.subject, github: this.github },
      live
        ? press
        : {
            ...press,
            current: session,
            lifetime: session,
            read: null,
            refused: () => {},
            ended: press.bot === undefined ? undefined : press.ended,
          },
      app,
    );
    this.followers.forEach((follower) => next.follow(follower));
    void beginOwner(next, app, (owner) => owner.startFresh());
  }

  again(): void {
    if (this.view.state.kind === "failed") this.beginAgain();
  }

  /** Gives way to the new attempt the person asked for, if they did. */
  private gaveWay(): boolean {
    if (!this.againOnceEnded) return false;
    this.remove();
    this.beginAgain();
    return true;
  }

  /** Cancels this attempt on the server, then starts the same connector again. */
  restart(): void {
    if (!this.attempt || !this.prepared || this.cancelling) return;
    this.cancel();
    this.againOnceEnded = true;
  }

  /**
   * The page's Try again, for an attempt whose end this app hasn't read yet.
   * A page can send it only once, so it holds until a read answers.
   */
  startAgainIfEnded(): void {
    if (!this.attempt || this.cancelling) return;
    this.againOnceEnded = true;
    this.readEnd();
  }

  /** Reads whether the attempt a new one waits for is over, unless busy. */
  private readEnd(): void {
    if (this.againOnceEnded && !this.cancelling) this.refresh();
  }

  /** A list read can satisfy a plain Connect. It cannot authorize adding a
   * bot to whichever account someone else connected while we were waiting. */
  private finishFromRead(): boolean {
    if (this.view.bots.length > 0 || this.view.discord !== null) {
      this.fail("revision_conflict", null);
      return false;
    }
    this.end("connected", null);
    return true;
  }

  async startFresh(): Promise<void> {
    const epoch = ++this.epoch;
    const { cloud, environmentId } = this;
    const { origin } = this.subject;
    let target: ConnectorPress["target"] | null;
    try {
      target = await freshTarget({
        cloud,
        environmentId,
        origin,
        askers: this.github?.askers ?? [],
      });
    } catch (error) {
      await this.recoverStartError(error, false, null, epoch);
      return;
    }
    if (!this.live() || epoch !== this.epoch) return;
    if (target === null) {
      if (!this.finishFromRead()) return;
      await this.app.refresh(
        environmentId,
        "awaited",
        this.github !== null,
        false,
      );
      return;
    }
    await this.start(target, false);
  }
  follow(press: Follower): void {
    // An attempt that already failed and is only rereading takes no new press.
    if (this.view.state.kind === "rereading") return;
    const { bot } = press;
    if (bot === undefined) {
      this.followers.push(press);
      return;
    }
    const { bots } = this.view;
    if (bots.some((waiting) => sameConnectorBot(waiting, bot))) {
      // A bot goes on once, however often it was pressed for.
      this.followers.push({
        ...press,
        ended: undefined,
        approvedInstall: undefined,
      });
      return;
    }
    this.followers.push(press);
    // A bot following a Settings press now needs this very return too.
    this.stopReadingServices?.();
    this.stopReadingServices = undefined;
    if (this.attempt) firstConnectMarker(this.attempt, this.app.scope).forget();
    this.view = { ...this.view, bots: [...bots, bot] };
    publish();
  }
  /** Over, with nothing for its row to say: only its presses are told. */
  private end(how: ReturnEnd, approvedInstallKey: string | null): void {
    // Whoever cancelled doesn't go on, even where the approval came first.
    const told = this.cancelling ? "cancelled" : how;
    this.remove();
    for (const press of [this.press, ...this.followers]) {
      if (
        press.bot !== undefined &&
        told === "connected" &&
        approvedInstallKey !== null
      )
        press.approvedInstall?.(approvedInstallKey);
      if (press.bot !== undefined || press.lifetime())
        press.ended?.(told, this.cancelling);
    }
  }
  /** Tells every press whose page is still there why the attempt failed. */
  private tellRefused(code: string, serverId: string | null): void {
    for (const press of [this.press, ...this.followers])
      if (press.lifetime()) press.refused(code, serverId, this.view);
  }
  remove(): void {
    if (owners.get(this.key) !== this) return;
    this.forget(false);
    this.firstAttemptId = null;
    this.queuedReceipt = null;
    owners.delete(this.key);
    this.gone.resolve();
    publish();
  }
  private fail(
    refusal: string | ConnectorFailure,
    serverId: string | null,
  ): void {
    if (!this.live()) return;
    const failure =
      typeof refusal === "string"
        ? { code: refusal, reason: null, approvalUrl: null }
        : refusal;
    const { code } = failure;
    const { attempt } = this;
    const teams = attempt?.provider === "teams";
    if (attempt) this.rememberEnded(attempt, attempt.expiresAtMs);
    if (this.gaveWay()) return;
    // Keep an outside connection watcher only if no return took over.
    this.forget(true);
    this.queuedReceipt = null;
    let line: string;
    if (this.github) line = githubRefusalLine(code, failure, this.boundLogin);
    else if (code === "connector_app_update_required")
      line = `Update Traycer to connect ${this.press.name}.`;
    else if (teams) line = teamsRefusalLine(failure);
    else line = connectRefusalLine(code);
    this.view = {
      ...this.view,
      failure: {
        ...failure,
        accountLogin: failure.accountLogin ?? this.boundLogin ?? undefined,
      },
    };
    const read = this.press.read;
    const retire = async () => {
      if (!read) return;
      // Inactive reads are not refetched. Only a denial revokes their cached access.
      if (!read.query.isActive() && !isAccessDenial(code)) return;
      await retireUnreplacedConnectorRead(read);
    };
    if (code !== "revision_conflict" && code !== "connector_not_ready") {
      this.update({ kind: "failed" }, null, line);
      this.tellRefused(code, serverId);
      void this.app
        .refresh(this.environmentId, this.botsReread, false, false)
        .then(retire);
      return;
    }
    // "Try again" shows only once the rows it points at are current.
    const epoch = ++this.epoch;
    this.update({ kind: "rereading" }, "checking", null);
    void this.app
      .refresh(this.environmentId, this.botsReread, false, true)
      .catch(() => undefined)
      .then(async () => {
        if (!this.live() || epoch !== this.epoch || this.gaveWay()) return;
        this.update({ kind: "failed" }, null, line);
        this.tellRefused(code, serverId);
        await retire();
      })
      .catch(() => undefined);
  }
  private async admitGithub(target: GithubTarget, current: () => boolean) {
    const { environmentId, cloud } = this;
    // A changed selection can refuse the press before a draft exists.
    // The failure's own reread must still be able to retire that line.
    this.watchService(githubSelection(target.row, target.row, target.trip));
    const fresh = await readService(cloud, environmentId, "github");
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    const { trip } = target;
    const selection = githubSelection(target.row, fresh, trip);
    this.boundLogin =
      trip.accountLogin ??
      target.row.github.accounts.find(({ linkId }) => linkId === trip.linkId)
        ?.accountLogin ??
      null;
    const admission = await requireConnectorReturnCapability(
      cloud,
      environmentId,
      "github",
      true,
      "github",
    ).catch(refuseCapability);
    return { admission, selection };
  }

  private async admitTeams(
    { approval, botAddress }: TeamsTarget,
    current: () => boolean,
  ) {
    const { environmentId, cloud } = this;
    const admission = await requireConnectorReturnCapability(
      cloud,
      environmentId,
      "teams",
      false,
      "teams",
    ).catch(refuseCapability);
    if (!admission.teamsOwnApps)
      throw new SetupRefusal("connector_return_unavailable", null);
    const row = await readService(cloud, environmentId, "teams");
    if (!current() || row === undefined)
      throw new SetupRefusal("revision_conflict", null);
    return {
      admission,
      selection: {
        ...selectedPart(row, false),
        teamsApproval: approval,
        ...(botAddress === null ? {} : { botAddress }),
      },
    };
  }

  private async admitStart(
    target: ConnectorPress["target"],
    current: () => boolean,
  ): Promise<{
    admission: ConnectorReturnAdmission;
    selection: ConnectorReturnSelection;
  } | null> {
    const { environmentId, cloud } = this;
    if (target.kind === "github") return this.admitGithub(target, current);
    if (target.kind === "teams") return this.admitTeams(target, current);
    if (target.kind === "custom") {
      const { servers } = await listConfigurationMcpServers(
        cloud,
        environmentId,
      );
      requireCustomServer(servers, target, current);
    }
    const row = target.kind === "service" ? target.row : null;
    const step = targetConnectStep(row, startsAgain(target));
    if (step?.kind === "done") {
      this.finishFromRead();
      return null;
    }
    if (step?.kind === "unavailable")
      throw new SetupRefusal("connector_not_ready", null);
    if (row) {
      const read = await readService(cloud, environmentId, row.catalogueId);
      requireCurrentOffer(row, read, current);
    }
    const admission = await requireConnectorReturnCapability(
      cloud,
      environmentId,
      step?.kind === "start" ? step.provider : "mcp",
      false,
      row?.catalogueId ?? null,
    ).catch(refuseCapability);
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    const selection = await selectStart(target, admission, current);
    return { admission, selection };
  }

  private async prepareStart(input: {
    readonly admission: ConnectorReturnAdmission;
    readonly selection: ConnectorReturnSelection;
    readonly current: () => boolean;
  }): Promise<{ attempt: Attempt; expiresAtMs: number }> {
    const { admission, selection, current } = input;
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    const { provider, environmentId } = admission;
    const verifier = generateCodeVerifier();
    const attemptId = crypto.randomUUID();
    const challenge = await deriveCodeChallenge(verifier);
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    // Older apps refuse their whole saved list over a field they don't know.
    const {
      continueTo,
      github: _trip,
      discord: _discordBot,
      teamsApproval: _approval,
      botAddress: _bot,
      ...saved
    } = selection;
    this.askedForEvents =
      continueTo !== undefined || selection.part === "events";
    const attempt: Attempt = {
      environmentId,
      provider,
      attemptId,
      verifier,
      selection: saved,
      ...(this.view.discord && { forBot: this.view.discord.bot }),
      phaseId: null,
      expiresAtMs: Date.now() + 60_000,
      copies: 0,
    };
    this.retain(attempt);
    if (this.stopReadingServices)
      firstConnectMarker(attempt, this.app.scope).remember();
    await this.app.store.save(this.app.scope, { ...attempt });
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    publish();
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    const prepare = (asked: ConnectorReturnSelection) =>
      prepareConnectorReturn(admission, {
        attemptId,
        challenge,
        scheme: this.app.scheme,
        purpose: PURPOSES[selection.part],
        selection: asked,
      });
    const draft = await prepare(selection).catch((error: unknown) => {
      if (
        continueTo === undefined ||
        refusalCode(error) !== "connector_return_invalid" ||
        !current()
      )
        throw error;
      // During a deploy, an older server can refuse the field another offered.
      this.askedForEvents = false;
      return prepare(saved);
    });
    return { attempt, expiresAtMs: draft.expiresAtMs };
  }

  async start(
    target: ConnectorPress["target"],
    initial: boolean,
  ): Promise<void> {
    const epoch = ++this.epoch;
    const owned = () => this.live() && epoch === this.epoch;
    const current = () =>
      owned() && this.press.lifetime() && (!initial || this.press.current());
    let selection: ConnectorReturnSelection | null = null;
    let starting = false;
    try {
      if (!current()) {
        this.remove();
        return;
      }
      const admitted = await this.admitStart(target, current);
      if (!admitted) return;
      const { admission } = admitted;
      selection = admitted.selection;
      const { attempt, expiresAtMs } = await this.prepareStart({
        admission,
        selection,
        current,
      });
      if (!owned()) {
        await this.dropDraft(attempt);
        return;
      }
      this.prepared = true;
      if (!current() || expiresAtMs <= Date.now()) {
        this.withdraw(
          current() ? "connector_state_expired" : "revision_conflict",
        );
        return;
      }
      starting = true;
      const answer = await startConnectorReturn(admission, {
        attemptId: attempt.attemptId,
        verifier: attempt.verifier,
        ...this.startedFor(admission),
      });
      if (!owned()) return;
      if (!current() && answer.result.kind === "authorize") {
        this.withdraw("revision_conflict");
        return;
      }
      await this.accept(attempt, answer, "start");
      this.refreshStarted(attempt, epoch, nonFinalReturnResult(answer.result));
    } catch (error) {
      // A closed page gets no line for a start that never went out. A denial is still recorded.
      if (
        !starting &&
        owned() &&
        !this.press.lifetime() &&
        !isAccessDenial(refusalCode(error))
      )
        this.remove();
      else await this.recoverStartError(error, starting, selection, epoch);
    }
  }

  /** Names the bot to a server that can put it on by itself. */
  private startedFor(
    admission: ConnectorReturnAdmission,
  ): Pick<ConnectorReturnStartBody, "forBot"> {
    return admission.startsForBot ? { forBot: this.view.bots.at(0) } : {};
  }

  /** Ends on the server what was cancelled here before it had answered. */
  private async dropDraft(attempt: Attempt): Promise<void> {
    if (!this.app.stillCurrent(this.cloud)) return;
    await cancelConnectorReturn(this.cloud, attempt, {
      verifier: attempt.verifier,
    }).catch(() => undefined);
  }

  private refreshStarted(
    attempt: Attempt,
    epoch: number,
    allow: boolean,
  ): void {
    if (
      !allow ||
      this.github !== null ||
      !this.live() ||
      epoch !== this.epoch ||
      this.attempt !== attempt ||
      this.cancelling ||
      this.view.state.kind === "failed"
    ) {
      return;
    }
    void this.app
      .refresh(this.environmentId, "none", false, false)
      .catch(() => undefined);
  }

  private async recoverStartError(
    error: unknown,
    starting: boolean,
    selection: ConnectorReturnSelection | null,
    epoch: number,
  ): Promise<void> {
    if (!this.live() || epoch !== this.epoch) return;
    const lost = this.attempt;
    if (starting && lost && !(error instanceof ConnectorReturnRefusal)) {
      await this.reconcile(lost);
      this.refreshStarted(lost, epoch, true);
      return;
    }
    const { failure, serverId } = startFailure(error, selection);
    this.fail(failure, serverId);
  }

  private eventsContinuation(
    selection: ConnectorReturnSelection,
    row: EnvironmentConnectorSummary | undefined,
  ): EnvironmentConnectorSummary | undefined {
    if (
      !this.restored &&
      !this.cancelling &&
      !this.cancelOnly &&
      // A trip that asked for both and brought one back was refused the other.
      !(this.launched && this.askedForEvents) &&
      selection.part === "tools" &&
      selection.offer.events === "disconnected" &&
      row?.events?.status === "disconnected" &&
      wantsSharedConnection(row) &&
      this.press.lifetime() &&
      sameActionSnapshot(
        { ...selection.actionSnapshot, tools: null },
        { ...row.actionSnapshot, tools: null },
      )
    )
      return row;
    return undefined;
  }

  /** Claims the second approval of the same trip. The browser stays closed. */
  private async adoptNext(
    first: Attempt,
    next: NextAttempt | undefined,
  ): Promise<boolean> {
    const { proof } = this;
    if (
      !next ||
      !proof ||
      this.cancelling ||
      next.selection.catalogueId !== first.selection.catalogueId
    )
      return false;
    const attempt: Attempt = { ...first, ...next, phaseId: null, copies: 0 };
    const firstConnect = firstConnectMarker(first, this.app.scope).matches();
    this.forget(false);
    this.queuedReceipt = null;
    if (firstConnect) firstConnectMarker(attempt, this.app.scope).remember();
    this.retain(attempt);
    this.firstAttemptId ??= first.attemptId;
    this.inherited = {
      proof,
      firstAttemptId: first.attemptId,
      sent: false,
    };
    this.askedForEvents = false;
    this.epoch++;
    this.view = { ...this.view, phase: ++sequence };
    this.update({ kind: "pending" }, "connecting", null);
    // The status read names the phase, then `drainReceipt` sends the proof.
    await this.reconcile(attempt);
    return true;
  }

  /** A typed code is previewed for each approval before it can claim it. */
  private claimCode(code: string): void {
    const previewing = this.preview(
      code,
      () => true,
      (result) => {
        if (result.kind !== "verified") {
          if (result.kind === "wrong_code") this.clearInherited();
          this.update(this.view.state, null, result.line);
          return;
        }
        this.view = {
          ...this.view,
          busy: false,
          doing: null,
          workspace: result.label,
        };
        this.submit({ kind: "code", code });
      },
    );
    // Another press would start a new claim and drop this one.
    if (previewing !== null) this.update(this.view.state, "connecting", null);
  }

  private async verifyGithub(
    attempt: Attempt,
    { githubLink }: Extract<ConnectorReturnResult, { kind: "connected" }>,
  ): Promise<void> {
    const epoch = this.epoch;
    const current = () =>
      this.live() && this.attempt === attempt && epoch === this.epoch;
    const row = await readService(this.cloud, this.environmentId, "github");
    if (!current()) return;
    const choice: GithubChoice | null = githubLink && {
      kind: "connected",
      ...githubLink,
    };
    if (
      !row ||
      !("github" in row) ||
      choice === null ||
      !githubChoiceMatches(row, choice)
    ) {
      this.fail("revision_conflict", null);
      return;
    }
    await this.app.refresh(this.environmentId, "awaited", true, false);
    if (!current()) return;
    const told = !this.cancelling || this.givesWay;
    const askers = told ? (this.github?.askers ?? []) : [];
    this.accountConnected = true;
    this.remove();
    for (const tell of askers) tell(choice);
  }

  /** The person's GitHub user is known now, and they pick an account next. */
  private async signedIn(attempt: Attempt, expiresAtMs: number): Promise<void> {
    const { app, cloud, environmentId } = this;
    const cancelled = this.cancelling;
    const askers = this.github?.askers ?? [];
    this.rememberEnded(attempt, expiresAtMs);
    this.remove();
    if (!cancelled) app.openGithubAccounts(environmentId, cloud, askers);
    await app.refresh(environmentId, "none", true, false);
  }

  private async connected(
    attempt: Attempt,
    result: Extract<ConnectorReturnResult, { kind: "connected" }>,
  ): Promise<void> {
    const { cloud, environmentId } = this;
    const { selection } = attempt;
    const committed = result.actionSnapshot;
    const epoch = this.epoch;
    const current = () =>
      this.live() && this.attempt === attempt && epoch === this.epoch;
    let row: EnvironmentConnectorSummary | undefined;
    // Bots' own Teams apps connect without the install the list's row shows.
    const ownApps =
      selection.catalogueId === "teams" && committed.install === null;
    if (selection.catalogueId !== null && !ownApps) {
      row = await readService(cloud, environmentId, selection.catalogueId);
      if (!current()) return;
      if (!matchesCommittedService(selection, committed, row)) {
        this.fail("revision_conflict", null);
        return;
      }
    }
    if (selection.part !== "events") {
      if (
        !committed.tools ||
        (selection.serverId !== null &&
          selection.serverId !== committed.tools.serverId)
      ) {
        this.fail("revision_conflict", null);
        return;
      }
      const { servers } = await listConfigurationMcpServers(
        cloud,
        environmentId,
      );
      if (!current()) return;
      if (!matchesCommittedServer(servers, committed.tools)) {
        this.fail("revision_conflict", null);
        return;
      }
      this.app.handOver(environmentId);
    }
    const approvedInstallKey = approvedBotInstall(selection, committed);
    await this.app.refresh(
      environmentId,
      this.botsOnceConnected(),
      false,
      false,
    );
    if (!current()) return;
    if (await this.adoptNext(attempt, result.next)) return;
    const continuation = this.eventsContinuation(selection, row);
    if (continuation) {
      const next = unifiedConnectStep(continuation);
      if (next.kind === "start") {
        this.firstAttemptId = null;
        this.forget(false);
        this.queuedReceipt = null;
        this.prepared = false;
        this.second = true;
        this.update({ kind: "starting" }, "opening", null);
        await this.start({ kind: "service", row: continuation }, false);
        return;
      }
    }
    this.end("connected", approvedInstallKey);
  }

  /** What is read of the bots before a finished connection ends its attempt. */
  private botsOnceConnected(): BotsReread {
    return this.rowNeedsBots ||
      [this.press, ...this.followers].some((press) => press.needsBots)
      ? "awaited"
      : "started";
  }

  /** The list's own row says who has to approve, so it is read before this ends. */
  private async handToWaitingRow(attempt: Attempt): Promise<void> {
    if (this.github !== null) {
      this.end("awaiting_approval", null);
      await this.app.refresh(this.environmentId, this.botsReread, false, false);
      return;
    }
    const epoch = this.epoch;
    this.update({ kind: "pending" }, "checking", null);
    await this.app.refresh(this.environmentId, this.botsReread, false, false);
    if (this.live() && epoch === this.epoch && this.attempt === attempt)
      this.end("awaiting_approval", null);
  }

  private recoverCancellation(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
  ): "stop" | "continue" {
    // Only a live status can tell that a cancel didn't end the attempt.
    if (source === "status" && stillOpen(envelope)) {
      this.cancelOnly ||= this.cancelling;
      this.cancelling = false;
      if (this.cancelOnly) {
        this.againOnceEnded = false;
        this.update({ kind: "cancel-retry" }, null, null);
        return "stop";
      }
      // A launch whose answer was lost must never be replayed.
      if (
        envelope.result.kind === "waiting" &&
        attempt.phaseId === null &&
        this.inherited === null
      ) {
        this.withdraw("invalid");
        return "stop";
      }
    }
    return "continue";
  }

  private adoptPhase(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
  ) {
    const { result, phaseId, expiresAtMs } = envelope;
    // After a restart, status may be the first we hear of our own return.
    // Expiry alone says nothing about whether the person came back.
    if (
      result.kind === "connected" ||
      (source === "status" && bringsBack(result))
    )
      this.takeOwnReturn();
    const samePhase = attempt.phaseId === phaseId;
    if (!samePhase) {
      // A browser that went on to its next approval takes no code field from
      // the person who has it open.
      if (result.kind !== "waiting" || !this.standsWaiting(expiresAtMs))
        this.view = { ...this.view, phase: ++sequence };
      attempt.phaseId = phaseId;
    }
    const deadlineMoved = attempt.expiresAtMs !== expiresAtMs;
    attempt.expiresAtMs = expiresAtMs;
    if (deadlineMoved) this.retain(attempt);
    if (
      (typeof source === "object" || source === "open") &&
      result.kind === "authorize"
    )
      attempt.copies++;
    const save =
      !this.cancelling &&
      (!samePhase || deadlineMoved) &&
      nonFinalReturnResult(result);
    return { samePhase, save };
  }

  private launchFailure(source: ReturnSource, error: unknown): string {
    if (typeof source === "object")
      return this.github ? GITHUB_CONNECT_COPY.failed : CONNECT_FAILED;
    if (error instanceof LinkNeedsClickError) return BROWSER_NEEDS_CLICK;
    return this.github ? GITHUB_CONNECT_COPY.browserFailed : BROWSER_FAILED;
  }

  private async authorize(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    launchNonce: string,
    source: ReturnSource,
  ): Promise<void> {
    const { expiresAtMs, phaseId } = envelope;
    if (expiresAtMs <= Date.now()) {
      this.withdraw("connector_state_expired");
      return;
    }
    const epoch = this.epoch;
    const owned = () =>
      this.live() &&
      this.epoch === epoch &&
      this.attempt === attempt &&
      !this.cancelling &&
      attempt.phaseId === phaseId;
    const current = () =>
      owned() && (source !== "start" || this.press.lifetime());
    if (!current()) {
      if (owned()) this.cancel();
      return;
    }

    this.launched = true;
    this.back = false;
    const copying = typeof source === "object";
    if (!copying) this.browserFailed = false;
    this.update(
      { kind: "waiting", copied: false },
      copying ? "copying" : "opening",
      null,
    );
    try {
      if (copying) {
        source.resolve(launchNonce);
        if (!(await source.written)) throw new Error(CONNECT_FAILED);
      } else if (!(await this.app.openLaunch(launchNonce, current))) {
        if (owned()) this.cancel();
        return;
      }
      if (owned()) {
        this.browserFailed = false;
        this.update({ kind: "waiting", copied: copying }, null, null);
      }
    } catch (error) {
      if (owned()) {
        this.browserFailed ||= !copying;
        this.update(
          { kind: "waiting", copied: false },
          null,
          this.launchFailure(source, error),
        );
      }
    }
    this.drainReceipt();
  }

  /** Whether the person sees a wait that is still on, with nothing under way. */
  private standsWaiting(expiresAtMs: number): boolean {
    return (
      this.view.state.kind === "waiting" &&
      !this.view.busy &&
      expiresAtMs > Date.now()
    );
  }

  private showWaiting(samePhase: boolean, expiresAtMs: number): void {
    if (this.cancelling || expiresAtMs <= Date.now()) {
      this.update({ kind: "pending" }, null, null);
      return;
    }
    const { state, busy, exhausted } = this.view;
    // A browser that went on to its next approval changes nothing here.
    const shown = state.kind === "waiting" && (samePhase || !busy);
    // A read that finds the same step open, with nothing new approved, leaves
    // what the row says of it.
    if (shown && !busy && this.approvedPlace === this.view.approvedPlace)
      this.watch();
    else
      this.update(
        { kind: "waiting", copied: shown && state.copied },
        null,
        exhausted ? EXHAUSTED : null,
      );
    this.drainReceipt();
  }

  private async accept(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
  ): Promise<void> {
    if (!this.live() || this.attempt !== attempt) return;
    if (this.recoverCancellation(attempt, envelope, source) === "stop") return;
    const { samePhase, save } = this.adoptPhase(attempt, envelope, source);
    if (save) {
      const epoch = this.epoch;
      await this.app.store.save(this.app.scope, { ...attempt });
      if (!this.live() || epoch !== this.epoch || this.attempt !== attempt)
        return;
    }
    const { result } = envelope;
    if (source !== "start" && bringsBack(result)) this.tellReturn();
    if (this.github && result.kind === "connected") {
      this.update({ kind: "pending" }, "connecting", null);
      await this.verifyGithub(attempt, result);
      return;
    }
    if (result.kind === "linked" && attempt.selection.part === "person") {
      this.end("connected", null);
      await this.app.refresh(
        this.environmentId,
        "awaited",
        attempt.provider === "github",
        false,
      );
      return;
    }
    if (result.kind === "cancelled" && this.withdrawn !== null) {
      this.fail(this.withdrawn, null);
      return;
    }
    await this.applyResult(attempt, envelope, source, samePhase);
  }

  /** Tells once for each time the browser opened that the person is back. */
  private tellReturn(): void {
    if (this.github === null || this.cancelling || this.back) return;
    this.back = true;
    this.app.githubReturned(this.environmentId, this.cloud);
  }

  /**
   * GitHub's row asks. The person has just come back for the answer, also when
   * a status read is what brings the question.
   */
  private askToSwitch(
    question: Extract<ConnectorReturnResult, { kind: "github-switch" }>,
    show: boolean,
  ): void {
    this.queuedReceipt = null;
    this.update(question, null, null);
    if (show) this.app.showGithub(this.environmentId);
  }

  private async applyResult(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
    samePhase: boolean,
  ): Promise<void> {
    const { result } = envelope;
    const asked = this.askedToSwitch;
    this.askedToSwitch = result.kind === "github-switch" ? attempt : null;
    switch (result.kind) {
      case "github-switch":
        this.askToSwitch(result, source === "claim" || asked !== attempt);
        return;
      case "github-accounts":
        await this.signedIn(attempt, envelope.expiresAtMs);
        return;
      case "connected":
        this.update({ kind: "pending" }, "connecting", null);
        await this.connected(attempt, result);
        return;
      case "refused":
        this.fail(
          { ...result, approvalUrl: result.approvalUrl ?? null },
          attempt.selection.serverId,
        );
        return;
      case "cancelled":
        this.rememberEnded(attempt, envelope.expiresAtMs);
        if (this.gaveWay()) return;
        this.end("cancelled", null);
        await this.app.refresh(
          this.environmentId,
          this.botsReread,
          false,
          false,
        );
        return;
      case "awaiting_approval":
        await this.handToWaitingRow(attempt);
        return;
      case "choose-site":
        this.update({ kind: "sites", sites: result.sites }, null, null);
        return;
      case "authorize":
        await this.authorize(attempt, envelope, result.launchNonce, source);
        return;
      case "waiting":
        this.approvedPlace = result.workspaceLabel ?? null;
        this.showWaiting(samePhase, envelope.expiresAtMs);
        return;
      case "pending":
        break;
      default:
        this.fail("connector_not_ready", null);
        return;
    }
    this.update({ kind: "pending" }, null, null);
  }

  async restore(attempt: Attempt): Promise<void> {
    this.restored = true;
    this.prepared = true;
    this.retain(attempt);
    this.update({ kind: "pending" }, "checking", null);
    await this.reconcile(attempt);
  }
  private async reconcile(attempt: Attempt): Promise<void> {
    const epoch = this.epoch;
    if (this.checking === epoch || !this.live()) return;
    this.checking = epoch;
    try {
      const answer = await readConnectorReturnStatus(this.cloud, attempt, {
        verifier: attempt.verifier,
      });
      if (this.live() && this.attempt === attempt && epoch === this.epoch)
        await this.accept(attempt, answer, "status");
      // An open attempt has no end for a queued Try again to wait for.
      if (epoch === this.epoch && stillOpen(answer))
        this.againOnceEnded = false;
    } catch (error) {
      if (this.live() && epoch === this.epoch && this.attempt === attempt)
        this.readFailed(error, attempt.expiresAtMs);
    } finally {
      if (this.checking === epoch) {
        this.checking = null;
        this.resend = false;
      }
    }
  }
  private readFailed(error: unknown, expiresAtMs: number): void {
    if (
      error instanceof ConnectorReturnRefusal &&
      [
        "connector_callback_forbidden",
        "connector_app_update_required",
        "github_connect_required",
      ].includes(error.code)
    )
      this.fail(error.code, null);
    // The next read of a watched browser trip makes up for a lost one.
    else if (this.watchesBrowser()) this.update(this.view.state, null, null);
    else if (this.standsWaiting(expiresAtMs) && !this.againOnceEnded)
      // A lost read says nothing of the open step, so it still stands.
      this.watch();
    else this.update({ kind: "pending" }, null, null);
  }

  /** The person's own Refresh. An automatic read never sends a claim again. */
  retry(): void {
    this.resend = true;
    this.refresh();
  }

  refresh(): void {
    const attempt = this.attempt;
    if (
      !attempt ||
      this.view.busy ||
      !this.live() ||
      this.checking === this.epoch ||
      this.previewing === this.epoch
    )
      return;
    const epoch = this.epoch;
    const read = runConnectorOperation(this.app.client, async () => {
      if (epoch === this.epoch && this.attempt === attempt)
        await this.reconcile(attempt);
    }).finally(() => {
      if (this.statusRead === read) this.statusRead = null;
    });
    this.statusRead = read;
  }

  /**
   * The person is back from GitHub. This trip where the list opens over it:
   * the first time, and while a read of it still has no answer of GitHub's.
   */
  async backToList(): Promise<ReturnView | null> {
    if (!this.listReturns) return null;
    this.listReturns = false;
    if (this.statusRead === null) this.refresh();
    await this.statusRead;
    const { state, busy } = this.view;
    return this.live() && state.kind === "waiting" && !busy ? this.view : null;
  }

  /**
   * Ends this trip for a press that takes its place. False when GitHub was
   * faster and connected its account, or when the trip couldn't be ended.
   */
  async giveWay(): Promise<boolean> {
    this.givesWay = true;
    // The press doesn't wait for what is read again once the trip is over.
    await Promise.race([this.cancelAttempt(), this.gone.promise]);
    if (this.view.state.kind === "failed") this.remove();
    return owners.get(this.key) !== this && !this.accountConnected;
  }

  cancel(): void {
    void this.cancelAndWait();
  }

  /** The person's own cancel: nobody waits for the account any more. */
  cancelAndWait(): Promise<boolean> {
    this.givesWay = false;
    return this.cancelAttempt();
  }

  private cancelAttempt(): Promise<boolean> {
    if (!this.live() || this.view.state.kind === "rereading")
      return Promise.resolve(false);
    if (this.cancelling)
      return (
        this.cancellingRun ?? Promise.resolve(owners.get(this.key) !== this)
      );
    const attempt = this.attempt;
    this.withdrawn = null;
    this.againOnceEnded = false;
    this.cancelling = true;
    this.claimingReceipt = null;
    this.proof = null;
    this.inherited = null;
    this.epoch++;
    this.queuedReceipt = null;
    if (!attempt || !this.prepared) {
      this.end("cancelled", null);
      return Promise.resolve(true);
    }
    this.update({ kind: "pending" }, "cancelling", null);
    const run = runConnectorOperation(this.app.client, async () => {
      if (!this.live() || this.attempt !== attempt) return;
      try {
        const answer = await cancelConnectorReturn(this.cloud, attempt, {
          verifier: attempt.verifier,
        });
        await this.accept(attempt, answer, "cancel");
      } catch {
        await this.reconcile(attempt);
      }
    })
      .then(() => owners.get(this.key) !== this)
      .finally(() => {
        if (this.cancellingRun === run) this.cancellingRun = null;
      });
    this.cancellingRun = run;
    return run;
  }

  /** Cancels on the server, then says why. A closed page or card is told nothing. */
  private withdraw(code: string): void {
    const explain = !this.cancelling && this.press.lifetime();
    this.cancel();
    if (explain) this.withdrawn = code;
  }

  private drainReceipt(): void {
    const { inherited } = this;
    if (inherited && (!inherited.sent || this.resend)) {
      const { proof } = inherited;
      this.inherited = { ...inherited, sent: true };
      this.resend = false;
      this.queuedReceipt = null;
      if (proof.kind === "code") this.claimCode(proof.code);
      else this.submit(proof);
      return;
    }
    const receipt = this.queuedReceipt;
    this.queuedReceipt = null;
    if (receipt !== null) this.deliver(receipt);
  }
  deliver(receipt: string): void {
    // GitHub's answer brings the person back too, also when its claim is lost.
    this.listReturns = false;
    if (
      this.cancelling ||
      this.claimingReceipt === receipt ||
      this.view.state.kind === "rereading"
    )
      return;
    if (this.view.state.kind === "pending") {
      this.queuedReceipt ??= receipt;
      this.refresh();
      return;
    }
    if (this.view.busy) {
      this.queuedReceipt ??= receipt;
      return;
    }
    this.submit({ kind: "receipt", receipt });
  }

  preview(
    code: string,
    current: () => boolean,
    report: (result: ConnectorPreview) => void,
  ): number | null {
    const attempt = this.attempt;
    const phaseId = attempt?.phaseId;
    if (
      !attempt ||
      !phaseId ||
      this.view.state.kind !== "waiting" ||
      this.view.busy ||
      this.view.exhausted
    )
      return null;
    if (attempt.expiresAtMs <= Date.now()) {
      this.refresh();
      return null;
    }
    const epoch = ++this.epoch;
    this.previewing = epoch;
    const live = () =>
      current() &&
      this.live() &&
      this.attempt === attempt &&
      epoch === this.epoch &&
      this.view.state.kind === "waiting";
    void runConnectorOperation(this.app.client, async () => {
      try {
        if (!live()) return;
        // The browser can advance without focusing the app. Bind the typed
        // proof to the phase the authenticated read actually observed.
        const status = await readConnectorReturnStatus(this.cloud, attempt, {
          verifier: attempt.verifier,
        });
        if (!live()) return;
        if (
          status.result.kind !== "waiting" ||
          status.expiresAtMs <= Date.now()
        ) {
          await this.accept(attempt, status, "status");
          return;
        }
        if (
          status.phaseId !== attempt.phaseId ||
          status.expiresAtMs !== attempt.expiresAtMs
        ) {
          const record = {
            ...attempt,
            phaseId: status.phaseId,
            expiresAtMs: status.expiresAtMs,
          };
          await this.app.store.save(this.app.scope, record);
          if (!live()) return;
          attempt.phaseId = record.phaseId;
          attempt.expiresAtMs = record.expiresAtMs;
          this.retain(attempt);
        }
        const answer = await previewConnectorReturn(this.cloud, attempt, {
          verifier: attempt.verifier,
          phaseId: status.phaseId,
          code,
        });
        if (!live()) return;
        if (answer.result.kind === "preview") {
          report({ kind: "verified", label: answer.result.workspaceLabel });
        } else {
          await this.accept(attempt, answer, "preview");
        }
      } catch (error) {
        if (!live()) return;
        this.previewFailed(error, report);
      } finally {
        if (this.previewing === epoch) {
          this.previewing = null;
          this.readEnd();
        }
      }
    });
    return epoch;
  }

  private previewFailed(
    error: unknown,
    report: (result: ConnectorPreview) => void,
  ): void {
    if (
      error instanceof ConnectorReturnRefusal &&
      error.reason === "code_exhausted"
    ) {
      this.exhaust();
      return;
    }
    if (
      error instanceof ConnectorReturnRefusal &&
      error.reason === "wrong_code"
    )
      report({ kind: "wrong_code", line: wrongCodeLine(this.view.github) });
    else
      report({
        kind: "error",
        line: this.github
          ? githubRefusalLine(refusalCode(error), {}, null)
          : connectRefusalLine(refusalCode(error)),
      });
  }

  previewDeadline(epoch: number): number | null {
    const attempt = this.attempt;
    return this.epoch === epoch &&
      attempt &&
      this.view.state.kind === "waiting" &&
      !this.view.busy &&
      !this.view.exhausted &&
      attempt.expiresAtMs > Date.now()
      ? attempt.expiresAtMs
      : null;
  }

  private exhaust(): void {
    this.proof = null;
    this.inherited = null;
    this.view = { ...this.view, exhausted: true };
    this.update({ kind: "waiting", copied: false }, null, EXHAUSTED);
  }

  private dispatchClaim(
    attempt: Attempt,
    phaseId: string,
    action: Claim,
  ): Promise<ConnectorReturnEnvelope> {
    const { verifier } = attempt;
    switch (action.kind) {
      case "copy":
      case "open":
        return relaunchConnectorReturn(this.cloud, attempt, {
          verifier,
          phaseId,
        });
      case "jira":
      case "github-switch":
        return chooseConnectorReturn(this.cloud, attempt, {
          verifier,
          phaseId,
          choice: action,
        });
      case "code":
      case "receipt":
        return redeemConnectorReturn(this.cloud, attempt, {
          verifier,
          proof: action.kind === "code" ? { ...action, phaseId } : action,
        });
    }
  }

  /** Whether the refusal of a new launch link has been explained. The attempt lives on. */
  private async relaunchRefused(
    attempt: Attempt,
    state: State,
    code: string,
  ): Promise<boolean> {
    if (code === "connector_return_limited") {
      this.update(
        state,
        null,
        connectRefusalLine("connector_return_unavailable"),
      );
      return true;
    }
    if (code !== "revision_conflict") return false;
    const epoch = this.epoch;
    await this.reconcile(attempt);
    if (epoch === this.epoch && this.view.state.kind === "waiting")
      this.update(this.view.state, null, COPY_REFUSED);
    return true;
  }

  /** Whether the refusal says how the attempt stands. Else only a read can. */
  private async claimRefused(
    attempt: Attempt,
    state: State,
    action: Claim,
    refusal: ConnectorReturnRefusal,
  ): Promise<boolean> {
    if (END_CODES.has(refusal.code)) {
      this.fail(refusal.code, null);
      return true;
    }
    if (refusal.reason === "code_exhausted") {
      this.exhaust();
      return true;
    }
    if (refusal.reason === "wrong_code") {
      this.proof = null;
      this.update(state, null, wrongCodeLine(this.view.github));
      return true;
    }
    return (
      relaunches(action) &&
      (await this.relaunchRefused(attempt, state, refusal.code))
    );
  }

  submit(action: Claim): void {
    const attempt = this.attempt;
    const phaseId = attempt?.phaseId;
    if (
      !this.live() ||
      !attempt ||
      !phaseId ||
      this.cancelling ||
      this.view.busy
    )
      return;
    const state = this.view.state;
    if (!claimAllowed(action, this.view, attempt.copies)) return;
    if (attempt.expiresAtMs <= Date.now()) {
      // A second approval can move the deadline while the app is in the back.
      if (action.kind === "receipt") this.queuedReceipt ??= action.receipt;
      this.refresh();
      return;
    }
    const epoch = ++this.epoch;
    this.claimingReceipt = action.kind === "receipt" ? action.receipt : null;
    if (action.kind === "receipt" || action.kind === "code") {
      this.takeOwnReturn();
      if (attempt.selection.part === "tools") this.proof = action;
    }
    const source = claimSource(action, this.app);
    this.update(state, claimDoing(action), null);
    void runConnectorOperation(this.app.client, async () => {
      const current = () =>
        this.live() && epoch === this.epoch && this.attempt === attempt;
      try {
        if (!current()) return;
        const answer = await this.dispatchClaim(attempt, phaseId, action);
        if (!current()) return;
        this.clearInherited();
        await this.accept(attempt, answer, source);
      } catch (error) {
        if (!current()) return;
        if (claimDecided(action, error)) this.clearInherited();
        if (refusedReturn(action, error)) this.tellReturn();
        if (
          error instanceof ConnectorReturnRefusal &&
          (await this.claimRefused(attempt, state, action, error))
        )
          return;
        await this.reconcile(attempt);
      } finally {
        if (typeof source === "object") source.resolve(null);
        if (epoch === this.epoch) this.claimingReceipt = null;
      }
    });
  }
}

interface CopyRequest {
  readonly resolve: (nonce: string | null) => void;
  readonly written: Promise<boolean>;
}

function requestCopy(app: ConnectorRuntime): CopyRequest {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  // Begin in the user gesture, observing failure even before the response.
  const written = (async () => {
    try {
      await app.copyLaunch(promise);
      return true;
    } catch {
      return false;
    }
  })();
  return { resolve, written };
}

/** A copy's clipboard write must begin in the press itself, before the answer. */
function claimSource(action: Claim, app: ConnectorRuntime): ReturnSource {
  switch (action.kind) {
    case "copy":
      return requestCopy(app);
    case "open":
      return "open";
    default:
      return "claim";
  }
}

type Proof =
  | { kind: "receipt"; receipt: string }
  | { kind: "code"; code: string };

interface InheritedProof {
  readonly proof: Proof;
  readonly firstAttemptId: string;
  readonly sent: boolean;
}

type Claim =
  | Proof
  /** A new launch link for the same attempt, copied or opened. The last one stops working. */
  | { kind: "copy" }
  | { kind: "open" }
  | { kind: "jira"; cloudId: string }
  /** Goes on with the GitHub user the person came back as. */
  | { kind: "github-switch" };

export function returnActions(view: ReturnView) {
  const current = () => {
    const owner = owners.get(view.key);
    return owner?.live() && owner.view.phase === view.phase ? owner : null;
  };
  return {
    /** A Discord add visible on the server needs no second add from this page. */
    discordArrived: () => {
      const owner = current();
      if (
        owner?.view === view &&
        !view.ownReturn &&
        view.catalogueId === "discord" &&
        view.discordInstall === null &&
        !view.busy &&
        !view.cancelling &&
        view.state.kind === "failed"
      )
        owner.remove();
    },
    cancel: () => current()?.cancel(),
    cancelAndWait: (): Promise<boolean> => {
      const owner = current();
      return owner === null
        ? Promise.resolve(returnView(view.key) === null)
        : owner.cancelAndWait();
    },
    backToList: (): Promise<ReturnView | null> =>
      current()?.backToList() ?? Promise.resolve(null),
    giveWay: (): Promise<boolean> =>
      current()?.giveWay() ?? Promise.resolve(returnView(view.key) === null),
    restart: () => current()?.restart(),
    /** Starts the same connector again once this attempt has failed. */
    again: () => current()?.again(),
    /** Opens the browser again for this same attempt. */
    openAgain: () => current()?.submit({ kind: "open" }),
    refresh: () => current()?.retry(),
    submit: (action: Exclude<Claim, { kind: "receipt" }>) =>
      current()?.submit(action),
    preview: (
      code: string,
      valid: () => boolean,
      report: (result: ConnectorPreview) => void,
    ) => current()?.preview(code, valid, report) ?? null,
    previewDeadline: (epoch: number) =>
      current()?.previewDeadline(epoch) ?? null,
  };
}

function targetCatalogueId(target: ConnectorPress["target"]): string | null {
  switch (target.kind) {
    case "custom":
      return null;
    case "teams":
      return "teams";
    case "github":
    case "service":
      return target.row.catalogueId;
  }
}

export async function beginConnector(
  press: ConnectorPress,
  app: ConnectorRuntime,
): Promise<void> {
  if (!press.current() || !press.lifetime() || !app.stillCurrent(press.cloud))
    return;
  const { target, environmentId } = press;
  const github = target.kind === "github" ? target : null;
  const key = connectorKey(
    environmentId,
    targetCatalogueId(target),
    target.kind === "custom" ? target.serverId : null,
  );
  const prior = activeOwner(key);
  if (prior) {
    prior.follow(press);
    prior.refresh();
    return;
  }
  await beginOwner(
    new Connection({ key, github, origin: pressedOrigin(target) }, press, app),
    app,
    (owner) => owner.start(target, true),
  );
}

/** Makes a new attempt its connector's one, and runs it. */
function beginOwner(
  owner: Connection,
  app: ConnectorRuntime,
  run: (owner: Connection) => Promise<void>,
): Promise<void> {
  spendRetries(owner.key);
  owners.get(owner.key)?.remove();
  recentInstalls.delete(owner.key);
  owners.set(owner.key, owner);
  publish();
  return runConnectorOperation(app.client, () => run(owner));
}
