import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import * as connectorServices from "@/hooks/environment/use-connector-services";
import { teamsConnectionKey } from "@/hooks/environment/use-teams-connection";
import { firstConnectMarker } from "../connector-first-connect";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import { declaredServer } from "./mcp-skills-test-support";
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_LINKED_RESULT,
  githubAccount,
  githubConnectedResult,
  githubRow,
  githubSelection,
} from "./environment-connectors-support";
import {
  beginConnector,
  connectorKey,
  deliverConnectorReturn,
  dismissFailedReturn,
  refreshConnectorReturns,
  restoreConnectorReturns,
  returnActions,
  ownedAttempts,
  retireSignedOutConnections,
  returnView,
  type ConnectorPress,
  type ConnectorRuntime,
  type ReturnView,
} from "../connector-return-broker";
import { ConnectorAttempt } from "../connector-attempt";
import { troubleItems } from "./environment-connectors-github-test-support";
import { ConnectorReturnControls } from "../connector-return-controls";
import { attemptPhase, attemptStatus } from "../connector-attempt-status";
import type { GithubChoice } from "../connector-selection";
import { useConnectorReturn } from "../use-connector-return";

const ENVIRONMENT_ID = "env-connectors";
const VIEWER_ID = "user-1";
const FAMILY_ID = "family-1";
const ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";
const PHASE_ID = "22222222-2222-4222-8222-222222222222";
const SERVER_ID = "33333333-3333-4333-8333-333333333333";
const LAUNCH_NONCE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const expiry = () => Date.now() + 60_000;
const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize?client_id=1";

const AUTHORIZE_URLS = new Map<string, string>([
  ["jira", "https://auth.atlassian.com/authorize?client_id=1"],
  [
    "teams",
    "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1",
  ],
  ["github", GITHUB_AUTHORIZE_URL],
  ["gitlab", "https://gitlab.com/oauth/authorize?client_id=1"],
  ["discord", "https://discord.com/oauth2/authorize?client_id=1"],
  ["sentry", "https://sentry.io/oauth/authorize/?client_id=1"],
]);

/** The provider's own supported authorization page; MCP names its vetted endpoint. */
function authorizeFor(provider: string) {
  if (provider === "mcp")
    return {
      kind: "authorize",
      url: "https://mcp.example.test/authorize?client_id=1",
      authorizationEndpoint: "https://mcp.example.test/authorize",
      launchNonce: LAUNCH_NONCE,
    };
  return {
    kind: "authorize",
    url: AUTHORIZE_URLS.get(provider) ?? SLACK_AUTHORIZE_URL,
    launchNonce: LAUNCH_NONCE,
  };
}
const key = connectorKey(ENVIRONMENT_ID, "slack", null);
const liveStates: Array<{ value: boolean }> = [];

const row: EnvironmentConnectorSummary = {
  catalogueId: "slack",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: { tools: null, install: null },
};

interface RequestRecord {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
  readonly atMs: number;
}

class MemoryStore implements ConnectorReturnStore {
  readonly records = new Map<string, ConnectorAttemptRecord>();
  save(
    _scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void> {
    this.records.set(record.attemptId, structuredClone(record));
    return Promise.resolve();
  }
  remove(_scope: ConnectorAttemptScope, attemptId: string): Promise<void> {
    this.records.delete(attemptId);
    return Promise.resolve();
  }
  restore(): Promise<readonly ConnectorAttemptRecord[]> {
    return Promise.resolve([...this.records.values()]);
  }
}

interface HarnessOptions {
  readonly row: EnvironmentConnectorSummary;
  /** The rows the start's own service read finds, when they are not the offered one. */
  readonly admittedRows: readonly EnvironmentConnectorSummary[];
  /** A status read, a cancel or a new launch link answers once this settles. */
  readonly statusGate: Promise<void>;
  readonly cancelGate: Promise<void>;
  readonly relaunchGate: Promise<void>;
  /** Holds the reread a "Try again" refusal waits for. */
  readonly rereadGate: Promise<void>;
  readonly relaunchAnswer: { readonly status: number; readonly body: unknown };
  readonly readbackRow: EnvironmentConnectorSummary;
  readonly capabilityStatus: number;
  readonly capabilityBody: unknown;
  readonly capabilities: unknown;
  readonly startResult: unknown;
  /** What a start answers for one provider, ahead of `startResult`. */
  readonly startResults: ReadonlyMap<string, unknown>;
  readonly statusResult: unknown;
  /** What a status answers for one attempt id, ahead of `statusResult`. */
  readonly statusResults: ReadonlyMap<string, unknown>;
  readonly statusPhaseId: string;
  /** How the next status reads fail, in order, ahead of any result. */
  readonly statusFailures: Array<"lost" | "unavailable">;
  /** The deadline every answer names, when it must not move with the clock. */
  readonly expiresAtMs: number;
  readonly previewError: {
    readonly statusCode: number;
    readonly code: string;
    readonly reason: string;
  };
  readonly previewErrorCount: number;
  readonly previewGate: Promise<void>;
  readonly cancelFails: boolean;
  /** What a cancel answers; null cancels the attempt. */
  readonly cancelResult: unknown;
  /** What a manual-code preview answers; null verifies the workspace. */
  readonly previewResult: unknown;
  readonly redemptionGate: Promise<void>;
  readonly mcpServerName: string;
  readonly createdServerId: string;
  /** A connected tools server the list and item reads return. */
  readonly connectedServer: {
    readonly serverId: string;
    readonly updatedAt: number;
  };
  readonly onStart: () => void;
  /** The start's response is lost: the transport never answers it. */
  readonly lostStart: boolean;
  /** The prepare's response is lost, or it answers this HTTP status and body. */
  readonly lostPrepare: boolean;
  readonly prepareAnswer: { readonly status: number; readonly body: unknown };
  /** The start answers this HTTP status and body instead of an envelope. */
  readonly startAnswer: { readonly status: number; readonly body: unknown };
  /** A prepare answers once this settles. */
  readonly prepareGate: Promise<void>;
  /** What a redeem answers; null accepts it as pending. */
  readonly redeemResult: unknown;
  /** What a redeem answers for one attempt id, once it settles, ahead of `redeemResult`. */
  readonly redeemResults: ReadonlyMap<string, Promise<unknown>>;
  /** The transport loses the answer to redeeming an attempt `redeemResults` omits. */
  readonly lostRedeem: boolean;
  /** An older server: it refuses a prepare that names `continueTo`. */
  readonly refusesContinueTo: boolean;
  /** Further attempts whose status the wire answers, beside the prepared one. */
  readonly otherAttemptIds: readonly string[];
  /** A redeem the server refuses with this status, code and reason. */
  readonly redeemRefusal: {
    readonly statusCode: number;
    readonly code: string;
    readonly reason?: string;
  };
  /** The one custom server the list reads return, with its read stamp. */
  readonly customServer: {
    readonly serverId: string;
    readonly url: string;
    readonly updatedAt: number | undefined;
  };
}

interface WireState {
  readonly options: Partial<HarnessOptions>;
  readonly offered: EnvironmentConnectorSummary;
  attemptId: string;
  phaseId: string;
  phaseNumber: number;
  /** Whose authorization page a new launch link names. */
  provider: string;
  serviceReads: number;
  previewRequests: number;
  previewCompletions: number;
}

interface WireCall {
  readonly request: EnvironmentTransportRequest;
  readonly path: string;
}

type WireAnswer = EnvironmentTransportAnswer;
/** A route answers its own calls, and returns null at once for any other. */
type WireRoute = (
  call: WireCall,
  state: WireState,
) => WireAnswer | Promise<WireAnswer> | null;

const DEFAULT_CAPABILITIES = {
  version: 1,
  providers: ["slack", "mcp", "jira"],
  fixedMcpCatalogueIds: ["slack"],
};

function answer(body: unknown): WireAnswer {
  return { status: 200, text: JSON.stringify(body) };
}

/** The attempt's envelope, on the phase the caller names. */
function envelope(
  state: WireState,
  result: unknown,
  phaseId: string,
): WireAnswer {
  return answer({
    attemptId: state.attemptId,
    phaseId,
    expiresAtMs: state.options.expiresAtMs ?? expiry(),
    result,
  });
}

function bodyField(body: unknown, field: string): string | null {
  if (typeof body !== "object" || body === null) return null;
  const value: unknown = Reflect.get(body, field);
  return typeof value === "string" ? value : null;
}

function oauthDeclaration(serverId: string, name: string, url: string) {
  return declaredServer({
    serverId,
    name,
    url,
    credential: {
      kind: "oauth",
      secretId: null,
      secretName: null,
      owned: false,
    },
  });
}

const routeCapabilities: WireRoute = ({ path }, { options }) =>
  path.endsWith("/connector-returns/capabilities")
    ? {
        status: options.capabilityStatus ?? 200,
        text: JSON.stringify(
          options.capabilityBody ??
            options.capabilities ??
            DEFAULT_CAPABILITIES,
        ),
      }
    : null;

const routeServices: WireRoute = ({ path }, state) => {
  if (!path.endsWith("/connector-services")) return null;
  state.serviceReads += 1;
  const { admittedRows, readbackRow } = state.options;
  if (state.serviceReads === 1 && admittedRows)
    return answer({ connectors: admittedRows });
  return answer({
    connectors: [
      state.serviceReads > 1 ? (readbackRow ?? state.offered) : state.offered,
    ],
  });
};

const routeConnectedServerList: WireRoute = (
  { path, request },
  { options },
) => {
  const connected = options.connectedServer;
  if (!path.endsWith("/mcp-servers") || request.method !== "GET" || !connected)
    return null;
  const server = authnMcpServer(
    oauthDeclaration(
      connected.serverId,
      "atlassian",
      "https://mcp.atlassian.com/v1/mcp",
    ),
  );
  return answer({
    servers: [
      {
        ...server,
        status: "CONNECTED",
        authType: "OAUTH",
        updatedAt: connected.updatedAt,
        credentials: {
          ...server.credentials,
          pat: { present: true, secretId: "relay-key" },
        },
      },
    ],
  });
};

const routeServerList: WireRoute = ({ path, request }, { options }) => {
  if (!path.endsWith("/mcp-servers") || request.method !== "GET") return null;
  const custom = options.customServer;
  if (custom)
    return answer({
      servers: [
        {
          ...authnMcpServer(
            oauthDeclaration(custom.serverId, "custom-mcp", custom.url),
          ),
          updatedAt: custom.updatedAt,
        },
      ],
    });
  const name = options.mcpServerName;
  const servers =
    name === undefined
      ? []
      : [
          authnMcpServer(
            oauthDeclaration(
              "55555555-5555-4555-8555-555555555555",
              name,
              "https://mcp.linear.app/mcp",
            ),
          ),
        ];
  return answer({ servers });
};

const routeServerCreate: WireRoute = ({ path, request }, { options }) => {
  if (!path.endsWith("/mcp-servers") || request.method !== "POST") return null;
  const created = oauthDeclaration(
    options.createdServerId ?? SERVER_ID,
    bodyField(request.body, "name") ?? "linear",
    "https://mcp.linear.app/mcp",
  );
  return {
    status: 201,
    text: JSON.stringify({ server: authnMcpServer(created) }),
  };
};

const routeItems: WireRoute = ({ path }, { options }) => {
  if (!path.endsWith("/items")) return null;
  const connected = options.connectedServer;
  if (!connected) return answer({ items: [] });
  return answer({
    items: [
      {
        kind: "mcp_server",
        key: "atlassian",
        os: null,
        value: { mcpServerId: connected.serverId, toolToggles: {} },
        revision: 1,
        updatedAt: connected.updatedAt,
        writtenBy: { source: "live", hostId: null, hostName: null },
      },
    ],
  });
};

const routeSecrets: WireRoute = ({ path }) =>
  path.endsWith("/secrets") ? answer({ secrets: [], removed: [] }) : null;

const routePrepare: WireRoute = ({ path, request }, state) => {
  if (!path.endsWith("/prepare")) return null;
  state.attemptId = bodyField(request.body, "attemptId") ?? state.attemptId;
  const prepared = () =>
    answer({ attemptId: state.attemptId, expiresAtMs: expiry() });
  const { prepareGate, lostPrepare, prepareAnswer } = state.options;
  if (
    state.options.refusesContinueTo &&
    JSON.stringify(request.body).includes("continueTo")
  )
    return {
      status: 400,
      text: JSON.stringify({
        statusCode: 400,
        code: "connector_return_invalid",
        error: "refused",
      }),
    };
  if (lostPrepare)
    return Promise.reject(new Error("The transport did not answer."));
  if (prepareAnswer)
    return {
      status: prepareAnswer.status,
      text: JSON.stringify(prepareAnswer.body),
    };
  return prepareGate ? prepareGate.then(prepared) : prepared();
};

const routeStart: WireRoute = ({ path }, state) => {
  if (!path.endsWith("/start")) return null;
  state.options.onStart?.();
  if (state.options.lostStart)
    return Promise.reject(new Error("The transport did not answer."));
  const unreadable = state.options.startAnswer;
  if (unreadable)
    return { status: unreadable.status, text: JSON.stringify(unreadable.body) };
  const provider = path.split("/").at(-2) ?? "";
  state.provider = provider;
  return envelope(
    state,
    state.options.startResults?.get(provider) ??
      state.options.startResult ??
      authorizeFor(provider),
    state.phaseId,
  );
};

const routeStatus: WireRoute = ({ path }, state) => {
  const attemptId = [
    state.attemptId,
    ...(state.options.otherAttemptIds ?? []),
  ].find((candidate) => path.endsWith(`/${candidate}/status`));
  if (attemptId === undefined) return null;
  const failure = state.options.statusFailures?.shift();
  if (failure === "lost")
    return Promise.reject(new Error("The transport did not answer."));
  if (failure === "unavailable")
    return { status: 503, text: JSON.stringify({ code: "server_error" }) };
  const read = () =>
    envelope(
      { ...state, attemptId },
      state.options.statusResults?.get(attemptId) ??
        state.options.statusResult ?? { kind: "waiting" },
      state.options.statusPhaseId ?? state.phaseId,
    );
  const gate = state.options.statusGate;
  return gate ? gate.then(read) : read();
};

async function previewAnswer(
  state: WireState,
  attemptId: string,
): Promise<WireAnswer> {
  const { previewGate, previewError, previewErrorCount, statusPhaseId } =
    state.options;
  state.previewRequests += 1;
  if (previewGate) await previewGate;
  state.previewCompletions += 1;
  if (
    previewError &&
    state.previewRequests <= (previewErrorCount ?? Number.POSITIVE_INFINITY)
  )
    return {
      status: previewError.statusCode,
      text: JSON.stringify({ ...previewError, error: "refused" }),
    };
  return envelope(
    { ...state, attemptId },
    state.options.previewResult ?? {
      kind: "preview",
      workspaceLabel: "Northstar",
    },
    statusPhaseId ?? state.phaseId,
  );
}

const routePreview: WireRoute = ({ path }, state) => {
  const attemptId = [
    state.attemptId,
    ...(state.options.otherAttemptIds ?? []),
  ].find((candidate) => path.endsWith(`/${candidate}/preview`));
  return attemptId === undefined ? null : previewAnswer(state, attemptId);
};

const routeCancel: WireRoute = ({ path }, state) => {
  if (!path.endsWith(`/${state.attemptId}/cancel`)) return null;
  if (state.options.cancelFails)
    return { status: 503, text: JSON.stringify({ code: "server_error" }) };
  const answer = () =>
    envelope(
      state,
      state.options.cancelResult ?? { kind: "cancelled" },
      state.phaseId,
    );
  const gate = state.options.cancelGate;
  return gate ? gate.then(answer) : answer();
};

const routeRelaunch: WireRoute = ({ path }, state) => {
  if (!path.endsWith(`/${state.attemptId}/relaunch`)) return null;
  state.phaseNumber += 1;
  state.phaseId = `44444444-4444-4444-8444-${String(state.phaseNumber).padStart(12, "0")}`;
  const { relaunchAnswer, relaunchGate } = state.options;
  if (relaunchGate)
    return relaunchGate.then(() =>
      envelope(state, authorizeFor(state.provider), state.phaseId),
    );
  if (relaunchAnswer)
    return {
      status: relaunchAnswer.status,
      text: JSON.stringify(relaunchAnswer.body),
    };
  return envelope(state, authorizeFor(state.provider), state.phaseId);
};

const routeChoose: WireRoute = ({ path }, state) =>
  path.endsWith(`/${state.attemptId}/choose`)
    ? envelope(state, { kind: "pending" }, state.phaseId)
    : null;

async function redeemAnswer(state: WireState): Promise<WireAnswer> {
  if (state.options.redemptionGate) await state.options.redemptionGate;
  if (
    state.options.lostRedeem &&
    !state.options.redeemResults?.has(state.attemptId)
  )
    throw new Error("The transport did not answer.");
  const refusal = state.options.redeemRefusal;
  if (refusal)
    return {
      status: refusal.statusCode,
      text: JSON.stringify({ ...refusal, error: "refused" }),
    };
  return envelope(
    state,
    (await state.options.redeemResults?.get(state.attemptId)) ??
      state.options.redeemResult ?? { kind: "pending" },
    state.phaseId,
  );
}

const routeRedeem: WireRoute = ({ path }, state) => {
  const attemptId = [
    state.attemptId,
    ...(state.options.otherAttemptIds ?? []),
  ].find((candidate) => path.endsWith(`/${candidate}/redeem`));
  return attemptId === undefined ? null : redeemAnswer({ ...state, attemptId });
};

// The first route to claim a call answers it; the connected-server reads
// come before the plain ones, as they overlap.
const ROUTES: readonly WireRoute[] = [
  routeCapabilities,
  routeServices,
  routeConnectedServerList,
  routeServerList,
  routeServerCreate,
  routeItems,
  routeSecrets,
  routePrepare,
  routeStart,
  routeStatus,
  routePreview,
  routeCancel,
  routeRelaunch,
  routeChoose,
  routeRedeem,
];

interface Harness {
  readonly requests: RequestRecord[];
  readonly writes: string[];
  /** Each time the broker asked for the accounts to be shown. */
  readonly lists: Array<{
    readonly environmentId: string;
    readonly askers: unknown;
  }>;
  /** Each time the broker said the person is back from GitHub. */
  readonly returned: readonly string[];
  readonly store: MemoryStore;
  readonly runtime: ConnectorRuntime;
  readonly press: ConnectorPress;
  readonly live: { value: boolean };
  readonly previewCompletions: () => number;
}

function harness(options: Partial<HarnessOptions>): Harness {
  const requests: RequestRecord[] = [];
  const writes: string[] = [];
  const lists: Harness["lists"] = [];
  const returned: string[] = [];
  const store = new MemoryStore();
  const live = { value: true };
  liveStates.push(live);
  const offered = options.row ?? row;
  const state: WireState = {
    options,
    offered,
    attemptId: ATTEMPT_ID,
    phaseId: PHASE_ID,
    phaseNumber: 0,
    provider: "slack",
    serviceReads: 0,
    previewRequests: 0,
    previewCompletions: 0,
  };
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "session" },
    onOriginSignIn: () => true,
    transport: (request: EnvironmentTransportRequest) => {
      const path = new URL(request.url).pathname;
      requests.push({
        method: request.method,
        path,
        body: request.body,
        headers: request.headers,
        atMs: Date.now(),
      });
      for (const route of ROUTES) {
        const routed = route({ request, path }, state);
        if (routed !== null) return Promise.resolve(routed);
      }
      return Promise.resolve({ status: 404, text: "{}" });
    },
  };
  const runtime: ConnectorRuntime = {
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    scope: { userId: VIEWER_ID, familyId: FAMILY_ID },
    store,
    scheme: "traycer-dev",
    openLaunch: (nonce, current) => {
      if (!current()) return Promise.resolve(false);
      writes.push(`open:${nonce}`);
      return Promise.resolve(true);
    },
    copyLaunch: async (nonce) => {
      const value = await nonce;
      if (value !== null) writes.push(`copy:${value}`);
    },
    stillCurrent: () => live.value,
    refresh: async (_environmentId, bots, githubChanged, fresh) => {
      writes.push(
        bots === "started" ? "refresh:started" : `refresh:${bots !== "none"}`,
      );
      if (githubChanged) writes.push("grants");
      if (fresh) await options.rereadGate;
    },
    handOver: () => {
      writes.push("hand-over");
    },
    openGithubAccounts: (environmentId, _cloud, askers) => {
      lists.push({ environmentId, askers });
    },
    showGithub: (environmentId) => {
      writes.push(`show:${environmentId}`);
    },
    githubReturned: (environmentId) => {
      returned.push(environmentId);
    },
  };
  const press: ConnectorPress = {
    environmentId: ENVIRONMENT_ID,
    cloud,
    name: "Slack",
    current: () => true,
    lifetime: () => true,
    refused: () => undefined,
    read: null,
    target: { kind: "service", row: offered },
    needsBots: true,
  };
  return {
    requests,
    writes,
    lists,
    returned,
    store,
    runtime,
    press,
    live,
    previewCompletions: () => state.previewCompletions,
  };
}

/** A saved Slack attempt, as a restart finds it. */
function slackRecord(
  attemptId: string,
  expiresAtMs: number,
): ConnectorAttemptRecord {
  return {
    environmentId: ENVIRONMENT_ID,
    provider: "slack",
    attemptId,
    verifier: "A".repeat(43),
    selection: {
      catalogueId: "slack",
      part: "events",
      serverId: null,
      offer: { tools: null, events: "disconnected" },
      actionSnapshot: { tools: null, install: null },
    },
    phaseId: PHASE_ID,
    expiresAtMs,
    copies: 0,
  };
}

/** Slack's row once its bot approval is committed at this revision. */
function watchServiceReads() {
  type Listener = Parameters<
    typeof connectorServices.onConnectorServicesRead
  >[0];
  const active = new Set<Listener>();
  vi.spyOn(connectorServices, "onConnectorServicesRead").mockImplementation(
    (listener) => {
      active.add(listener);
      return () => {
        active.delete(listener);
      };
    },
  );
  return active;
}

function installRow(
  installKey: string,
  credentialRevision: number,
): EnvironmentConnectorSummary {
  return {
    catalogueId: "slack",
    tools: null,
    events: {
      status: "connected",
      installs: [
        {
          id: installKey,
          environmentId: ENVIRONMENT_ID,
          provider: "slack",
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey,
        ownershipGeneration: "88888888-8888-4888-8888-888888888888",
        credentialRevision,
      },
    },
  };
}

function ReturnPanel(props: { readonly catalogueId: string }) {
  const view = useConnectorReturn(ENVIRONMENT_ID, props.catalogueId, null);
  return view === null ? null : <ConnectorReturnControls view={view} />;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Starts the clock at zero and shows the row of an attempt whose claim the
 * server has yet to decide. Returns the attempt's id.
 */
async function claimUndecided(
  test: Harness,
  press: ConnectorPress,
  catalogueId: string,
): Promise<string> {
  vi.useFakeTimers({ now: 0 });
  await beginConnector(press, test.runtime);
  render(<ReturnPanel catalogueId={catalogueId} />);
  const attemptId = ownedAttempts().at(0) ?? "";
  act(() => {
    deliverConnectorReturn({ attemptId, receipt: "A".repeat(43) });
  });
  await advance(0);
  expect(screen.getByRole("status").textContent).toContain(
    `Checking ${press.name}`,
  );
  return attemptId;
}

/** The line under the return code field, which the field points to. */
function codeLine(input: HTMLElement): HTMLElement {
  const line = document.getElementById(
    input.getAttribute("aria-describedby") ?? "",
  );
  if (line === null) throw new Error("The field has no line.");
  return line;
}

/** One entry of the "Having trouble?" menu of the open attempt. */
function troubleItem(name: string): HTMLElement {
  const item = troubleItems(document.body).find(
    (entry) => entry.textContent === name,
  );
  if (item === undefined) throw new Error(`No "${name}" in the menu.`);
  return item;
}

/** When each status read went out, in seconds on the fake clock. */
function statusSeconds(test: Harness): number[] {
  return test.requests
    .filter(({ path }) => path.endsWith("/status"))
    .map(({ atMs }) => atMs / 1_000);
}

afterEach(() => {
  cleanup();
  for (const live of liveStates) live.value = false;
  retireSignedOutConnections();
  liveStates.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("unified connector return broker", () => {
  it("prepares and saves the app attempt before starting, then reads status on focus", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);

    expect(
      test.requests.map(
        ({ method, path }) => `${method} ${path.split("/").at(-1)}`,
      ),
    ).toEqual([
      "GET connector-services",
      "GET capabilities",
      "POST prepare",
      "POST start",
    ]);
    expect(test.writes).toEqual([`open:${LAUNCH_NONCE}`, "refresh:false"]);
    expect(test.store.records.size).toBe(1);
    const saved = [...test.store.records.values()].at(0);
    expect(saved).toMatchObject({
      environmentId: ENVIRONMENT_ID,
      provider: "slack",
      phaseId: PHASE_ID,
    });
    // Only the attempt's own fields persist: no receipt, code, launch nonce or URL.
    expect(Object.keys(saved ?? {}).sort()).toEqual([
      "attemptId",
      "copies",
      "environmentId",
      "expiresAtMs",
      "phaseId",
      "provider",
      "selection",
      "verifier",
    ]);
    expect(returnView(key)?.state).toEqual({ kind: "waiting", copied: false });

    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(test.requests.at(-1)?.path).toMatch(/\/status$/),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("does not run a waiting attempt's status timer while the window is hidden", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test } = await startedSlack({ statusResult: { kind: "waiting" } });
    const visibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    try {
      await advance(5_000);
      expect(statusSeconds(test)).toEqual([]);
    } finally {
      if (visibility === undefined)
        Reflect.deleteProperty(document, "visibilityState");
      else Object.defineProperty(document, "visibilityState", visibility);
    }

    act(() => refreshConnectorReturns());
    await advance(0);
    expect(statusSeconds(test)).toEqual([5]);
  });

  it("notices by itself that the browser ended an open attempt", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test, wire, view } = await startedSlack({
      statusResult: { kind: "waiting" },
    });
    await advance(10_000);
    expect(statusSeconds(test)).toEqual([5, 10]);
    expect(view().state.kind).toBe("waiting");

    wire.statusResult = DENIED;
    await advance(5_000);

    expect(view().state.kind).toBe("failed");
    await advance(60_000);
    expect(statusSeconds(test)).toEqual([5, 10, 15]);
  });

  it("keeps what an open attempt says over its own reads, lost ones too", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test, view } = await startedSlack({
      statusResult: { kind: "waiting" },
      statusFailures: ["lost"],
    });
    returnActions(view()).submit({ kind: "copy" });
    await advance(0);
    const said = view();
    expect(said.state).toEqual({ kind: "waiting", copied: true });

    await advance(10_000);

    expect(statusSeconds(test)).toEqual([5, 10]);
    expect(view()).toBe(said);
  });

  it("restores one exact sign-in scoped attempt and never starts it again", async () => {
    const test = harness({ statusResult: { kind: "waiting" } });
    test.store.records.set(ATTEMPT_ID, slackRecord(ATTEMPT_ID, expiry()));

    const { restoreConnectorReturns } =
      await import("../connector-return-broker");
    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(test.requests.map(({ path }) => path.split("/").at(-1))).toEqual([
      "status",
    ]);
    expect(returnView(key)?.state).toEqual({ kind: "waiting", copied: false });
  });

  describe("two stored attempts for one connector", () => {
    const SECOND_ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";
    const RECEIPT = "E".repeat(43);

    function storeBoth(test: Harness): void {
      for (const attemptId of [ATTEMPT_ID, SECOND_ATTEMPT_ID]) {
        test.store.records.set(attemptId, slackRecord(attemptId, expiry()));
      }
    }

    function statusAttempts(test: Harness) {
      return test.requests
        .filter(({ path }) => path.endsWith("/status"))
        .map(({ path }) => path.split("/").at(-2));
    }

    it("restores the later attempt over an earlier one whose return was refused, and delivers its receipt to it", async () => {
      const test = harness({
        statusResults: new Map([
          [
            ATTEMPT_ID,
            { kind: "refused", code: "connector_access_denied", reason: null },
          ],
        ]),
        otherAttemptIds: [SECOND_ATTEMPT_ID],
      });
      storeBoth(test);

      await restoreConnectorReturns(test.runtime, test.press.cloud);

      expect(statusAttempts(test)).toEqual([ATTEMPT_ID, SECOND_ATTEMPT_ID]);
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
      expect(returnView(key)?.state.kind).toBe("waiting");
      expect(
        deliverConnectorReturn({
          attemptId: SECOND_ATTEMPT_ID,
          receipt: RECEIPT,
        }),
      ).toBe(true);
      await waitForBroker(() =>
        expect(returnView(key)).toMatchObject({
          state: { kind: "pending" },
          busy: false,
        }),
      );
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
      expect(
        test.requests.filter(({ path }) =>
          path.endsWith(`/${SECOND_ATTEMPT_ID}/redeem`),
        ),
      ).toHaveLength(1);
    });

    it("gives the later attempt the row while the earlier one only rereads for its refusal", async () => {
      const gate = Promise.withResolvers<void>();
      const test = harness({
        statusResults: new Map([
          [
            ATTEMPT_ID,
            { kind: "refused", code: "revision_conflict", reason: null },
          ],
        ]),
        otherAttemptIds: [SECOND_ATTEMPT_ID],
        rereadGate: gate.promise,
      });
      storeBoth(test);

      await restoreConnectorReturns(test.runtime, test.press.cloud);

      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
      const waiting = returnView(key);
      expect(waiting?.state.kind).toBe("waiting");

      gate.resolve();
      // A status read of the later attempt outlasts what follows the earlier one's reread.
      refreshConnectorReturns();
      await waitForBroker(() =>
        expect(statusAttempts(test)).toEqual([
          ATTEMPT_ID,
          SECOND_ATTEMPT_ID,
          SECOND_ATTEMPT_ID,
        ]),
      );
      await waitForBroker(() =>
        expect(test.runtime.client.isMutating()).toBe(0),
      );
      expect(returnView(key)).toMatchObject({
        state: { kind: "waiting" },
        line: null,
      });
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
    });

    it("lets only the later attempt's Try again start one when both have ended", async () => {
      const cancelled = { kind: "cancelled" };
      const test = harness({
        statusResults: new Map([
          [ATTEMPT_ID, cancelled],
          [SECOND_ATTEMPT_ID, cancelled],
        ]),
        otherAttemptIds: [SECOND_ATTEMPT_ID],
      });
      storeBoth(test);
      await restoreConnectorReturns(test.runtime, test.press.cloud);
      await settled(test);
      expect(returnView(key)).toBeNull();

      deliverConnectorReturn({ attemptId: ATTEMPT_ID, receipt: null });
      // A new attempt takes the key at once, before it sends anything.
      expect(returnView(key)).toBeNull();

      deliverConnectorReturn({ attemptId: SECOND_ATTEMPT_ID, receipt: null });
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("waiting"),
      );
      await settled(test);
      expect(sentTo(test, "/start")).toHaveLength(1);
    });

    it("keeps an active earlier attempt as the one owner and never reads the later one", async () => {
      const test = harness({ otherAttemptIds: [SECOND_ATTEMPT_ID] });
      storeBoth(test);

      await restoreConnectorReturns(test.runtime, test.press.cloud);

      expect(statusAttempts(test)).toEqual([ATTEMPT_ID]);
      expect(ownedAttempts()).toEqual([ATTEMPT_ID]);
      expect(returnView(key)?.state.kind).toBe("waiting");
      expect(
        deliverConnectorReturn({
          attemptId: SECOND_ATTEMPT_ID,
          receipt: RECEIPT,
        }),
      ).toBe(false);
    });
  });

  it("redeems one matching native receipt once and rejects an unmatched delivery without a request", async () => {
    let releaseRedeem: (() => void) | undefined;
    const redemptionGate = new Promise<void>((resolve) => {
      releaseRedeem = resolve;
    });
    const test = harness({ redemptionGate });
    await beginConnector(test.press, test.runtime);
    const attempt = [...test.store.records.values()].at(0);
    if (attempt === undefined) throw new Error("attempt was not saved");
    const receipt = "A".repeat(43);

    expect(deliverConnectorReturn({ attemptId: ATTEMPT_ID, receipt })).toBe(
      false,
    );
    expect(
      deliverConnectorReturn({ attemptId: attempt.attemptId, receipt }),
    ).toBe(true);
    await waitForBroker(() =>
      expect(
        test.requests.filter(({ path }) => path.endsWith("/redeem")),
      ).toHaveLength(1),
    );
    expect(
      deliverConnectorReturn({ attemptId: attempt.attemptId, receipt }),
    ).toBe(true);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/redeem")),
    ).toHaveLength(1);
    releaseRedeem?.();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("pending"),
    );
  });

  it("rotates copied launch links and stops after the fifth relaunch", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);

    for (let copy = 1; copy <= 5; copy += 1) {
      const view = returnView(key);
      if (view === null) throw new Error("return attempt disappeared");
      returnActions(view).submit({ kind: "copy" });
      await waitForBroker(() =>
        expect(
          test.writes.filter((item) => item.startsWith("copy:")).length,
        ).toBe(copy),
      );
    }
    const finalView = returnView(key);
    if (finalView === null) throw new Error("return attempt disappeared");
    expect(finalView.copyLimit).toBe(true);
    const before = test.requests.filter(({ path }) =>
      path.endsWith("/relaunch"),
    ).length;
    // The limit is checked before anything starts: the press stays idle.
    returnActions(finalView).submit({ kind: "copy" });
    expect(returnView(key)?.busy).toBe(false);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/relaunch")),
    ).toHaveLength(before);
  });

  it("freezes the custom server revision in the tools selection", async () => {
    const test = harness({
      customServer: {
        serverId: "33333333-3333-4333-8333-333333333333",
        url: "https://mcp.example.test/mcp",
        updatedAt: Date.parse("2026-12-19T00:00:00.000Z"),
      },
    });
    const press: ConnectorPress = {
      ...test.press,
      name: "Custom MCP",
      target: {
        kind: "custom",
        serverId: "33333333-3333-4333-8333-333333333333",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
    };
    await beginConnector(press, test.runtime);
    const attempt = [...test.store.records.values()].at(0);
    expect(attempt?.provider).toBe("mcp");
    expect(attempt?.selection).toMatchObject({
      catalogueId: null,
      part: "tools",
      serverId: "33333333-3333-4333-8333-333333333333",
      actionSnapshot: {
        tools: {
          serverId: "33333333-3333-4333-8333-333333333333",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
    });
  });

  it("refuses a custom server whose fresh read omits its revision, before capabilities or any start", async () => {
    const serverId = "33333333-3333-4333-8333-333333333333";
    const test = harness({
      customServer: {
        serverId,
        url: "https://mcp.example.test/mcp",
        updatedAt: undefined,
      },
    });
    const refused = vi.fn();

    await beginConnector(
      {
        ...test.press,
        name: "Custom MCP",
        refused,
        target: {
          kind: "custom",
          serverId,
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
      test.runtime,
    );

    expect(refused).toHaveBeenCalledWith(
      "revision_conflict",
      null,
      expect.anything(),
    );
    expect(returnView(connectorKey(ENVIRONMENT_ID, null, serverId))?.line).toBe(
      "This connector changed. Try again.",
    );
    expect(
      test.requests.filter(({ path }) =>
        /\/(capabilities|prepare|start)$/u.test(path),
      ),
    ).toEqual([]);
    expect(test.store.records.size).toBe(0);
  });

  it("fails closed on an older capability endpoint without starting a legacy connector", async () => {
    const test = harness({
      capabilityStatus: 404,
      capabilityBody: { code: "not_found" },
    });
    await beginConnector(test.press, test.runtime);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(0);
    expect(returnView(key)?.state.kind).toBe("failed");
    expect(returnView(key)?.line).toBe(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    );
  });

  it("keeps an explicit capability authorization refusal distinct", async () => {
    const test = harness({
      capabilityStatus: 403,
      capabilityBody: {
        statusCode: 403,
        error: "forbidden",
        code: "environment_action_forbidden",
      },
    });
    await beginConnector(test.press, test.runtime);
    expect(returnView(key)?.line).toBe(
      "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.",
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
  });

  it("preserves the named app-update refusal from capability negotiation", async () => {
    const test = harness({
      capabilityStatus: 409,
      capabilityBody: {
        statusCode: 409,
        error: "update",
        code: "connector_app_update_required",
      },
    });
    await beginConnector(test.press, test.runtime);
    expect(returnView(key)?.line).toBe("Update Traycer to connect Slack.");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
  });

  it.each([
    [
      "teams",
      "delegated_grant",
      "Microsoft no longer allows this connection. Ask a Microsoft 365 admin to approve it again.",
    ],
    [
      "teams",
      "client_not_in_directory",
      "Traycer’s app is missing from your Microsoft organization. Ask a Microsoft 365 admin to approve it again.",
    ],
    [
      "teams",
      "graph_access",
      "Microsoft Teams denied access to the team. Ask a Microsoft 365 admin to review Traycer’s access, then reconnect.",
    ],
    [
      "teams",
      "team_tenant",
      "The team belongs to a different Microsoft organization. Sign in with an admin account for that organization and try again.",
    ],
    ["teams", "another_reason", "Couldn't connect. Try again."],
    ["teams", null, "Couldn't connect. Try again."],
    ["slack", "graph_access", "Couldn't connect. Try again."],
  ])(
    "says what to do when %s changed its approval because of %s",
    async (catalogueId, reason, line) => {
      const test = harness({
        row: { ...row, catalogueId },
        capabilities: { ...DEFAULT_CAPABILITIES, providers: [catalogueId] },
        redeemResult: {
          kind: "refused",
          code: "connector_consent_changed",
          reason,
        },
      });
      await beginConnector(test.press, test.runtime);
      const attemptId = ownedAttempts().at(0) ?? "";
      deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) });
      await waitForBroker(() =>
        expect(
          returnView(connectorKey(ENVIRONMENT_ID, catalogueId, null)),
        ).toMatchObject({ state: { kind: "failed" }, line }),
      );
    },
  );

  it("keeps the fixed-client token fallback when the capability omits the catalogue entry", async () => {
    // Asana is a fixed client that is still on the generic path; GitHub's tools
    // are managed by its own link and never take this route.
    const fixedToolsRow: EnvironmentConnectorSummary = {
      catalogueId: "asana",
      tools: { status: "disconnected", serverId: SERVER_ID },
      events: null,
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: "2026-12-19T00:00:00.000Z" },
        install: null,
      },
    };
    const test = harness({
      row: fixedToolsRow,
      capabilities: {
        version: 1,
        providers: ["mcp"],
        fixedMcpCatalogueIds: [],
      },
    });
    await beginConnector({ ...test.press, name: "Asana" }, test.runtime);
    expect(returnView(connectorKey(ENVIRONMENT_ID, "asana", null))?.line).toBe(
      "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.",
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
  });

  it("uses the combined Slack selection when tools and events are both offered", async () => {
    const combinedRow: EnvironmentConnectorSummary = {
      ...row,
      tools: {
        status: "disconnected",
        serverId: SERVER_ID,
      },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: "2026-12-19T00:00:00.000Z" },
        install: null,
      },
    };
    const test = harness({ row: combinedRow });
    await beginConnector(test.press, test.runtime);
    expect([...test.store.records.values()].at(0)?.selection).toMatchObject({
      catalogueId: "slack",
      part: "combined",
      serverId: null,
      offer: { tools: "disconnected", events: "disconnected" },
    });
  });

  it("creates first-time Linear tools with the absence fence and selects only the freshly listed same server", async () => {
    const linear: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: null },
      events: null,
      actionSnapshot: { tools: null, install: null },
    };
    const createdServerId = "66666666-6666-4666-8666-666666666666";
    const fresh: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: createdServerId },
      events: null,
      actionSnapshot: {
        tools: {
          serverId: createdServerId,
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
        install: null,
      },
    };
    const test = harness({
      row: linear,
      readbackRow: fresh,
      capabilities: {
        version: 1,
        providers: ["mcp"],
        fixedMcpCatalogueIds: [],
      },
      createdServerId,
      mcpServerName: "linear",
    });
    await beginConnector({ ...test.press, name: "Linear" }, test.runtime);
    const create = test.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/mcp-servers"),
    );
    expect(create?.body).toMatchObject({
      name: "linear-2",
      catalogueId: "linear",
      actionSnapshot: { tools: null, install: null },
    });
    expect([...test.store.records.values()].at(0)?.selection).toMatchObject({
      catalogueId: "linear",
      part: "tools",
      serverId: createdServerId,
      actionSnapshot: fresh.actionSnapshot,
    });
  });

  it("does not prepare Linear when the fresh service row moved to another server after create", async () => {
    const linear: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: null },
      events: null,
      actionSnapshot: { tools: null, install: null },
    };
    const moved: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: {
        status: "disconnected",
        serverId: "77777777-7777-4777-8777-777777777777",
      },
      events: null,
      actionSnapshot: {
        tools: {
          serverId: "77777777-7777-4777-8777-777777777777",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
        install: null,
      },
    };
    const test = harness({
      row: linear,
      readbackRow: moved,
      capabilities: {
        version: 1,
        providers: ["mcp"],
        fixedMcpCatalogueIds: [],
      },
      createdServerId: SERVER_ID,
    });
    await beginConnector({ ...test.press, name: "Linear" }, test.runtime);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
    expect(
      returnView(connectorKey(ENVIRONMENT_ID, "linear", null))?.line,
    ).toContain("changed");
  });

  it("accepts a committed result only after the same install generation reads back at an equal or newer revision", async () => {
    const installKey = "77777777-7777-4777-8777-777777777777";
    const ownershipGeneration = "88888888-8888-4888-8888-888888888888";
    const readback: EnvironmentConnectorSummary = {
      catalogueId: "slack",
      tools: null,
      events: {
        status: "connected",
        installs: [
          {
            id: installKey,
            environmentId: ENVIRONMENT_ID,
            provider: "slack",
            vendorAccountId: null,
            vendorAccountLabel: "Northstar",
            botAddress: null,
            status: "connected",
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: null,
        install: { installKey, ownershipGeneration, credentialRevision: 4 },
      },
    };
    const test = harness({
      readbackRow: readback,
      startResult: {
        kind: "connected",
        actionSnapshot: {
          tools: null,
          install: { installKey, ownershipGeneration, credentialRevision: 3 },
        },
        githubLink: null,
      },
    });
    await beginConnector(test.press, test.runtime);
    expect(test.writes).toContain("refresh:true");
    expect(returnView(key)).toBeNull();
  });

  it("stops manual entry when Authn reports the code limit", async () => {
    const test = harness({
      previewError: {
        statusCode: 429,
        code: "connector_return_limited",
        reason: "code_exhausted",
      },
    });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "ABCD-EFGH" },
    });
    expect(
      await screen.findByText(CONNECTOR_LIST_COPY.tooManyCodes),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Return code")).toBeNull();
    // Nothing is left to type into: the menu that holds the field is gone.
    expect(
      screen.queryByRole("button", { name: "Having trouble?" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Start again" })).toBeTruthy();
  });

  it("clears a wrong-code line during an incomplete edit and restores it for the same normalized code without another preview", async () => {
    const test = harness({
      previewError: {
        statusCode: 400,
        code: "connector_return_invalid",
        reason: "wrong_code",
      },
    });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(CONNECTOR_LIST_COPY.wrongCode),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    expect(codeLine(input).textContent).toBe(CONNECTOR_LIST_COPY.codeWarning);
    fireEvent.change(input, { target: { value: "ABCD EFGH" } });
    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(CONNECTOR_LIST_COPY.wrongCode),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/preview")),
    ).toHaveLength(1);
  });

  it("keeps a transient preview error editable and retries after an edit", async () => {
    const test = harness({
      previewError: {
        statusCode: 503,
        code: "connector_return_unavailable",
        reason: "temporary",
      },
      previewErrorCount: 1,
    });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(
        "Connecting is temporarily unavailable. Try again in a few minutes.",
      ),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    expect(await screen.findByText("Slack · Northstar")).toBeTruthy();
    expect(
      test.requests.filter(({ path }) => path.endsWith("/preview")),
    ).toHaveLength(2);
  });

  it("does not apply a verified preview after the person edits the input while the request is held", async () => {
    let releasePreview: (() => void) | undefined;
    const previewGate = new Promise<void>((resolve) => {
      releasePreview = resolve;
    });
    const test = harness({ previewGate });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await waitForBroker(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/preview"))).toBe(
        true,
      ),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    releasePreview?.();
    await waitForBroker(() => expect(test.previewCompletions()).toBe(1));
    expect(screen.queryByText("Slack · Northstar")).toBeNull();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("offers Jira site choice from the app and binds the selection to its phase", async () => {
    const jiraRow: EnvironmentConnectorSummary = {
      catalogueId: "atlassian",
      tools: null,
      events: { status: "disconnected", installs: [] },
      actionSnapshot: { tools: null, install: null },
    };
    const test = harness({
      row: jiraRow,
      startResult: {
        kind: "choose-site",
        sites: [
          {
            cloudId: "cloud-1",
            name: "Example Jira",
            url: "https://example.atlassian.net",
          },
        ],
      },
    });
    const press = {
      ...test.press,
      name: "Atlassian",
      target: { kind: "service" as const, row: jiraRow },
    };
    await beginConnector(press, test.runtime);
    render(<ReturnPanel catalogueId="atlassian" />);
    expect(screen.getByText("Choose a Jira site")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Example Jira" }));
    await waitForBroker(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/choose"))).toBe(
        true,
      ),
    );
    expect(
      test.requests.find(({ path }) => path.endsWith("/choose"))?.body,
    ).toMatchObject({
      phaseId: PHASE_ID,
      choice: { kind: "jira", cloudId: "cloud-1" },
    });
  });

  it("cancels without opening the browser when the press lifetime ends before the authorization is opened", async () => {
    let lifetime = true;
    const test = harness({
      onStart: () => {
        lifetime = false;
      },
    });
    const refused = vi.fn();
    await beginConnector(
      { ...test.press, lifetime: () => lifetime, refused },
      test.runtime,
    );

    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
    expect(test.requests.some(({ path }) => path.endsWith("/cancel"))).toBe(
      true,
    );
    expect(refused).not.toHaveBeenCalled();
  });

  it("does not read or accept a return after the sign-in ends", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);
    const attempt = [...test.store.records.values()].at(0);
    if (attempt === undefined) throw new Error("attempt was not saved");
    test.live.value = false;
    refreshConnectorReturns();
    expect(
      deliverConnectorReturn({
        attemptId: attempt.attemptId,
        receipt: "A".repeat(43),
      }),
    ).toBe(false);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/status")),
    ).toHaveLength(0);
    retireSignedOutConnections();
    expect(returnView(key)).toBeNull();
  });

  it("leaves no stale failure or owner when the browser opener rejects after ownership is lost", async () => {
    const test = harness({});
    const opening = Promise.withResolvers<boolean>();
    const asked = Promise.withResolvers<void>();
    const refused = vi.fn();
    const begun = beginConnector(
      { ...test.press, refused },
      {
        ...test.runtime,
        openLaunch: () => {
          asked.resolve();
          return opening.promise;
        },
      },
    );
    await asked.promise;
    test.live.value = false;
    retireSignedOutConnections();
    opening.reject(new Error("browser failed"));
    await begun;

    expect(returnView(key)).toBeNull();
    expect(ownedAttempts()).toEqual([]);
    expect(refused).not.toHaveBeenCalled();
    expect(test.writes).toEqual([]);
  });

  it("adopts a moved phase from a status read without cancelling the attempt", async () => {
    const movedPhase = "55555555-5555-4555-8555-555555555555";
    const test = harness({ statusPhaseId: movedPhase });
    await beginConnector(test.press, test.runtime);
    refreshConnectorReturns();

    await waitForBroker(() =>
      expect([...test.store.records.values()].at(0)?.phaseId).toBe(movedPhase),
    );
    expect(returnView(key)?.state).toEqual({ kind: "waiting", copied: false });
    expect(test.requests.some(({ path }) => path.endsWith("/cancel"))).toBe(
      false,
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("refuses a committed result whose install identity differs from the readback", async () => {
    const committedInstall = "77777777-7777-4777-8777-777777777777";
    const readInstall = "99999999-9999-4999-8999-999999999999";
    const test = harness({
      readbackRow: installRow(readInstall, 5),
      startResult: {
        kind: "connected",
        actionSnapshot: installRow(committedInstall, 3).actionSnapshot,
        githubLink: null,
      },
    });
    await beginConnector(test.press, test.runtime);

    expect(returnView(key)?.state.kind).toBe("failed");
    expect(returnView(key)?.line).toBe("This connector changed. Try again.");
    expect(test.writes).not.toContain("refresh:true");
    expect(test.writes).toContain("refresh:false");
  });

  it("continues from a committed tools part to the events part from the fresh row", async () => {
    const offeredAt = "2026-12-19T00:00:00.000Z";
    const committedAt = "2026-12-19T00:05:00.000Z";
    const jira = (
      tools: "disconnected" | "connected",
      updatedAt: string,
    ): EnvironmentConnectorSummary => ({
      catalogueId: "atlassian",
      tools: { status: tools, serverId: SERVER_ID },
      events: { status: "disconnected", installs: [] },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt },
        install: null,
      },
    });
    const committed = jira("connected", committedAt).actionSnapshot;
    const test = harness({
      row: jira("disconnected", offeredAt),
      readbackRow: jira("connected", committedAt),
      capabilities: {
        version: 1,
        providers: ["mcp", "jira"],
        fixedMcpCatalogueIds: [],
      },
      connectedServer: {
        serverId: SERVER_ID,
        updatedAt: Date.parse(committedAt),
      },
      statusResult: {
        kind: "connected",
        actionSnapshot: committed,
        githubLink: null,
      },
    });
    await beginConnector(
      {
        ...test.press,
        name: "Atlassian",
        target: { kind: "service", row: jira("disconnected", offeredAt) },
      },
      test.runtime,
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/jira/prepare")),
    ).toHaveLength(0);

    // The tools attempt's own id: a fresh one, not the restore fixture's.
    const toolsAttempt = [...test.store.records.values()].at(0);
    if (toolsAttempt === undefined) throw new Error("attempt was not saved");
    expect(toolsAttempt.attemptId).not.toBe(ATTEMPT_ID);
    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
      ]),
    );
    const steps = test.requests
      .map(({ path }) => path.split("/").slice(-2).join("/"))
      .filter(
        (step) =>
          /^(mcp|jira)\/(prepare|start)$/u.test(step) ||
          step.endsWith("/status"),
      );
    expect(steps).toEqual([
      "mcp/prepare",
      "mcp/start",
      `${toolsAttempt.attemptId}/status`,
      "jira/prepare",
      "jira/start",
    ]);
    const prepares = test.requests.filter(({ path }) =>
      path.endsWith("/prepare"),
    );
    const toolsPrepare = prepares.at(0);
    const eventsPrepare = prepares.at(1);
    expect(toolsPrepare?.body).toMatchObject({
      purpose: "tools",
      selection: { part: "tools", serverId: SERVER_ID },
    });
    expect(toolsPrepare?.body).not.toHaveProperty("selection.continueTo");
    expect(eventsPrepare?.body).toMatchObject({
      purpose: "install",
      selection: {
        catalogueId: "atlassian",
        part: "events",
        serverId: null,
        offer: { tools: "connected", events: "disconnected" },
        actionSnapshot: committed,
      },
    });
  });

  describe("both approvals in one browser trip", () => {
    const NEXT_ID = "66666666-6666-4666-8666-666666666666";
    const RECEIPT_PROOF = "A".repeat(43);
    const offeredAt = "2026-12-23T00:00:00.000Z";
    const committedAt = "2026-12-23T00:05:00.000Z";
    const jiraKey = connectorKey(ENVIRONMENT_ID, "atlassian", null);
    const install = {
      installKey: "99999999-9999-4999-8999-999999999999",
      ownershipGeneration: "88888888-8888-4888-8888-888888888888",
      credentialRevision: 1,
    };
    const offered: EnvironmentConnectorSummary = {
      catalogueId: "atlassian",
      tools: { status: "disconnected", serverId: SERVER_ID },
      events: { status: "disconnected", installs: [] },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: offeredAt },
        install: null,
      },
    };
    const toolsOnly: EnvironmentConnectorSummary = {
      ...offered,
      tools: { status: "connected", serverId: SERVER_ID },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: committedAt },
        install: null,
      },
    };
    const eventsRow = (
      base: EnvironmentConnectorSummary,
      status: "connected" | "awaiting_approval",
    ): EnvironmentConnectorSummary => ({
      ...base,
      events: {
        status,
        installs: [
          {
            id: install.installKey,
            environmentId: ENVIRONMENT_ID,
            provider: "jira",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status,
            statusReason: null,
          },
        ],
      },
      actionSnapshot: { ...base.actionSnapshot, install },
    });
    const complete = eventsRow(toolsOnly, "connected");
    const toolsConnected = {
      kind: "connected",
      actionSnapshot: toolsOnly.actionSnapshot,
      githubLink: null,
    };
    const next = {
      attemptId: NEXT_ID,
      provider: "jira",
      selection: {
        catalogueId: "atlassian",
        part: "events",
        serverId: null,
        offer: { tools: "connected", events: "awaiting_approval" },
        actionSnapshot: toolsOnly.actionSnapshot,
      },
    };

    function trip(
      options: {
        readonly readbackRow: EnvironmentConnectorSummary;
        readonly second: Promise<unknown> | null;
      },
      overrides: Partial<HarnessOptions>,
    ): Harness {
      const { readbackRow, second } = options;
      return harness({
        row: offered,
        readbackRow,
        capabilities: {
          version: 1,
          providers: ["mcp", "jira"],
          fixedMcpCatalogueIds: [],
          continuesToEvents: true,
        },
        connectedServer: {
          serverId: SERVER_ID,
          updatedAt: Date.parse(committedAt),
        },
        otherAttemptIds: [NEXT_ID],
        redeemResult: second ? { ...toolsConnected, next } : toolsConnected,
        redeemResults: new Map(second ? [[NEXT_ID, second]] : []),
        ...overrides,
      });
    }

    async function returnFromBrowser(
      test: Harness,
      refused: ConnectorPress["refused"],
    ): Promise<ConnectorAttemptRecord> {
      await beginConnector(
        { ...test.press, name: "Jira", refused },
        test.runtime,
      );
      const first = [...test.store.records.values()].at(0);
      if (first === undefined) throw new Error("attempt was not saved");
      deliverConnectorReturn({
        attemptId: first.attemptId,
        receipt: RECEIPT_PROOF,
      });
      return first;
    }

    function redemptions(test: Harness) {
      return test.requests
        .filter(({ path }) => path.endsWith("/redeem"))
        .map(({ path, body }) => ({ id: path.split("/").at(-2), body }));
    }

    it("claims the second approval with the first one's verifier and opens the browser once", async () => {
      const test = trip(
        {
          readbackRow: complete,
          second: Promise.resolve({
            kind: "connected",
            actionSnapshot: complete.actionSnapshot,
            githubLink: null,
          }),
        },
        {},
      );
      const refused = vi.fn();
      const first = await returnFromBrowser(test, refused);
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(
        test.requests.find(({ path }) => path.endsWith("/prepare"))?.body,
      ).toHaveProperty("selection.continueTo", "events");
      // An older app must still read its saved list after a rollback.
      expect(first.selection).not.toHaveProperty("continueTo");
      expect(redemptions(test)).toEqual([
        {
          id: first.attemptId,
          body: {
            verifier: first.verifier,
            proof: { kind: "receipt", receipt: RECEIPT_PROOF },
          },
        },
        {
          id: NEXT_ID,
          body: {
            verifier: first.verifier,
            proof: { kind: "receipt", receipt: RECEIPT_PROOF },
          },
        },
      ]);
      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
        "refresh:true",
      ]);
      expect(test.requests.some(({ path }) => /jira\//u.test(path))).toBe(
        false,
      );
      expect(refused).not.toHaveBeenCalled();
      await waitForBroker(() => expect(test.store.records.size).toBe(0));
    });

    it("keeps the tools and opens nothing more when the second approval did not come back", async () => {
      const test = trip({ readbackRow: toolsOnly, second: null }, {});
      const refused = vi.fn();
      await returnFromBrowser(test, refused);
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(redemptions(test)).toHaveLength(1);
      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
      ]);
      expect(
        test.requests.filter(({ path }) => path.endsWith("/prepare")),
      ).toHaveLength(1);
      expect(refused).not.toHaveBeenCalled();
    });

    it("shows the tools as connected before it reports a refused second approval", async () => {
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({
            kind: "refused",
            code: "connector_access_denied",
            reason: null,
          }),
        },
        {},
      );
      const refused = vi.fn();
      await returnFromBrowser(test, refused);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("failed"),
      );

      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
        "refresh:false",
      ]);
      expect(refused).toHaveBeenCalledTimes(1);
    });

    it("offers the Jira site choice of the second approval", async () => {
      const sites = [
        {
          cloudId: "cloud-1",
          name: "Example Jira",
          url: "https://example.atlassian.net",
        },
      ];
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({ kind: "choose-site", sites }),
        },
        {},
      );
      await returnFromBrowser(test, () => undefined);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state).toEqual({ kind: "sites", sites }),
      );
      expect(ownedAttempts()).toEqual([NEXT_ID]);
    });

    it("starts the events itself when the tools connected without a browser", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: null },
        { startResults: new Map([["mcp", toolsConnected]]) },
      );
      await beginConnector(test.press, test.runtime);

      expect(
        test.requests
          .filter(({ path }) => path.endsWith("/start"))
          .map(({ path }) => path.split("/").at(-2)),
      ).toEqual(["mcp", "jira"]);
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual([
        `open:${LAUNCH_NONCE}`,
      ]);
      expect(returnView(jiraKey)?.state.kind).toBe("waiting");
    });

    it("keeps the Jira first-connect marker on the adopted approval across restart so a fresh connection ends it", async () => {
      const active = watchServiceReads();
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({ kind: "waiting" }),
        },
        {},
      );
      await returnFromBrowser(test, () => undefined);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("waiting"),
      );
      await waitForBroker(() =>
        expect(test.store.records.has(NEXT_ID)).toBe(true),
      );
      const adopted = test.store.records.get(NEXT_ID);
      if (adopted === undefined)
        throw new Error("The second Jira approval was not saved");
      expect(firstConnectMarker(adopted, test.runtime.scope).matches()).toBe(
        true,
      );

      test.live.value = false;
      retireSignedOutConnections();
      const restarted = trip(
        { readbackRow: complete, second: null },
        { statusResult: { kind: "waiting" } },
      );
      restarted.store.records.set(NEXT_ID, adopted);
      await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("waiting"),
      );
      expect(active.size).toBe(1);

      for (const listener of active)
        listener(restarted.runtime.client, ENVIRONMENT_ID, VIEWER_ID, {
          connectors: [complete],
        });
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());
    });

    it.each([
      { providers: ["mcp", "jira"], asking: offered, asks: true },
      {
        providers: ["mcp", "jira"],
        asking: eventsRow(offered, "awaiting_approval"),
        asks: true,
      },
      { providers: ["mcp"], asking: offered, asks: false },
    ])(
      "asks for the second approval ($asks) with $providers and events $asking.events.status",
      async ({ providers, asking, asks }) => {
        const test = trip(
          { readbackRow: toolsOnly, second: null },
          {
            row: asking,
            capabilities: {
              version: 1,
              providers,
              fixedMcpCatalogueIds: [],
              continuesToEvents: true,
            },
          },
        );
        await beginConnector(test.press, test.runtime);

        const prepared = test.requests.find(({ path }) =>
          path.endsWith("/prepare"),
        );
        expect(JSON.stringify(prepared?.body).includes("continueTo")).toBe(
          asks,
        );
      },
    );

    it("asks an older server once more without the second approval", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: null },
        { refusesContinueTo: true },
      );
      await returnFromBrowser(test, () => undefined);
      // Two trips, as before: the events attempt opens the browser itself.
      await waitForBroker(() =>
        expect(
          test.writes.filter((write) => write.startsWith("open:")),
        ).toHaveLength(2),
      );
      const prepares = test.requests.filter(({ path }) =>
        path.endsWith("/prepare"),
      );
      expect(
        prepares.map(({ path, body }) => [
          path.split("/").at(-2),
          JSON.stringify(body).includes("continueTo"),
        ]),
      ).toEqual([
        ["mcp", true],
        ["mcp", false],
        ["jira", false],
      ]);
    });

    it("previews and claims the second approval with the typed code, naming its workspace", async () => {
      const preview = Promise.withResolvers<void>();
      const test = trip(
        { readbackRow: toolsOnly, second: new Promise<never>(() => undefined) },
        { previewGate: preview.promise },
      );
      await beginConnector({ ...test.press, name: "Jira" }, test.runtime);
      render(<ReturnPanel catalogueId="atlassian" />);
      const waiting = returnView(jiraKey);
      if (waiting === null) throw new Error("the attempt has no view");
      act(() =>
        returnActions(waiting).submit({ kind: "code", code: "ABCDEFGH" }),
      );
      await waitFor(() =>
        expect(
          test.requests.some(({ path }) =>
            path.endsWith(`/${NEXT_ID}/preview`),
          ),
        ).toBe(true),
      );
      // A copied link would start a new phase and drop the claim.
      // Nothing on the card offers a copy while the claim is held; the broker must still refuse one.
      act(() => returnActions(waiting).submit({ kind: "copy" }));
      preview.resolve();

      await waitForBroker(() => expect(redemptions(test)).toHaveLength(2));
      expect(returnView(jiraKey)?.workspace).toBe("Northstar");
      const steps = test.requests
        .map(({ path }) => path.split("/").slice(-2))
        .filter(([id]) => id === NEXT_ID)
        .map(([, step]) => step);
      expect(steps.indexOf("preview")).toBeGreaterThan(-1);
      expect(steps.indexOf("preview")).toBeLessThan(steps.indexOf("redeem"));
      expect(redemptions(test).at(1)).toMatchObject({
        id: NEXT_ID,
        body: { proof: { kind: "code", code: "ABCDEFGH", phaseId: PHASE_ID } },
      });
    });

    it("carries on from a status read when the first claim lost its answer", async () => {
      const test = trip(
        {
          readbackRow: complete,
          second: Promise.resolve({
            kind: "connected",
            actionSnapshot: complete.actionSnapshot,
            githubLink: null,
          }),
        },
        {
          lostRedeem: true,
          statusResult: { ...toolsConnected, next },
          statusResults: new Map([[NEXT_ID, { kind: "waiting" }]]),
        },
      );
      const first = await returnFromBrowser(test, () => undefined);
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(redemptions(test).map(({ id }) => id)).toEqual([
        first.attemptId,
        NEXT_ID,
      ]);
    });

    it("does not claim the second approval once the person cancels, even if the cancel is lost", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: new Promise<never>(() => undefined) },
        {},
      );
      const { cloud } = test.press;
      const cancelling: EnvironmentCloud = {
        ...cloud,
        transport: (request) => {
          const { pathname } = new URL(request.url);
          // The cancel of the second attempt finds no route, so its answer is lost.
          if (pathname.endsWith(`/${NEXT_ID}/status`)) {
            const view = returnView(jiraKey);
            if (view !== null) returnActions(view).cancel();
          }
          return cloud.transport(request);
        },
      };
      await beginConnector({ ...test.press, cloud: cancelling }, test.runtime);
      const first = [...test.store.records.values()].at(0);
      if (first === undefined) throw new Error("attempt was not saved");
      deliverConnectorReturn({
        attemptId: first.attemptId,
        receipt: RECEIPT_PROOF,
      });
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("cancel-retry"),
      );
      expect(redemptions(test).map(({ id }) => id)).toEqual([first.attemptId]);
    });

    it("does not claim the second approval when the first claim lands after a lost cancel", async () => {
      const statusResults = new Map<string, unknown>();
      const test = trip(
        { readbackRow: toolsOnly, second: new Promise<never>(() => undefined) },
        {
          cancelFails: true,
          redemptionGate: new Promise<never>(() => undefined),
          statusResults,
        },
      );
      await beginConnector({ ...test.press, name: "Jira" }, test.runtime);
      render(<ReturnPanel catalogueId="atlassian" />);
      const [first] = [...test.store.records.values()];
      act(() => {
        deliverConnectorReturn({
          attemptId: first.attemptId,
          receipt: RECEIPT_PROOF,
        });
      });
      await waitFor(() => expect(redemptions(test)).toHaveLength(1));

      // The card offers no Cancel while the first claim is out; the broker must still take one.
      const claiming = returnView(jiraKey);
      if (claiming === null) throw new Error("the attempt has no view");
      act(() => returnActions(claiming).cancel());
      await screen.findByRole("button", { name: "Cancel again" });
      statusResults.set(first.attemptId, { ...toolsConnected, next });
      act(() => refreshConnectorReturns());
      await waitFor(() => expect(returnView(jiraKey)).toBeNull());

      expect(test.requests.some(({ path }) => path.includes(NEXT_ID))).toBe(
        false,
      );
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual([
        `open:${LAUNCH_NONCE}`,
      ]);
    });

    it.each([
      {
        catalogueId: "linear",
        provider: "linear",
        name: "Linear",
        second: /^Finish connecting in your browser$/u,
      },
      {
        catalogueId: "atlassian",
        provider: "jira",
        name: "Jira",
        second:
          /^Finish connecting in your browser · One more approval in your browser/u,
      },
    ])(
      "says how $name's first and second page wait",
      async ({ catalogueId, provider, name, second }) => {
        // An older server: the second approval has a browser page of its own.
        const test = trip(
          { readbackRow: { ...toolsOnly, catalogueId }, second: null },
          {
            row: { ...offered, catalogueId },
            capabilities: {
              version: 1,
              providers: ["mcp", provider],
              fixedMcpCatalogueIds: [],
              continuesToEvents: true,
            },
            refusesContinueTo: true,
            startResults: new Map([
              [
                "linear",
                {
                  kind: "authorize",
                  url: "https://linear.app/oauth/authorize?client_id=1",
                  launchNonce: LAUNCH_NONCE,
                },
              ],
            ]),
          },
        );
        await beginConnector({ ...test.press, name }, test.runtime);
        render(<ReturnPanel catalogueId={catalogueId} />);
        const line = () => {
          const view = returnView(
            connectorKey(ENVIRONMENT_ID, catalogueId, null),
          );
          if (view === null) throw new Error("the attempt has no view");
          const phase = attemptPhase(view);
          if (phase === "failed") throw new Error("the attempt failed");
          return attemptStatus(
            view,
            phase,
            name,
            "Finish connecting in your browser",
          ).line;
        };
        expect(line()).toBe("Finish connecting in your browser");
        expect(screen.queryByText(/admin/iu)).toBeNull();

        const first = [...test.store.records.values()].at(0);
        if (first === undefined) throw new Error("attempt was not saved");
        act(() => {
          deliverConnectorReturn({
            attemptId: first.attemptId,
            receipt: RECEIPT_PROOF,
          });
        });

        await waitForBroker(() => expect(line()).toMatch(second));
        expect(
          test.writes.filter((write) => write.startsWith("open:")),
        ).toHaveLength(2);
        expect(screen.queryByText(/admin/iu)).toBeNull();
      },
    );

    it("claims the second approval once an automatic read names its phase, and never again by itself", async () => {
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({ kind: "pending" }),
        },
        { statusFailures: ["lost"] },
      );
      const firstId = await claimUndecided(
        test,
        { ...test.press, name: "Jira" },
        "atlassian",
      );
      expect(redemptions(test).map(({ id }) => id)).toEqual([firstId]);

      await advance(60_000);

      // The read at 6 s finds the second approval waiting again after its claim.
      expect(statusSeconds(test).slice(0, 4)).toEqual([0, 3, 6, 11]);
      expect(redemptions(test).map(({ id }) => id)).toEqual([firstId, NEXT_ID]);
      expect(redemptions(test)[1].body).toMatchObject({
        proof: { kind: "receipt", receipt: RECEIPT_PROOF },
      });
    });

    describe("when the second claim never reaches the server", () => {
      async function loseSecondClaim() {
        const lost = Promise.withResolvers<unknown>();
        const redeemResults = new Map([[NEXT_ID, lost.promise]]);
        const statusResults = new Map<string, unknown>();
        const test = trip(
          { readbackRow: complete, second: lost.promise },
          { redeemResults, statusResults },
        );
        const { attemptId } = await returnFromBrowser(test, () => undefined);
        await waitForBroker(() => expect(redemptions(test)).toHaveLength(2));
        const settle = async (kind: "waiting" | "pending") => {
          statusResults.set(NEXT_ID, { kind });
          lost.reject(new Error("The transport did not answer."));
          await waitForBroker(() =>
            expect(returnView(jiraKey)).toMatchObject({
              state: { kind },
              busy: false,
            }),
          );
          redeemResults.set(
            NEXT_ID,
            Promise.resolve({
              kind: "connected",
              actionSnapshot: complete.actionSnapshot,
              githubLink: null,
            }),
          );
        };
        const focus = async () => {
          const reads = () =>
            test.requests.filter(({ path }) => path.endsWith("/status")).length;
          const before = reads();
          await act(async () => {
            refreshConnectorReturns();
            await waitForBroker(() => expect(reads()).toBe(before + 1));
          });
          await waitForBroker(() =>
            expect(test.runtime.client.isMutating()).toBe(0),
          );
        };
        const reopenLink = () =>
          deliverConnectorReturn({ attemptId, receipt: RECEIPT_PROOF });
        return { attemptId, test, statusResults, settle, focus, reopenLink };
      }

      it("sends it again from the return link, and never by itself", async () => {
        const { attemptId, test, settle, focus, reopenLink } =
          await loseSecondClaim();
        await settle("waiting");
        await focus();
        expect(ownedAttempts()).toEqual([NEXT_ID, attemptId]);
        expect(redemptions(test)).toHaveLength(2);

        expect(reopenLink()).toBe(true);
        await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());
        const [, second, third, ...rest] = redemptions(test);
        expect(third).toEqual(second);
        expect(rest).toEqual([]);
      });

      it("sends it again from Refresh", async () => {
        const { test, statusResults, settle, focus } = await loseSecondClaim();
        await settle("pending");
        render(<ReturnPanel catalogueId="atlassian" />);
        await focus();
        expect(redemptions(test)).toHaveLength(2);

        statusResults.set(NEXT_ID, { kind: "waiting" });
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await waitFor(() => expect(returnView(jiraKey)).toBeNull());
        const [, second, third, ...rest] = redemptions(test);
        expect(third).toEqual(second);
        expect(rest).toEqual([]);
      });

      it("forgets it once the person cancels, even if the cancel is lost", async () => {
        const { test, settle, focus, reopenLink } = await loseSecondClaim();
        await settle("waiting");
        render(<ReturnPanel catalogueId="atlassian" />);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() =>
          expect(returnView(jiraKey)).toMatchObject({
            state: { kind: "cancel-retry" },
            busy: false,
          }),
        );
        await focus();

        expect(reopenLink()).toBe(false);
        expect(redemptions(test)).toHaveLength(2);
      });

      it("keeps both attempt IDs owned and absorbs the trip return link once a cancel succeeds", async () => {
        const { attemptId, test, statusResults, settle, reopenLink } =
          await loseSecondClaim();
        await settle("waiting");
        render(<ReturnPanel catalogueId="atlassian" />);
        statusResults.set(NEXT_ID, { kind: "cancelled" });

        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(returnView(jiraKey)).toBeNull());

        expect(ownedAttempts()).toEqual([NEXT_ID, attemptId]);
        expect(reopenLink()).toBe(true);
        expect(
          deliverConnectorReturn({
            attemptId: "99999999-9999-4999-8999-999999999999",
            receipt: RECEIPT_PROOF,
          }),
        ).toBe(false);
        expect(redemptions(test)).toHaveLength(2);
      });
    });

    it("leaves the second approval alone after a restart that lost the proof", async () => {
      const started = trip({ readbackRow: toolsOnly, second: null }, {});
      await beginConnector(started.press, started.runtime);
      const saved = structuredClone([...started.store.records.values()]);
      started.live.value = false;
      retireSignedOutConnections();

      const restarted = trip(
        { readbackRow: toolsOnly, second: null },
        {
          admittedRows: [toolsOnly],
          otherAttemptIds: saved.map(({ attemptId }) => attemptId),
          statusResult: { ...toolsConnected, next },
        },
      );
      for (const record of saved)
        restarted.store.records.set(record.attemptId, record);
      await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);

      expect(returnView(jiraKey)).toBeNull();
      expect(restarted.writes).toEqual(["hand-over", "refresh:true"]);
      expect(
        restarted.requests.some(({ path }) => path.includes(NEXT_ID)),
      ).toBe(false);
    });

    it.each([
      { outcome: "refused", readbackRow: toolsOnly, second: null },
      {
        outcome: "approved",
        readbackRow: complete,
        second: Promise.resolve({
          kind: "connected",
          actionSnapshot: complete.actionSnapshot,
          githubLink: null,
        }),
      },
    ])(
      "finishes a trip from its return link after a restart without opening the browser, the second approval $outcome",
      async ({ readbackRow, second }) => {
        const started = trip({ readbackRow: toolsOnly, second: null }, {});
        await beginConnector(started.press, started.runtime);
        const [record] = structuredClone([...started.store.records.values()]);
        started.live.value = false;
        retireSignedOutConnections();

        const restarted = trip(
          { readbackRow, second },
          {
            admittedRows: [readbackRow],
            otherAttemptIds: [record.attemptId, NEXT_ID],
          },
        );
        restarted.store.records.set(record.attemptId, record);
        await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);
        expect(returnView(jiraKey)?.state.kind).toBe("waiting");
        deliverConnectorReturn({
          attemptId: record.attemptId,
          receipt: RECEIPT_PROOF,
        });
        await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

        expect(redemptions(restarted).map(({ id }) => id)).toEqual(
          second ? [record.attemptId, NEXT_ID] : [record.attemptId],
        );
        expect(
          restarted.requests.filter(({ path }) => path.endsWith("/prepare")),
        ).toEqual([]);
        expect(
          restarted.writes.filter((write) => write.startsWith("open:")),
        ).toEqual([]);
      },
    );

    it("keeps the attempt and says where to finish when Copy link is refused", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: null },
        {
          relaunchAnswer: {
            status: 409,
            body: {
              statusCode: 409,
              code: "revision_conflict",
              error: "refused",
            },
          },
        },
      );
      await beginConnector(test.press, test.runtime);
      const attempts = ownedAttempts();
      const waiting = returnView(jiraKey);
      if (waiting === null) throw new Error("the attempt has no view");
      returnActions(waiting).submit({ kind: "copy" });
      await waitForBroker(() =>
        expect(returnView(jiraKey)).toMatchObject({
          state: { kind: "waiting" },
          busy: false,
          line: "Finish connecting in the browser where you started.",
        }),
      );
      expect(ownedAttempts()).toEqual(attempts);
    });

    it("keeps a receipt that arrives after the deadline the app last read", async () => {
      const test = trip(
        {
          readbackRow: complete,
          second: Promise.resolve({
            kind: "connected",
            actionSnapshot: complete.actionSnapshot,
            githubLink: null,
          }),
        },
        {},
      );
      await beginConnector(test.press, test.runtime);
      const first = [...test.store.records.values()].at(0);
      if (first === undefined) throw new Error("attempt was not saved");
      vi.useFakeTimers({ now: first.expiresAtMs + 1, toFake: ["Date"] });
      deliverConnectorReturn({
        attemptId: first.attemptId,
        receipt: RECEIPT_PROOF,
      });
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(redemptions(test).map(({ id }) => id)).toEqual([
        first.attemptId,
        NEXT_ID,
      ]);
    });

    it("restores the second approval as waiting after a restart that lost its claim", async () => {
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: new Promise<never>(() => undefined),
        },
        {},
      );
      await returnFromBrowser(test, () => undefined);
      await waitForBroker(() => expect(redemptions(test)).toHaveLength(2));
      expect([...test.store.records.keys()]).toEqual([NEXT_ID]);
      const saved = structuredClone([...test.store.records.values()]);
      expect(JSON.stringify(saved)).not.toContain(RECEIPT_PROOF);

      test.live.value = false;
      retireSignedOutConnections();
      const restarted = trip({ readbackRow: toolsOnly, second: null }, {});
      for (const record of saved)
        restarted.store.records.set(record.attemptId, record);
      await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);

      expect(
        restarted.requests.map(({ path }) =>
          path.split("/").slice(-2).join("/"),
        ),
      ).toEqual([`${NEXT_ID}/status`]);
      expect(ownedAttempts()).toEqual([NEXT_ID]);
      expect(returnView(jiraKey)?.state.kind).toBe("waiting");
    });
  });

  it("previews only the latest manual code and enables Connect after its verified workspace readback", async () => {
    const movedPhase = "55555555-5555-4555-8555-555555555555";
    const test = harness({ statusPhaseId: movedPhase });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);

    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd efgh" },
    });
    expect(await screen.findByText("Slack · Northstar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );
    const saved = [...test.store.records.values()].at(0);
    if (saved === undefined) throw new Error("attempt was not saved");
    // One lookup serves both spellings of the code; it carries the saved
    // verifier and the phase the status read observed.
    const previews = test.requests.filter(({ path }) =>
      path.endsWith("/preview"),
    );
    expect(previews.map(({ body }) => body)).toEqual([
      { verifier: saved.verifier, phaseId: movedPhase, code: "ABCDEFGH" },
    ]);
    expect(saved.phaseId).toBe(movedPhase);

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitForBroker(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/redeem"))).toBe(
        true,
      ),
    );
    expect(
      test.requests
        .filter(({ path }) => path.endsWith("/redeem"))
        .map(({ body }) => body),
    ).toEqual([
      {
        verifier: saved.verifier,
        proof: { kind: "code", code: "ABCDEFGH", phaseId: movedPhase },
      },
    ]);
    expect(screen.queryByLabelText("Return code")).toBeNull();
    expect(screen.getByText("Checking Slack")).toBeTruthy();
    expect(
      test.requests.filter(({ path }) => path.endsWith("/preview")),
    ).toHaveLength(1);
  });

  it("cancels the saved attempt with its verifier and removes the exact record", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);
    const record = [...test.store.records.values()].at(0);
    if (record === undefined) throw new Error("attempt was not saved");
    render(<ReturnPanel catalogueId="slack" />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
    const cancel = test.requests.find(({ path }) => path.endsWith("/cancel"));
    expect(cancel?.body).toMatchObject({ verifier: record.verifier });
    expect(cancel?.body).not.toHaveProperty("attemptId");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("offers only Cancel again when Cancel loses its response, and cancels the same attempt", async () => {
    const options = { cancelFails: true };
    const test = harness(options);
    await beginConnector(test.press, test.runtime);
    const record = [...test.store.records.values()].at(0);
    if (record === undefined) throw new Error("attempt was not saved");
    render(<ReturnPanel catalogueId="slack" />);
    const cancels = () =>
      test.requests.filter(({ path }) => path.endsWith("/cancel"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // The status read finds the attempt still open.
    await screen.findByRole("button", { name: "Cancel again" });
    expect(returnView(key)?.state).toEqual({ kind: "cancel-retry" });
    expect(screen.getByRole("alert").textContent).toBe(
      CONNECTOR_LIST_COPY.cancelFailed,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/status")),
    ).toHaveLength(1);
    expect(test.store.records.size).toBe(1);

    options.cancelFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Cancel again" }));
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
    expect(cancels().map(({ path }) => path.split("/").at(-2))).toEqual([
      record.attemptId,
      record.attemptId,
    ]);
    expect(cancels().at(1)?.body).toMatchObject({ verifier: record.verifier });
    expect(returnView(key)).toBeNull();
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("resolves cancelAndWait false when Cancel fails, and true once the attempt is cancelled", async () => {
    const options = { cancelFails: true };
    const test = harness(options);
    await beginConnector(test.press, test.runtime);
    const first = returnView(key);
    if (first === null) throw new Error("attempt was not started");

    expect(await returnActions(first).cancelAndWait()).toBe(false);
    expect(returnView(key)?.state).toEqual({ kind: "cancel-retry" });

    options.cancelFails = false;
    const retry = returnView(key);
    if (retry === null) throw new Error("attempt disappeared");
    expect(await returnActions(retry).cancelAndWait()).toBe(true);
    expect(returnView(key)).toBeNull();
  });
});

describe("a claim the server has yet to decide", () => {
  const PENDING = { kind: "pending" };
  const COMMITTED = installRow("77777777-7777-4777-8777-777777777777", 3);
  const CONNECTED = {
    kind: "connected",
    actionSnapshot: COMMITTED.actionSnapshot,
    githubLink: null,
  };

  it("goes back to waiting by itself once a status read says so", async () => {
    const test = harness({ statusResult: { kind: "waiting" } });
    await claimUndecided(test, test.press, "slack");

    await advance(3_000);

    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
  });

  it("finishes by itself once a status read answers connected, and claims only once", async () => {
    const test = harness({ readbackRow: COMMITTED, statusResult: CONNECTED });
    await claimUndecided(test, test.press, "slack");

    await advance(3_000);

    expect(screen.queryByRole("status")).toBeNull();
    expect(test.writes).toContain("refresh:true");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/redeem")),
    ).toHaveLength(1);
  });

  it.each([
    { joins: false, refresh: "refresh:started" },
    { joins: true, refresh: "refresh:true" },
  ])(
    "waits for who uses it only where a page that pressed needs that (a second page joins: $joins)",
    async ({ joins, refresh }) => {
      const test = harness({ readbackRow: COMMITTED, statusResult: CONNECTED });
      const list = { ...test.press, needsBots: false };
      await claimUndecided(test, list, "slack");
      if (joins) await beginConnector(test.press, test.runtime);

      await advance(3_000);

      expect(screen.queryByRole("status")).toBeNull();
      expect(test.writes.at(-1)).toBe(refresh);
    },
  );

  it("cancels from the row, and reads nothing after it", async () => {
    const test = harness({ statusResult: PENDING });
    await claimUndecided(test, test.press, "slack");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await advance(60_000);

    expect(
      test.requests.filter(({ path }) => path.endsWith("/cancel")),
    ).toHaveLength(1);
    expect(test.store.records.size).toBe(0);
    expect(returnView(key)).toBeNull();
    expect(statusSeconds(test)).toEqual([]);
  });

  it("ends as connected when that is what the server answers a cancel", async () => {
    const test = harness({ readbackRow: COMMITTED, cancelResult: CONNECTED });
    await claimUndecided(test, test.press, "slack");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await advance(0);

    expect(screen.queryByRole("status")).toBeNull();
    expect(test.writes).toContain("refresh:true");
    // A cancelled attempt would stay listed, to absorb its late return link.
    expect(ownedAttempts()).toEqual([]);
  });

  it("offers no second Cancel while the first is undecided, and ends once a status read says cancelled", async () => {
    const statusResults = new Map<string, unknown>();
    const test = harness({
      cancelResult: PENDING,
      statusResult: PENDING,
      statusResults,
    });
    const attemptId = await claimUndecided(test, test.press, "slack");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await advance(3_000);

    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
      "disabled",
      true,
    );

    statusResults.set(attemptId, { kind: "cancelled" });
    await advance(3_000);

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reads every 3 s for 30 s, then every 15 s, and for two minutes after the attempt expires", async () => {
    const test = harness({ statusResult: PENDING, expiresAtMs: 70_000 });
    await claimUndecided(test, test.press, "slack");

    await advance(300_000);

    expect(statusSeconds(test)).toEqual([
      3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 45, 60, 71, 86, 101, 116, 131, 146,
      161, 176,
    ]);
  });

  it("shows the refusal of an expired attempt though the first read after its deadline is lost", async () => {
    const statusResults = new Map<string, unknown>();
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = harness({
      statusResult: PENDING,
      statusResults,
      statusFailures,
      expiresAtMs: 70_000,
    });
    const attemptId = await claimUndecided(test, test.press, "slack");
    await advance(70_000);

    statusFailures.push("lost");
    statusResults.set(attemptId, {
      kind: "refused",
      code: "connector_state_expired",
      reason: null,
    });
    await advance(1_000);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");

    await advance(15_000);
    expect(screen.getByRole("alert").textContent).toBe(
      "This connection attempt expired or was already used. Start again from Connectors.",
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    {
      title: "for what is left of the two minutes after its deadline",
      restoredAt: 60,
      reads: [60, 75, 90, 105, 120],
    },
    {
      title: "only once when those two minutes are over",
      restoredAt: 131,
      reads: [131],
    },
  ])("reads a restored attempt $title", async ({ restoredAt, reads }) => {
    vi.useFakeTimers({ now: restoredAt * 1_000 });
    const expiresAtMs = 10_000;
    const test = harness({ statusResult: PENDING, expiresAtMs });
    test.store.records.set(ATTEMPT_ID, slackRecord(ATTEMPT_ID, expiresAtMs));

    await restoreConnectorReturns(test.runtime, test.press.cloud);
    render(<ReturnPanel catalogueId="slack" />);
    await advance(300_000);

    expect(statusSeconds(test)).toEqual(reads);
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("restarts its one wait after a read on focus", async () => {
    const test = harness({ statusResult: PENDING });
    await claimUndecided(test, test.press, "slack");

    await advance(1_000);
    act(() => refreshConnectorReturns());
    await advance(7_000);

    expect(statusSeconds(test)).toEqual([1, 4, 7]);
  });

  it("reads nothing more once the sign-in ends", async () => {
    const test = harness({ statusResult: PENDING });
    await claimUndecided(test, test.press, "slack");
    await advance(3_000);

    test.live.value = false;
    await advance(60_000);

    expect(statusSeconds(test)).toEqual([3]);
  });

  it("keeps checking after a status read is lost or unavailable", async () => {
    const test = harness({ statusFailures: ["lost", "unavailable"] });
    await claimUndecided(test, test.press, "slack");

    await advance(6_000);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");

    await advance(3_000);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
    expect(statusSeconds(test)).toEqual([3, 6, 9]);
  });
});

describe("Sentry's second approval in the same browser trip", () => {
  const WAITING = { kind: "waiting" };
  const APPROVED_ONCE = { kind: "waiting", workspaceLabel: "Acme" };
  const FIRST = "Finish connecting in your browser";
  const SECOND =
    "Finish connecting in your browser · One more approval in your browser · Acme";
  const sentry: EnvironmentConnectorSummary = {
    ...row,
    catalogueId: "sentry",
  };

  function SentryRow() {
    const view = useConnectorReturn(ENVIRONMENT_ID, "sentry", null);
    return view === null ? null : (
      <ConnectorAttempt
        view={view}
        title="Sentry"
        catalogueId="sentry"
        bots={null}
        onCopyRequest={null}
      />
    );
  }

  function line(): string | null {
    return (
      document.querySelector('[data-connector-status="Sentry"]')?.textContent ??
      null
    );
  }

  function expectWaysOn(): void {
    screen.getByRole("button", { name: "Having trouble?" });
    screen.getByRole("button", { name: "Cancel" });
  }

  /** Picks one of the other ways on, and lets what it sends be answered. */
  async function fromTroubleMenu(item: string): Promise<void> {
    fireEvent.keyDown(screen.getByRole("button", { name: "Having trouble?" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
    await advance(0);
  }

  /** A started Sentry attempt and its row, with the clock at zero. */
  async function startedSentry(
    wire: { -readonly [K in keyof HarnessOptions]?: HarnessOptions[K] },
    copyLaunch: ConnectorRuntime["copyLaunch"] | null,
  ) {
    vi.useFakeTimers({ now: 0 });
    wire.row = sentry;
    wire.capabilities = { ...DEFAULT_CAPABILITIES, providers: ["sentry"] };
    const test = harness(wire);
    await beginConnector(
      { ...test.press, name: "Sentry" },
      copyLaunch === null ? test.runtime : { ...test.runtime, copyLaunch },
    );
    render(<SentryRow />);
    return test;
  }

  it("says one more approval once a read by itself names the workspace, until the phase moves on", async () => {
    const wire: { -readonly [K in keyof HarnessOptions]?: HarnessOptions[K] } =
      { statusResult: WAITING };
    const test = await startedSentry(wire, null);

    await advance(3_000);
    expect(line()).toBe(FIRST);
    expectWaysOn();

    wire.statusResult = APPROVED_ONCE;
    await advance(3_000);
    expect(line()).toBe(SECOND);
    expectWaysOn();
    expect(statusSeconds(test)).toEqual([3, 6]);

    // A status that names a new phase and no workspace.
    wire.statusResult = WAITING;
    wire.statusPhaseId = "99999999-9999-4999-8999-999999999999";
    await advance(3_000);
    expect(line()).toBe(FIRST);
  });

  it("keeps the second approval's line when Open the page again names a new phase", async () => {
    const test = await startedSentry({ statusResult: APPROVED_ONCE }, null);
    await advance(3_000);
    expect(line()).toBe(SECOND);

    fireEvent.click(
      screen.getByRole("button", { name: "Open the page again" }),
    );
    await advance(0);

    expect(line()).toBe(SECOND);
    expect(
      test.writes.filter((write) => write.startsWith("open:")),
    ).toHaveLength(2);
    // No read has followed the one before the press.
    expect(statusSeconds(test)).toEqual([3]);
  });

  it("keeps the line through a status read that fails, and reads again", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = await startedSentry(
      { statusResult: APPROVED_ONCE, statusFailures },
      null,
    );
    await advance(3_000);
    expect(line()).toBe(SECOND);

    statusFailures.push("lost", "unavailable");
    await advance(3_000);
    expect(line()).toBe(SECOND);
    await advance(3_000);
    expect(line()).toBe(SECOND);
    await advance(3_000);

    expect(statusSeconds(test)).toEqual([3, 6, 9, 12]);
    expectWaysOn();
  });

  it("reads nothing by itself while the line about a failed copy stands", async () => {
    const test = await startedSentry(
      { statusResult: APPROVED_ONCE },
      async (nonce) => {
        await nonce;
        throw new Error("The clipboard refused.");
      },
    );

    await fromTroubleMenu("Copy link");
    const failed = "Couldn't connect. Try again.";
    expect(screen.getByRole("alert").textContent).toBe(failed);
    await advance(60_000);

    expect(screen.getByRole("alert").textContent).toBe(failed);
    expect(statusSeconds(test)).toEqual([]);
  });

  it("shows the second approval at once on a trip restored after a restart", async () => {
    const test = harness({ row: sentry, statusResult: APPROVED_ONCE });
    const saved = slackRecord(ATTEMPT_ID, expiry());
    test.store.records.set(ATTEMPT_ID, {
      ...saved,
      provider: "sentry",
      selection: { ...saved.selection, catalogueId: "sentry" },
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);
    render(<SentryRow />);

    expect(line()).toBe(SECOND);
  });
});

describe("a wait nothing tells the app about", () => {
  async function waitingRow(test: Harness): Promise<void> {
    vi.useFakeTimers({ now: 0 });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
  }

  it("ends the row once the server cancelled the attempt", async () => {
    const test = harness({ statusResult: { kind: "cancelled" } });
    await waitingRow(test);

    await advance(5_000);

    expect(returnView(key)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the refusal once the server refused the attempt", async () => {
    const test = harness({ statusResult: DENIED });
    await waitingRow(test);

    await advance(5_000);

    expect(screen.getByRole("alert").textContent).toBe(
      "The connection wasn’t approved. Start again and approve access in the service.",
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  const enterCode = async () => {
    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });
    await advance(0);
  };
  const connect = () => screen.getByRole("button", { name: "Connect" });
  const sentTo = (test: Harness, end: string) =>
    test.requests.filter(({ path }) => path.endsWith(end));

  it("keeps a recognised code, ready to send, through a read", async () => {
    const test = harness({});
    await waitingRow(test);
    await enterCode();

    await advance(5_000);

    // The first read is the preview's own.
    expect(statusSeconds(test)).toEqual([0, 5]);
    expect(screen.getByLabelText("Return code")).toHaveProperty(
      "value",
      "ABCD-EFGH",
    );
    expect(connect()).toHaveProperty("disabled", false);
    expect(sentTo(test, "/preview")).toHaveLength(1);
    fireEvent.click(connect());
    await advance(0);
    expect(sentTo(test, "/redeem").map(({ body }) => body)).toEqual([
      {
        verifier: [...test.store.records.values()].at(0)?.verifier,
        proof: { kind: "code", code: "ABCDEFGH", phaseId: PHASE_ID },
      },
    ]);
  });

  it("keeps a half-typed code when the browser goes on to its next approval", async () => {
    const movedPhase = "55555555-5555-4555-8555-555555555555";
    const options: { statusPhaseId?: string } = {};
    const test = harness(options);
    await waitingRow(test);
    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd" },
    });

    options.statusPhaseId = movedPhase;
    await advance(5_000);

    expect(statusSeconds(test)).toEqual([5]);
    expect([...test.store.records.values()].at(0)?.phaseId).toBe(movedPhase);
    expect(screen.getByLabelText("Return code")).toHaveProperty(
      "value",
      "ABCD",
    );

    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });
    await advance(0);
    fireEvent.click(connect());
    await advance(0);
    expect(sentTo(test, "/redeem").map(({ body }) => body)).toEqual([
      {
        verifier: [...test.store.records.values()].at(0)?.verifier,
        proof: { kind: "code", code: "ABCDEFGH", phaseId: movedPhase },
      },
    ]);
  });

  it("keeps the refusal of a code that was turned down through a read", async () => {
    const test = harness({
      redeemRefusal: {
        statusCode: 409,
        code: "connector_return_invalid",
        reason: "wrong_code",
      },
    });
    await waitingRow(test);
    await enterCode();
    fireEvent.click(connect());
    await advance(0);

    await advance(5_000);

    expect(statusSeconds(test)).toEqual([0, 5]);
    expect(codeLine(screen.getByLabelText("Return code")).textContent).toBe(
      CONNECTOR_LIST_COPY.wrongCode,
    );
  });

  it("keeps saying where to finish through a read after a refused Copy link", async () => {
    const test = harness({
      relaunchAnswer: {
        status: 409,
        body: { statusCode: 409, code: "revision_conflict", error: "refused" },
      },
    });
    await waitingRow(test);
    fireEvent.click(troubleItem("Copy link"));
    await advance(0);

    await advance(5_000);

    // The first read is the one the refusal asks for.
    expect(statusSeconds(test)).toEqual([0, 5]);
    expect(screen.getByRole("alert").textContent).toBe(
      "Finish connecting in the browser where you started.",
    );
  });

  it.each([
    { approval: "the same approval", movedPhase: undefined },
    {
      approval: "the next approval",
      movedPhase: "55555555-5555-4555-8555-555555555555",
    },
  ])(
    "keeps saying the link was copied through a read of $approval",
    async ({ movedPhase }) => {
      const options: { statusPhaseId?: string } = {};
      const test = harness(options);
      await waitingRow(test);
      fireEvent.click(troubleItem("Copy link"));
      await advance(0);

      options.statusPhaseId = movedPhase;
      await advance(5_000);

      expect(statusSeconds(test)).toEqual([5]);
      expect(screen.getByRole("status").textContent).toContain("Link copied");
    },
  );

  it("reads an open attempt every 5 s, and an undecided claim faster and then slower", async () => {
    const statusResults = new Map<string, unknown>();
    const test = harness({ statusResults, expiresAtMs: 600_000 });
    await waitingRow(test);
    const open = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];

    await advance(60_000);
    expect(statusSeconds(test)).toEqual(open);

    statusResults.set(ownedAttempts().at(0) ?? "", { kind: "pending" });
    await advance(60_000);

    expect(statusSeconds(test).slice(open.length)).toEqual([
      65, 68, 71, 74, 77, 80, 83, 86, 89, 92, 95, 110,
    ]);
  });

  it("stays on the row through a lost and an unavailable read, and reads again", async () => {
    const test = harness({ statusFailures: ["lost", "unavailable"] });
    await waitingRow(test);

    await advance(5_000);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
    await advance(5_000);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
    await advance(5_000);

    expect(statusSeconds(test)).toEqual([5, 10, 15]);
  });

  it("says it is checking once a read fails after the attempt's deadline", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = harness({ statusFailures, expiresAtMs: 10_000 });
    await waitingRow(test);
    await advance(9_000);

    statusFailures.push("lost");
    await advance(2_000);

    expect(statusSeconds(test)).toEqual([5, 11]);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("goes on checking when the read a pressed Refresh asked for is lost", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = ["lost"];
    const test = harness({ statusFailures, expiresAtMs: 2_000 });
    await waitingRow(test);
    await advance(4_000);
    const refresh = screen.getByRole("button", { name: "Refresh" });

    statusFailures.push("lost");
    fireEvent.click(refresh);
    await advance(0);

    expect(statusSeconds(test)).toEqual([3, 4]);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");
    expect(refresh).toHaveProperty("disabled", false);

    await advance(15_000);

    expect(statusSeconds(test)).toEqual([3, 4, 19]);
  });
});

describe("GitHub through the unified return broker", () => {
  const OWN_ROW = githubRow([githubAccount(1, {})], false);
  const COMMITTED = githubAccount(2, { revision: 6 });
  const INSTALL_KEY = connectorKey(ENVIRONMENT_ID, "github", null);
  const GITHUB_CAPABILITIES = {
    version: 1,
    providers: ["github"],
    fixedMcpCatalogueIds: [],
  };

  function githubPress(
    test: Harness,
    connected: (choice: GithubChoice) => void,
  ): ConnectorPress {
    return {
      ...test.press,
      name: "GitHub",
      target: {
        kind: "github",
        row: OWN_ROW,
        trip: { trip: "connect" },
        askers: [connected],
        fromList: false,
      },
    };
  }

  function githubHarness(options: Partial<HarnessOptions>) {
    return harness({
      row: OWN_ROW,
      capabilities: GITHUB_CAPABILITIES,
      ...options,
    });
  }

  const posts = (test: Harness, suffix: string) =>
    test.requests.filter(
      ({ method, path }) => method === "POST" && path.endsWith(suffix),
    );

  it("prepares one install attempt from the fresh row with the github-connect capability, and saves only its own fields", async () => {
    const test = githubHarness({});
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    expect(
      test.requests.map(
        ({ method, path }) => `${method} ${path.split("/").at(-1)}`,
      ),
    ).toEqual([
      "GET connector-services",
      "GET capabilities",
      "POST prepare",
      "POST start",
    ]);
    for (const sent of [
      test.requests[0],
      ...posts(test, "/prepare"),
      ...posts(test, "/start"),
    ])
      expect(sent.headers[GITHUB_CAPABILITY_HEADER.name] ?? "").toContain(
        GITHUB_CAPABILITY_HEADER.value,
      );
    expect(posts(test, "/prepare")[0].body).toMatchObject({
      purpose: "install",
      selection: githubSelection(OWN_ROW),
    });
    expect(test.writes).toEqual([`open:${LAUNCH_NONCE}`]);
    const saved = [...test.store.records.values()].at(0);
    expect(saved).toMatchObject({ provider: "github", phaseId: PHASE_ID });
    // Older apps refuse a saved attempt that names its GitHub trip.
    expect(saved?.selection).not.toHaveProperty("github");
    expect({ ...saved?.selection, github: { trip: "connect" } }).toEqual(
      githubSelection(OWN_ROW),
    );
    expect(Object.keys(saved ?? {}).sort()).toEqual([
      "attemptId",
      "copies",
      "environmentId",
      "expiresAtMs",
      "phaseId",
      "provider",
      "selection",
      "verifier",
    ]);
    expect(returnView(INSTALL_KEY)?.state).toEqual({
      kind: "waiting",
      copied: false,
    });
  });

  it.each([
    { title: "an unanswered start", options: { lostStart: true } },
    {
      title: "a bare HTTP 503",
      options: { startAnswer: { status: 503, body: {} } },
    },
    {
      title: "a coded internal_error 503",
      options: {
        startAnswer: { status: 503, body: { code: "internal_error" } },
      },
    },
    {
      title: "a fully typed internal_error 503",
      options: {
        startAnswer: {
          status: 503,
          body: {
            statusCode: 503,
            error: "unavailable",
            code: "internal_error",
          },
        },
      },
    },
  ] as const)(
    "reads the attempt's status, cancels it, and never starts twice after $title",
    async ({ options }) => {
      const test = githubHarness(options);
      await beginConnector(githubPress(test, vi.fn()), test.runtime);

      await waitForBroker(() => expect(posts(test, "/cancel")).toHaveLength(1));
      const steps = test.requests.map(
        ({ method, path }) => `${method} ${path.split("/").at(-1)}`,
      );
      expect(steps.slice(-3)).toEqual([
        "POST start",
        "POST status",
        "POST cancel",
      ]);
      act(() => {
        refreshConnectorReturns();
      });
      expect(posts(test, "/prepare")).toHaveLength(1);
      expect(posts(test, "/start")).toHaveLength(1);
      // The status read and the cancel name the attempt that was prepared.
      const attemptId = bodyField(posts(test, "/prepare")[0].body, "attemptId");
      expect(
        posts(test, "/status").map(({ path }) => path.split("/").at(-2)),
      ).toEqual([attemptId]);
      expect(
        posts(test, "/cancel").map(({ path }) => path.split("/").at(-2)),
      ).toEqual([attemptId]);
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
        [],
      );
      expect(["failed", undefined]).toContain(
        returnView(INSTALL_KEY)?.state.kind,
      );
      expect(test.store.records.size).toBe(0);
    },
  );

  it.each([
    { title: "an unanswered prepare", options: { lostPrepare: true } },
    {
      title: "a bare HTTP 503",
      options: { prepareAnswer: { status: 503, body: {} } },
    },
    {
      title: "a fully typed internal_error 503",
      options: {
        prepareAnswer: {
          status: 503,
          body: {
            statusCode: 503,
            error: "unavailable",
            code: "internal_error",
          },
        },
      },
    },
  ] as const)(
    "sends no start, opens nothing and never prepares twice after $title",
    async ({ options }) => {
      const test = githubHarness(options);
      await beginConnector(githubPress(test, vi.fn()), test.runtime);

      await waitForBroker(() =>
        expect(posts(test, "/prepare")).toHaveLength(1),
      );
      act(() => {
        refreshConnectorReturns();
      });
      expect(posts(test, "/prepare")).toHaveLength(1);
      expect(posts(test, "/start")).toEqual([]);
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
        [],
      );
    },
  );

  it("starts nothing and opens nothing when the person cancels while the prepare is held", async () => {
    const gate = Promise.withResolvers<void>();
    const test = githubHarness({ prepareGate: gate.promise });
    const started = beginConnector(githubPress(test, vi.fn()), test.runtime);
    await waitForBroker(() => expect(posts(test, "/prepare")).toHaveLength(1));
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view yet.");

    returnActions(view).cancel();
    gate.resolve();
    await started;

    expect(posts(test, "/start")).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
  });

  it("restores a stored GitHub record with a status read and no start", async () => {
    const test = githubHarness({ statusResult: { kind: "waiting" } });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: githubSelection(OWN_ROW),
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(
      test.requests.filter(({ path }) => /\/(prepare|start)$/u.test(path)),
    ).toEqual([]);
    expect(
      test.requests
        .filter(({ path }) => path.endsWith("/status"))
        .map(({ path }) => path.split("/").at(-2)),
    ).toEqual([ATTEMPT_ID]);
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
  });

  it("finishes an older app's saved own-account attempt apart from GitHub's row, which stays free for a Connect", async () => {
    const test = githubHarness({
      statusResult: { kind: "waiting" },
      redeemResult: GITHUB_LINKED_RESULT,
      otherAttemptIds: [ATTEMPT_ID],
    });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: { ...githubSelection(OWN_ROW), part: "person" },
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);
    expect(ownedAttempts()).toEqual([ATTEMPT_ID]);
    expect(returnView(INSTALL_KEY)).toBeNull();

    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    expect(posts(test, "/start")).toHaveLength(1);
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
    const writesBefore = test.writes.length;

    expect(
      deliverConnectorReturn({
        attemptId: ATTEMPT_ID,
        receipt: "E".repeat(43),
      }),
    ).toBe(true);
    await waitForBroker(() =>
      expect(test.store.records.has(ATTEMPT_ID)).toBe(false),
    );

    expect(posts(test, "/redeem")).toHaveLength(1);
    await waitForBroker(() =>
      expect(test.writes.slice(writesBefore)).toEqual([
        "refresh:true",
        "grants",
      ]),
    );
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
  });

  it("accepts a connected result once, only when the read after it holds the link, then refreshes bot reads and sandbox grants", async () => {
    const connected = vi.fn();
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow(
        [githubAccount(1, {}), { ...COMMITTED, revision: 7 }],
        false,
      ),
    });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).toHaveBeenCalledTimes(1);
    expect(connected).toHaveBeenCalledWith({
      kind: "connected",
      linkId: COMMITTED.linkId,
      ownershipGeneration: COMMITTED.ownershipGeneration,
      revision: COMMITTED.revision,
      installKey: COMMITTED.installKey,
    });
    expect(test.writes).toContain("refresh:true");
    expect(test.writes).toContain("grants");
    expect(returnView(INSTALL_KEY)).toBeNull();
    expect(test.store.records.size).toBe(0);
  });

  it("does not accept a connected result when the read after it lacks the link", async () => {
    const connected = vi.fn();
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {})], false),
    });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(test.writes).not.toContain("refresh:true");
    expect(returnView(INSTALL_KEY)?.line).toBe(
      "The GitHub connection changed. Try again.",
    );
  });

  it("refuses a linked result for an install attempt", async () => {
    const connected = vi.fn();
    const test = githubHarness({ startResult: GITHUB_LINKED_RESULT });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(returnView(INSTALL_KEY)?.line).toBe("Couldn't connect");
  });

  it("records a request awaiting approval without connecting it", async () => {
    const connected = vi.fn();
    const test = githubHarness({ startResult: GITHUB_AWAITING_RESULT });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(test.writes).toContain("refresh:false");
    expect(test.writes).not.toContain("refresh:true");
    expect(returnView(INSTALL_KEY)).toBeNull();
  });

  const SWITCH_QUESTION = {
    kind: "github-switch",
    from: "octo-1",
    to: "octo-2",
    loss: {
      accounts: ["octo-org"],
      partial: [],
      requests: [],
      recognition: false,
    },
  } as const;

  const hasRedeemed = async (test: Harness) => {
    const attemptId = ownedAttempts().at(0) ?? "";
    expect(deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) })).toBe(
      true,
    );
    await waitForBroker(() => expect(posts(test, "/redeem")).toHaveLength(1));
  };

  it.each([
    { title: "a connect trip", trip: { trip: "connect" } },
    {
      title: "a connect trip for one account's lost sign-in",
      trip: { trip: "connect", linkId: githubAccount(1, {}).linkId },
    },
    {
      title: "an install trip for a named account",
      trip: {
        trip: "install",
        accountLogin: "octo-1",
        linkId: githubAccount(1, {}).linkId,
      },
    },
    { title: "a switch trip", trip: { trip: "switch" } },
  ] as const)("asks the server for $title", async ({ trip }) => {
    const test = githubHarness({});

    await beginConnector(
      {
        ...githubPress(test, vi.fn()),
        target: {
          kind: "github",
          row: OWN_ROW,
          trip,
          askers: [],
          fromList: false,
        },
      },
      test.runtime,
    );

    expect(posts(test, "/prepare")[0].body).toMatchObject({
      selection: { github: trip },
    });
    expect(posts(test, "/start")).toHaveLength(1);
  });

  it("tells everyone who waits once when a trip with two of them connects", async () => {
    const waiting = [vi.fn(), vi.fn()];
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });

    await beginConnector(
      {
        ...githubPress(test, vi.fn()),
        target: {
          kind: "github",
          row: OWN_ROW,
          trip: { trip: "connect" },
          askers: waiting,
          fromList: false,
        },
      },
      test.runtime,
    );

    for (const tell of waiting) expect(tell).toHaveBeenCalledTimes(1);
  });

  it("ends the attempt on github-accounts and opens the list for everyone who waits, also once the pressed view is gone", async () => {
    const waiting = [vi.fn(), vi.fn()];
    const test = githubHarness({ redeemResult: { kind: "github-accounts" } });
    let lives = true;
    await beginConnector(
      {
        ...githubPress(test, vi.fn()),
        target: {
          kind: "github",
          row: OWN_ROW,
          trip: { trip: "connect" },
          askers: waiting,
          fromList: false,
        },
        lifetime: () => lives,
      },
      test.runtime,
    );
    lives = false;

    await hasRedeemed(test);

    await waitForBroker(() => expect(test.lists).toHaveLength(1));
    expect(test.lists[0]).toEqual({
      environmentId: ENVIRONMENT_ID,
      askers: waiting,
    });
    expect(returnView(INSTALL_KEY)).toBeNull();
    expect(test.store.records.size).toBe(0);
    expect(test.writes).toContain("grants");
    for (const tell of waiting) expect(tell).not.toHaveBeenCalled();
  });

  it("keeps the attempt open on github-switch, brings the row into sight and sends Switch once", async () => {
    const test = githubHarness({ redeemResult: SWITCH_QUESTION });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION),
    );
    expect(test.writes).toContain(`show:${ENVIRONMENT_ID}`);
    expect(test.store.records.size).toBe(1);

    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");
    returnActions(view).submit({ kind: "github-switch" });
    returnActions(view).submit({ kind: "github-switch" });

    await waitForBroker(() => expect(posts(test, "/choose")).toHaveLength(1));
    expect(posts(test, "/choose")[0].body).toMatchObject({
      phaseId: PHASE_ID,
      choice: { kind: "github-switch" },
    });
    expect(posts(test, "/start")).toHaveLength(1);
  });

  it("cancels the attempt and sends no choice on Keep", async () => {
    const test = githubHarness({ redeemResult: SWITCH_QUESTION });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state.kind).toBe("github-switch"),
    );
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).cancel();

    await waitForBroker(() => expect(returnView(INSTALL_KEY)).toBeNull());
    expect(posts(test, "/cancel")).toHaveLength(1);
    expect(posts(test, "/choose")).toEqual([]);
  });

  const shows = (test: Harness) =>
    test.writes.filter((write) => write === `show:${ENVIRONMENT_ID}`);

  /**
   * Reads the status `times` over. A read goes out only once the one before it
   * was taken, so every answer but the last is in when this settles.
   */
  async function readStatus(test: Harness, times: number): Promise<void> {
    for (let read = 0; read < times; read += 1) {
      const reads = posts(test, "/status").length;
      await waitForBroker(() => {
        act(() => {
          refreshConnectorReturns();
        });
        expect(posts(test, "/status").length).toBeGreaterThan(reads);
      });
    }
  }

  it("doesn't bring the row into sight again after a status read that failed", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = githubHarness({
      statusResult: SWITCH_QUESTION,
      statusFailures,
    });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: githubSelection(OWN_ROW),
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });
    await restoreConnectorReturns(test.runtime, test.press.cloud);
    expect(shows(test)).toHaveLength(1);

    statusFailures.push("lost");
    // The one that fails, the one that asks again, and one to see that in.
    await readStatus(test, 3);

    expect(statusFailures).toEqual([]);
    expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION);
    expect(shows(test)).toHaveLength(1);
  });

  it("brings the row into sight once when a status read brings the question for a lost claim", async () => {
    const test = githubHarness({
      lostRedeem: true,
      statusResult: SWITCH_QUESTION,
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION),
    );
    await readStatus(test, 2);

    expect(shows(test)).toHaveLength(1);
  });

  it("asks the question again after the app restarted, and brings the row into sight", async () => {
    const test = githubHarness({ statusResult: SWITCH_QUESTION });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: githubSelection(OWN_ROW),
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION);
    expect(test.writes).toContain(`show:${ENVIRONMENT_ID}`);
    expect(posts(test, "/start")).toEqual([]);
  });

  it("says a wrong return code in GitHub's words", async () => {
    const test = githubHarness({
      previewError: {
        statusCode: 400,
        code: "connector_return_invalid",
        reason: "wrong_code",
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    render(<ReturnPanel catalogueId="github" />);

    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });

    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(
        "This code doesn’t match this connection. Check the code in your browser.",
      ),
    );
  });

  it("ends the attempt with the update line and reads no status after a redeem refused with 409 connector_app_update_required", async () => {
    const test = githubHarness({
      redeemRefusal: {
        statusCode: 409,
        code: "connector_app_update_required",
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    const attemptId = ownedAttempts().at(0) ?? "";

    expect(deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) })).toBe(
      true,
    );

    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.line).toBe(
        "Update Traycer to connect GitHub.",
      ),
    );
    const reads = posts(test, "/status").length;
    act(() => {
      refreshConnectorReturns();
    });
    expect(posts(test, "/status")).toHaveLength(reads);
    expect(posts(test, "/redeem")).toHaveLength(1);
    expect(test.store.records.size).toBe(0);
  });

  it.each([
    { title: "the account list", result: { kind: "github-accounts" } },
    { title: "a connection", result: githubConnectedResult(COMMITTED) },
    { title: "a request sent to an owner", result: GITHUB_AWAITING_RESULT },
    {
      title: "a refusal",
      result: {
        kind: "refused",
        code: "connector_access_denied",
        reason: null,
      },
    },
    { title: "the question about another user", result: SWITCH_QUESTION },
  ])("says once that the person is back, with $title", async ({ result }) => {
    const test = githubHarness({
      redeemResult: result,
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    expect(test.returned).toEqual([]);

    await hasRedeemed(test);

    await waitForBroker(() => expect(test.returned).toEqual([ENVIRONMENT_ID]));
  });

  it("says nobody is back when the trip ran out", async () => {
    const test = githubHarness({
      redeemResult: {
        kind: "refused",
        code: "connector_state_expired",
        reason: null,
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);

    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state.kind).toBe("failed"),
    );
    expect(test.returned).toEqual([]);
  });

  it("says nobody is back for the person's own cancel, though it finds the account connected", async () => {
    const test = githubHarness({
      cancelResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).cancel();

    await waitForBroker(() => expect(returnView(INSTALL_KEY)).toBeNull());
    expect(test.writes).toContain("refresh:true");
    expect(test.returned).toEqual([]);
  });

  it("says once that the person is back, also for an answer in a new phase", async () => {
    let phaseId = PHASE_ID;
    // Not `githubHarness`, whose copy of the options would read the phase once.
    const test = harness({
      row: OWN_ROW,
      capabilities: GITHUB_CAPABILITIES,
      lostRedeem: true,
      statusResult: SWITCH_QUESTION,
      get statusPhaseId() {
        return phaseId;
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION),
    );

    await readStatus(test, 3);
    expect(test.returned).toEqual([ENVIRONMENT_ID]);

    phaseId = "55555555-5555-4555-8555-555555555555";
    await readStatus(test, 3);

    expect(test.returned).toEqual([ENVIRONMENT_ID]);
  });

  it("says the person is back again once the browser was opened again", async () => {
    const test = githubHarness({
      redeemRefusal: { statusCode: 409, code: "connector_return_invalid" },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    await hasRedeemed(test);
    await waitForBroker(() => expect(posts(test, "/status")).toHaveLength(1));
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)).toMatchObject({
        busy: false,
        state: { kind: "waiting" },
      }),
    );
    expect(test.returned).toEqual([ENVIRONMENT_ID]);
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).submit({ kind: "open" });
    await waitForBroker(() => expect(test.writes).toHaveLength(2));
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.busy).toBe(false),
    );
    deliverConnectorReturn({
      attemptId: ownedAttempts().at(0) ?? "",
      receipt: "I".repeat(43),
    });

    await waitForBroker(() =>
      expect(test.returned).toEqual([ENVIRONMENT_ID, ENVIRONMENT_ID]),
    );
  });

  it.each([
    { title: "gets no answer", options: { lostRedeem: true } },
    {
      title: "is refused as expired",
      options: {
        redeemRefusal: { statusCode: 409, code: "connector_state_expired" },
      },
    },
  ])("says nobody is back for a claim that $title", async ({ options }) => {
    const test = githubHarness(options);
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);
    await readStatus(test, 2);

    expect(test.returned).toEqual([]);
  });

  it.each([
    "connector_app_update_required",
    "github_connect_required",
    "connector_callback_forbidden",
  ])("counts a return for a claim that is refused with %s", async (code) => {
    const test = githubHarness({
      redeemRefusal: { statusCode: 409, code },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);

    await waitForBroker(() => expect(test.returned).toEqual([ENVIRONMENT_ID]));
  });

  it("says nobody is back for an answer to the start itself", async () => {
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });

    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    expect(test.writes).toContain("refresh:true");
    expect(test.returned).toEqual([]);
  });

  describe("a refused GitHub install claim", () => {
    const MISMATCH = {
      kind: "refused",
      code: "github_identity_mismatch",
      reason: null,
    } as const;

    /** Presses, and hands the test the exact view the failure publishes. */
    async function failingPress(test: Harness) {
      const { promise, resolve } = Promise.withResolvers<ReturnView>();
      await beginConnector(
        {
          ...githubPress(test, vi.fn()),
          refused: (_code, _serverId, failed) => {
            if (failed !== null) resolve(failed);
          },
        },
        test.runtime,
      );
      return { failed: promise };
    }

    /** Hands the browser's receipt to the one attempt the press owns. */
    function claim() {
      const attemptId = ownedAttempts().at(0) ?? "";
      expect(
        deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) }),
      ).toBe(true);
    }

    it.each([
      {
        title: "names the linked login when the refusal carries it",
        result: { ...MISMATCH, linkedLogin: "octo-1" },
        line: "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.",
      },
      {
        title: "says an owner is required",
        result: {
          kind: "refused",
          code: "github_owner_required",
          reason: null,
        } as const,
        line: "Only an owner of this account on GitHub can connect it here.",
      },
    ])("$title", async ({ result, line }) => {
      const test = githubHarness({ redeemResult: result });
      const press = await failingPress(test);

      claim();

      expect((await press.failed).line).toBe(line);
    });

    it("starts nothing when the prepare is refused with the mismatch code", async () => {
      const test = githubHarness({
        prepareAnswer: {
          status: 409,
          body: {
            statusCode: 409,
            error: "refused",
            code: "github_identity_mismatch",
          },
        },
      });

      const press = await failingPress(test);

      expect((await press.failed).line).toBe("Couldn't connect");
      expect(posts(test, "/start")).toEqual([]);
    });
  });

  it("never starts a native GitHub row through the generic service path", async () => {
    const test = githubHarness({});

    await beginConnector(
      {
        ...test.press,
        name: "GitHub",
        target: { kind: "service", row: OWN_ROW },
      },
      test.runtime,
    );

    expect(test.requests.filter(({ method }) => method === "POST")).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });

  it.each([
    {
      title: "a GitHub toolset address",
      url: "https://api.githubcopilot.com/mcp/",
    },
    {
      title: "a custom toolset address",
      url: "https://api.githubcopilot.com/mcp/x/repos/readonly",
    },
  ])(
    "refuses a custom server on $title before it reads capabilities",
    async ({ url }) => {
      const test = harness({
        customServer: {
          serverId: SERVER_ID,
          url,
          updatedAt: Date.parse("2026-12-19T00:00:00.000Z"),
        },
      });

      await beginConnector(
        {
          ...test.press,
          name: "Custom MCP",
          target: {
            kind: "custom",
            serverId: SERVER_ID,
            updatedAt: "2026-12-19T00:00:00.000Z",
          },
        },
        test.runtime,
      );

      expect(
        test.requests.filter(({ path }) => path.endsWith("/capabilities")),
      ).toEqual([]);
      expect(test.requests.filter(({ method }) => method === "POST")).toEqual(
        [],
      );
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
        [],
      );
    },
  );
});

describe("a service that changed before its start", () => {
  interface Offer {
    readonly toolsStatus: "connected" | "disconnected";
    readonly serverId: string;
    readonly updatedAt: string;
    readonly eventsStatus: "awaiting_approval" | "disconnected";
    readonly installId: string;
    readonly generation: string;
    readonly revision: number;
  }

  const OFFERED: Offer = {
    toolsStatus: "disconnected",
    serverId: SERVER_ID,
    updatedAt: "2026-12-19T00:00:00.000Z",
    eventsStatus: "disconnected",
    installId: "77777777-7777-4777-8777-777777777777",
    generation: "88888888-8888-4888-8888-888888888888",
    revision: 3,
  };
  const OTHER_ID = "99999999-9999-4999-8999-999999999999";
  const target = connectorKey(ENVIRONMENT_ID, "atlassian", null);

  function offerRow(offer: Offer): EnvironmentConnectorSummary {
    const { serverId, installId } = offer;
    return {
      catalogueId: "atlassian",
      tools: { status: offer.toolsStatus, serverId },
      events: {
        status: offer.eventsStatus,
        installs: [
          {
            id: installId,
            environmentId: ENVIRONMENT_ID,
            provider: "jira",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: offer.eventsStatus,
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: { serverId, updatedAt: offer.updatedAt },
        install: {
          installKey: installId,
          ownershipGeneration: offer.generation,
          credentialRevision: offer.revision,
        },
      },
    };
  }

  const offered = offerRow(OFFERED);
  const moved = (change: Partial<Offer>) => [
    offerRow({ ...OFFERED, ...change }),
  ];

  /** Presses Connect on the offered row while the start's own read finds `admittedRows`. */
  async function pressOver(
    admittedRows: readonly EnvironmentConnectorSummary[],
  ) {
    const test = harness({ row: offered, admittedRows });
    await beginConnector({ ...test.press, name: "Atlassian" }, test.runtime);
    return test;
  }

  it("starts when its own read finds it unchanged", async () => {
    const test = await pressOver([offered]);

    expect(returnView(target)?.state.kind).toBe("waiting");
    expect(test.writes).toContain(`open:${LAUNCH_NONCE}`);
  });

  it.each([
    { change: "the service was removed", admittedRows: [] },
    {
      change: "tools are no longer offered",
      admittedRows: [{ ...offered, tools: null }],
    },
    {
      change: "events are no longer offered",
      admittedRows: [
        {
          ...offered,
          events: null,
        },
      ],
    },
    {
      change: "the tools status moved",
      admittedRows: moved({ toolsStatus: "connected" }),
    },
    {
      change: "the events status moved",
      admittedRows: moved({ eventsStatus: "awaiting_approval" }),
    },
    {
      change: "the tools server moved",
      admittedRows: moved({ serverId: OTHER_ID }),
    },
    {
      change: "the tools revision moved",
      admittedRows: moved({ updatedAt: "2026-12-19T00:05:00.000Z" }),
    },
    {
      change: "the install moved",
      admittedRows: moved({ installId: OTHER_ID }),
    },
    {
      change: "the install's ownership moved",
      admittedRows: moved({ generation: OTHER_ID }),
    },
    {
      change: "the install's revision moved",
      admittedRows: moved({ revision: 4 }),
    },
  ])(
    "refuses with the changed line and sends nothing when $change",
    async ({ admittedRows }) => {
      const test = await pressOver(admittedRows);

      await waitForBroker(() =>
        expect(returnView(target)?.line).toBe(
          "This connector changed. Try again.",
        ),
      );
      expect(test.requests.map(({ path }) => path.split("/").at(-1))).toEqual([
        "connector-services",
      ]);
      expect(test.writes).toEqual(["refresh:false"]);
    },
  );
});

describe("the reread before a Try again line", () => {
  const refusedWith = (code: string) => ({
    status: 409,
    body: { statusCode: 409, error: "refused", code },
  });

  it.each([
    { code: "revision_conflict", line: "This connector changed. Try again." },
    {
      code: "connector_not_ready",
      line: "This connector isn’t ready to connect. Try again.",
    },
  ])(
    "ignores a Cancel, a late return and a second press for $code, then shows its line",
    async ({ code, line }) => {
      const gate = Promise.withResolvers<void>();
      const test = harness({
        prepareAnswer: refusedWith(code),
        rereadGate: gate.promise,
      });
      const refused = vi.fn<ConnectorPress["refused"]>();
      const press = { ...test.press, refused };
      await beginConnector(press, test.runtime);
      const sent = test.requests.length;

      const rereading = returnView(key);
      if (rereading === null) throw new Error("The attempt is gone.");
      expect(rereading.state.kind).toBe("rereading");
      expect(rereading.line).toBeNull();
      returnActions(rereading).cancel();
      const attemptId = test.requests
        .map(({ body }) => bodyField(body, "attemptId"))
        .find((id) => id !== null);
      // The window knows the ended attempt, and its late return does nothing.
      expect(
        deliverConnectorReturn({
          attemptId: attemptId ?? "",
          receipt: "R".repeat(43),
        }),
      ).toBe(true);
      await beginConnector(press, test.runtime);
      expect(returnView(key)).toBe(rereading);
      expect(refused).not.toHaveBeenCalled();

      gate.resolve();
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("failed"),
      );
      expect(returnView(key)?.line).toBe(line);
      expect(refused).toHaveBeenCalledExactlyOnceWith(
        code,
        null,
        returnView(key),
      );
      expect(test.requests).toHaveLength(sent);
    },
  );

  it("shows the line when the reread itself fails", async () => {
    const test = harness({
      prepareAnswer: refusedWith("revision_conflict"),
      rereadGate: Promise.reject(new Error("The reread failed.")),
    });
    await beginConnector(test.press, test.runtime);

    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
    expect(returnView(key)?.line).toBe("This connector changed. Try again.");
  });

  it("hands Copy link back while the reread is still held", async () => {
    const gate = Promise.withResolvers<void>();
    const test = harness({
      relaunchAnswer: refusedWith("connector_state_expired"),
      statusResult: {
        kind: "refused",
        code: "revision_conflict",
        reason: null,
      },
      rereadGate: gate.promise,
    });
    const copied = vi.fn<(nonce: string | null) => void>();
    await beginConnector(test.press, {
      ...test.runtime,
      copyLaunch: async (nonce) => copied(await nonce),
    });
    const waiting = returnView(key);
    if (waiting === null) throw new Error("The attempt is gone.");

    returnActions(waiting).submit({ kind: "copy" });

    await waitForBroker(() => expect(copied).toHaveBeenCalledWith(null));
    expect(returnView(key)?.state.kind).toBe("rereading");
    gate.resolve();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
  });

  it("still reports a start refused after its press went stale", async () => {
    let current = true;
    const test = harness({
      onStart: () => {
        current = false;
      },
      startAnswer: refusedWith("revision_conflict"),
    });
    await beginConnector(
      { ...test.press, current: () => current },
      test.runtime,
    );

    await waitForBroker(() =>
      expect(returnView(key)?.line).toBe("This connector changed. Try again."),
    );
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });
});

const sentTo = (test: Harness, suffix: string) =>
  test.requests.filter(({ path }) => path.endsWith(suffix));

/** The attempt the last prepare named, which is the one now under way. */
function preparedAttempt(test: Harness): string {
  const id = bodyField(sentTo(test, "/prepare").at(-1)?.body, "attemptId");
  if (id === null) throw new Error("Nothing was prepared.");
  return id;
}

// Broker reads and writes have no DOM mutation to wake a waiting check.
function waitForBroker<T>(check: () => T) {
  return vi.waitFor(check, { interval: 5 });
}

async function settled(test: Harness): Promise<void> {
  await waitForBroker(() => expect(test.runtime.client.isMutating()).toBe(0));
}

const DENIED = {
  kind: "refused",
  code: "connector_access_denied",
  reason: null,
};

// Any web page can open the link this comes from.
describe("the return page's Try again", () => {
  const tryAgain = (attemptId: string) =>
    deliverConnectorReturn({ attemptId, receipt: null });

  function retryable() {
    const options: {
      statusResult: unknown;
      otherAttemptIds: readonly string[];
    } = { statusResult: { kind: "waiting" }, otherAttemptIds: [] };
    const test = harness(options);
    /** The server ends the open attempt, and a read finds that out. */
    const end = async () => {
      options.statusResult = DENIED;
      refreshConnectorReturns();
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("failed"),
      );
      await settled(test);
      options.statusResult = { kind: "waiting" };
    };
    const startedAgain = async (prepares: number) => {
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("waiting"),
      );
      await settled(test);
      expect(sentTo(test, "/prepare")).toHaveLength(prepares);
      expect(sentTo(test, "/start")).toHaveLength(prepares);
    };
    return { test, options, end, startedAgain };
  }

  async function ended() {
    const fixture = retryable();
    await beginConnector(fixture.test.press, fixture.test.runtime);
    const attemptId = preparedAttempt(fixture.test);
    await fixture.end();
    return { ...fixture, attemptId };
  }

  it("starts nothing for an attempt this window never started", async () => {
    const { test } = await ended();
    const sent = test.requests.length;

    expect(tryAgain("99999999-9999-4999-8999-999999999999")).toBe(false);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
    expect(returnView(key)?.state.kind).toBe("failed");
  });

  it("starts the same connector again once, even after that attempt ends too", async () => {
    const { test, attemptId, end, startedAgain } = await ended();

    expect(tryAgain(attemptId)).toBe(true);
    await startedAgain(2);
    const second = preparedAttempt(test);
    expect(second).not.toBe(attemptId);
    expect(sentTo(test, "/prepare").at(-1)?.body).toMatchObject({
      selection: { catalogueId: "slack" },
    });

    await end();
    const sent = test.requests.length;
    expect(tryAgain(attemptId)).toBe(true);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
    expect(returnView(key)?.state.kind).toBe("failed");

    // The second attempt's own page still has its one try.
    expect(tryAgain(second)).toBe(true);
    await startedAgain(3);
  });

  it("is used up by any later attempt for the connector", async () => {
    const { test, attemptId, end } = await ended();
    await beginConnector(test.press, test.runtime);
    await end();
    const sent = test.requests.length;

    expect(tryAgain(attemptId)).toBe(true);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
  });

  it("still works after the failed row is dismissed", async () => {
    const { attemptId, startedAgain } = await ended();
    const view = returnView(key);
    if (view === null) throw new Error("The attempt is gone.");
    dismissFailedReturn(view);
    expect(returnView(key)).toBeNull();

    expect(tryAgain(attemptId)).toBe(true);
    await startedAgain(2);
  });

  it("starts nothing for a connector connected since", async () => {
    const options: { startResult: unknown; readbackRow?: typeof row } = {
      startResult: DENIED,
    };
    const test = harness(options);
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);
    options.readbackRow = installRow("77777777-7777-4777-8777-777777777777", 3);
    const written = test.writes.length;

    expect(tryAgain(attemptId)).toBe(true);
    await settled(test);
    expect(sentTo(test, "/prepare")).toHaveLength(1);
    expect(sentTo(test, "/start")).toHaveLength(1);
    expect(returnView(key)).toBeNull();
    // The list reads the connector again, so its row says it is connected.
    expect(test.writes.slice(written)).toEqual(["refresh:true"]);
  });

  it("starts nothing for a receipt of an ended attempt", async () => {
    const { test, attemptId } = await ended();
    const sent = test.requests.length;

    expect(deliverConnectorReturn({ attemptId, receipt: "A".repeat(43) })).toBe(
      true,
    );
    await settled(test);
    expect(test.requests).toHaveLength(sent);
  });

  it("starts nothing once the sign-in that started the attempt ends", async () => {
    const { test, attemptId } = await ended();
    const sent = test.requests.length;
    test.live.value = false;

    expect(tryAgain(attemptId)).toBe(false);
    retireSignedOutConnections();
    expect(ownedAttempts()).toEqual([]);
    test.live.value = true;
    expect(tryAgain(attemptId)).toBe(false);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
  });

  it("forgets an ended attempt a day after its deadline", async () => {
    vi.useFakeTimers({ now: 0 });
    const test = harness({ startResult: DENIED, expiresAtMs: 60_000 });
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);
    expect(returnView(key)?.state.kind).toBe("failed");
    const sent = test.requests.length;

    await advance(86_400_000 + 59_000);
    expect(ownedAttempts()).toEqual([attemptId]);
    await advance(2_000);
    expect(ownedAttempts()).toEqual([]);
    expect(tryAgain(attemptId)).toBe(false);
    await advance(0);
    expect(test.requests).toHaveLength(sent);
  });

  it("reads an open attempt first and leaves it alone while the server has it", async () => {
    const { test, end } = retryable();
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);
    const sent = test.requests.length;

    expect(tryAgain(attemptId)).toBe(true);
    await waitForBroker(() => expect(sentTo(test, "/status")).toHaveLength(1));
    await settled(test);
    expect(test.requests).toHaveLength(sent + 1);
    expect(returnView(key)?.state.kind).toBe("waiting");

    // The press is spent: an end found later starts nothing by itself.
    await end();
    expect(sentTo(test, "/prepare")).toHaveLength(1);
  });

  it.each([{ kind: "cancelled" }, DENIED])(
    "starts an open attempt again once the server says it ended: $kind",
    async (result) => {
      const { test, options, startedAgain } = retryable();
      await beginConnector(test.press, test.runtime);
      const attemptId = preparedAttempt(test);
      const sent = test.requests.length;
      options.statusResult = result;

      expect(tryAgain(attemptId)).toBe(true);
      await startedAgain(2);
      expect(test.requests.at(sent)?.path).toMatch(
        new RegExp(`/${attemptId}/status$`),
      );
      expect(preparedAttempt(test)).not.toBe(attemptId);
      expect(sentTo(test, "/cancel")).toEqual([]);
    },
  );

  it("starts nothing while another attempt for the connector is open", async () => {
    const earlier = "66666666-6666-4666-8666-666666666666";
    const test = harness({
      statusResults: new Map([[earlier, DENIED]]),
      otherAttemptIds: [earlier],
    });
    for (const attemptId of [earlier, ATTEMPT_ID])
      test.store.records.set(attemptId, slackRecord(attemptId, expiry()));
    await restoreConnectorReturns(test.runtime, test.press.cloud);
    await settled(test);
    const waiting = returnView(key);
    expect(waiting?.state.kind).toBe("waiting");
    const sent = test.requests.length;

    expect(tryAgain(earlier)).toBe(true);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
    expect(returnView(key)).toBe(waiting);
  });
});

describe("Open the page again and Copy link", () => {
  function viewNow(): ReturnView {
    const view = returnView(key);
    if (view === null) throw new Error("The attempt is gone.");
    return view;
  }

  const press = {
    copy: () => returnActions(viewNow()).submit({ kind: "copy" }),
    open: () => returnActions(viewNow()).openAgain(),
  };

  it("gets a new link for the same attempt, five times between the two", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);

    const presses = ["open", "copy", "open", "copy", "open"] as const;
    for (const [index, kind] of presses.entries()) {
      press[kind]();
      await settled(test);
      expect(sentTo(test, "/relaunch")).toHaveLength(index + 1);
    }
    expect(
      test.writes.filter((write) => write.startsWith("open:")),
    ).toHaveLength(4);
    expect(
      test.writes.filter((write) => write.startsWith("copy:")),
    ).toHaveLength(2);
    expect(viewNow().copyLimit).toBe(true);
    press.open();
    press.copy();
    await settled(test);

    expect(
      sentTo(test, "/relaunch").map(({ path }) => path.split("/").at(-2)),
    ).toEqual(presses.map(() => attemptId));
    expect(sentTo(test, "/prepare")).toHaveLength(1);
    expect(sentTo(test, "/start")).toHaveLength(1);
  });

  it.each([
    {
      kind: "open",
      code: "connector_return_limited",
      line: "Connecting is temporarily unavailable. Try again in a few minutes.",
    },
    {
      kind: "copy",
      code: "revision_conflict",
      line: "Finish connecting in the browser where you started.",
    },
    {
      kind: "open",
      code: "revision_conflict",
      line: "Finish connecting in the browser where you started.",
    },
  ] as const)(
    "leaves the attempt waiting when $kind is refused with $code",
    async ({ kind, code, line }) => {
      const test = harness({
        relaunchAnswer: {
          status: 409,
          body: { statusCode: 409, error: "refused", code },
        },
      });
      await beginConnector(test.press, test.runtime);

      press[kind]();
      await settled(test);

      expect(viewNow()).toMatchObject({
        state: { kind: "waiting" },
        busy: false,
        line,
      });
      expect(sentTo(test, "/cancel")).toEqual([]);
      expect(test.store.records.size).toBe(1);
    },
  );

  it("says the browser didn't open until a later open does", async () => {
    const test = harness({});
    let opens = false;
    const runtime: ConnectorRuntime = {
      ...test.runtime,
      openLaunch: () =>
        opens ? Promise.resolve(true) : Promise.reject(new Error("no browser")),
    };
    await beginConnector(test.press, runtime);
    expect(viewNow()).toMatchObject({
      state: { kind: "waiting" },
      browserFailed: true,
    });

    opens = true;
    press.open();
    await settled(test);
    expect(viewNow()).toMatchObject({
      state: { kind: "waiting" },
      browserFailed: false,
    });
    expect(sentTo(test, "/prepare")).toHaveLength(1);
  });
});

/** A promise a test settles when it wants the held answer to arrive. */
function held() {
  return Promise.withResolvers<void>();
}

/** A started Slack attempt over a wire whose answers the test can still change. */
async function startedSlack(options: Partial<HarnessOptions>) {
  const wire: { -readonly [K in keyof HarnessOptions]?: HarnessOptions[K] } = {
    ...options,
  };
  const test = harness(wire);
  await beginConnector(test.press, test.runtime);
  const attemptId = preparedAttempt(test);
  const view = () => {
    const current = returnView(key);
    if (current === null) throw new Error("The attempt is gone.");
    return current;
  };
  /** Waits for the one new attempt, and for nothing more to follow it. */
  const startedOnce = async () => {
    await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
    await settled(test);
    expect(sentTo(test, "/prepare")).toHaveLength(2);
    expect(preparedAttempt(test)).not.toBe(attemptId);
  };
  return { test, wire, attemptId, view, startedOnce };
}

describe("Start again", () => {
  it("cancels this attempt and starts exactly one new one", async () => {
    const { test, view, startedOnce } = await startedSlack({});

    returnActions(view()).restart();
    await startedOnce();

    expect(sentTo(test, "/cancel")).toHaveLength(1);
    expect(view().state.kind).toBe("waiting");
  });

  it("starts one new attempt though a status read was on its way", async () => {
    const read = held();
    const cancel = held();
    const { test, view, startedOnce } = await startedSlack({
      statusGate: read.promise,
      cancelGate: cancel.promise,
    });
    refreshConnectorReturns();
    await waitForBroker(() => expect(sentTo(test, "/status")).toHaveLength(1));

    returnActions(view()).restart();
    await waitForBroker(() => expect(sentTo(test, "/cancel")).toHaveLength(1));
    read.resolve();
    // The app has taken the read's answer in: only the cancel is still out.
    await waitForBroker(() => expect(test.runtime.client.isMutating()).toBe(1));
    cancel.resolve();
    await startedOnce();

    expect(sentTo(test, "/cancel")).toHaveLength(1);
  });
});

describe("a Try again that arrives while the app can't act on it", () => {
  const tryAgain = (attemptId: string) =>
    deliverConnectorReturn({ attemptId, receipt: null });

  it("waits for a Copy link on its way, then reads and starts once", async () => {
    const link = held();
    const { test, wire, attemptId, view, startedOnce } = await startedSlack({
      relaunchGate: link.promise,
    });
    returnActions(view()).submit({ kind: "copy" });
    await waitForBroker(() =>
      expect(sentTo(test, "/relaunch")).toHaveLength(1),
    );

    expect(tryAgain(attemptId)).toBe(true);
    expect(sentTo(test, "/status")).toEqual([]);
    wire.statusResult = DENIED;
    link.resolve();
    await startedOnce();
  });

  it("waits for a typed code being checked, then reads and starts once", async () => {
    const checking = held();
    const { test, wire, attemptId, view, startedOnce } = await startedSlack({
      previewGate: checking.promise,
    });
    returnActions(view()).preview(
      "ABCDEFGH",
      () => true,
      () => undefined,
    );
    await waitForBroker(() => expect(sentTo(test, "/preview")).toHaveLength(1));

    expect(tryAgain(attemptId)).toBe(true);
    wire.statusResult = DENIED;
    checking.resolve();
    await startedOnce();
  });

  it.each(["the automatic read", "Refresh"])(
    "holds over a lost status read until %s says it ended",
    async (by) => {
      vi.useFakeTimers({ now: 0 });
      const { test, attemptId, view } = await startedSlack({
        statusFailures: ["lost"],
        statusResult: DENIED,
      });

      expect(tryAgain(attemptId)).toBe(true);
      await advance(0);
      expect(view().state.kind).toBe("pending");
      expect(sentTo(test, "/prepare")).toHaveLength(1);

      if (by === "Refresh") {
        returnActions(view()).refresh();
        await advance(0);
      } else {
        await advance(3_000);
      }
      await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
      expect(sentTo(test, "/status")).toHaveLength(2);
      expect(sentTo(test, "/prepare")).toHaveLength(2);
    },
  );

  it("holds over a read that finds the claim undecided, and starts once when it ended", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test, wire, attemptId, view } = await startedSlack({
      statusResult: { kind: "pending" },
    });

    expect(tryAgain(attemptId)).toBe(true);
    await advance(0);
    expect(view().state.kind).toBe("pending");
    expect(sentTo(test, "/prepare")).toHaveLength(1);

    wire.statusResult = { kind: "cancelled" };
    await advance(3_000);
    await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
    expect(sentTo(test, "/prepare")).toHaveLength(2);
  });

  it("starts once after the reread that follows a changed connector", async () => {
    const reread = held();
    const { test, wire, attemptId, view, startedOnce } = await startedSlack({
      rereadGate: reread.promise,
    });
    wire.statusResult = {
      kind: "refused",
      code: "revision_conflict",
      reason: null,
    };
    refreshConnectorReturns();
    await waitForBroker(() => expect(view().state.kind).toBe("rereading"));

    expect(tryAgain(attemptId)).toBe(true);
    expect(sentTo(test, "/prepare")).toHaveLength(1);
    wire.statusResult = { kind: "waiting" };
    reread.resolve();
    await startedOnce();
  });

  it("is dropped by Cancel", async () => {
    const link = held();
    const { test, attemptId, view } = await startedSlack({
      relaunchGate: link.promise,
    });
    returnActions(view()).submit({ kind: "copy" });
    await waitForBroker(() =>
      expect(sentTo(test, "/relaunch")).toHaveLength(1),
    );
    expect(tryAgain(attemptId)).toBe(true);

    returnActions(view()).cancel();
    link.resolve();
    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await settled(test);

    expect(sentTo(test, "/cancel")).toHaveLength(1);
    expect(sentTo(test, "/prepare")).toHaveLength(1);
  });
});

describe("Try again after the app restarted", () => {
  const BOTS = installRow("77777777-7777-4777-8777-777777777777", 3);
  const WITH_TOOLS: EnvironmentConnectorSummary = {
    ...BOTS,
    tools: { status: "connected", serverId: SERVER_ID },
    actionSnapshot: {
      ...BOTS.actionSnapshot,
      tools: { serverId: SERVER_ID, updatedAt: "2026-12-12T08:30:00.000Z" },
    },
  };

  /** A saved attempt the server has since refused, then its page's Try again. */
  async function retried(
    service: EnvironmentConnectorSummary,
    part: "events" | "combined",
    events: "connected" | "disconnected",
    statusResult: unknown,
  ) {
    const test = harness({ row: service, statusResult });
    const saved = slackRecord(ATTEMPT_ID, expiry());
    test.store.records.set(ATTEMPT_ID, {
      ...saved,
      selection: {
        ...saved.selection,
        part,
        offer: { tools: service.tools?.status ?? null, events },
        actionSnapshot: service.actionSnapshot,
      },
    });
    await restoreConnectorReturns(test.runtime, test.press.cloud);
    await settled(test);
    expect(
      deliverConnectorReturn({ attemptId: ATTEMPT_ID, receipt: null }),
    ).toBe(true);
    await settled(test);
    return test;
  }

  it.each([
    { part: "events", service: BOTS },
    { part: "combined", service: WITH_TOOLS },
  ] as const)(
    "starts a reconnect again though Slack reads as connected: $part",
    async ({ part, service }) => {
      const test = await retried(service, part, "connected", DENIED);

      await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(1));
      expect(sentTo(test, "/prepare")).toHaveLength(1);
    },
  );

  it.each([
    { name: "failed", result: DENIED },
    {
      name: "expired",
      result: {
        kind: "refused",
        code: "connector_state_expired",
        reason: null,
      },
    },
  ])(
    "lets a fresh first connection replace a $name plain attempt",
    async ({ result }) => {
      const test = await retried(BOTS, "events", "disconnected", result);

      expect(sentTo(test, "/prepare")).toEqual([]);
      expect(sentTo(test, "/start")).toEqual([]);
      expect(returnView(key)).toBeNull();
    },
  );
});

describe("waiting bots and followers on an open attempt", () => {
  const BOT_A: ConnectorBotKey = {
    taskId: "task-1",
    botOwnerKey: "owner-1",
    botChatId: "chat-1",
  };
  const BOT_B: ConnectorBotKey = {
    taskId: "task-1",
    botOwnerKey: "owner-2",
    botChatId: "chat-2",
  };
  const COMMITTED = installRow("77777777-7777-4777-8777-777777777777", 3);

  const offered = { ...row, catalogueId: "gitlab" } as const;
  const alreadyConnected: EnvironmentConnectorSummary = {
    ...offered,
    events: {
      status: "connected",
      installs: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          environmentId: ENVIRONMENT_ID,
          provider: "gitlab",
          vendorAccountId: "another-gitlab-account",
          vendorAccountLabel: "Another account",
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: COMMITTED.actionSnapshot,
  };
  const gitlabKey = connectorKey(ENVIRONMENT_ID, "gitlab", null);
  const capabilities = {
    ...DEFAULT_CAPABILITIES,
    providers: ["gitlab"],
    fixedMcpCatalogueIds: [],
  };

  it.each(["direct", "following Settings"])(
    "keeps a GitLab bot waiting through another account's fresh connected read (%s)",
    async (way) => {
      const active = watchServiceReads();
      const test = harness({ row: offered, capabilities });
      const press = { ...test.press, name: "GitLab" };
      const ended = vi.fn<NonNullable<ConnectorPress["ended"]>>();
      if (way === "following Settings") {
        await beginConnector(press, test.runtime);
        expect(active.size).toBe(1);
      }
      await beginConnector({ ...press, bot: BOT_A, ended }, test.runtime);
      await settled(test);
      expect(returnView(gitlabKey)?.state.kind).toBe("waiting");
      for (const listener of active)
        listener(test.runtime.client, ENVIRONMENT_ID, VIEWER_ID, {
          connectors: [alreadyConnected],
        });
      expect(ended).not.toHaveBeenCalled();
      expect(returnView(gitlabKey)?.state.kind).toBe("waiting");
      expect(returnView(gitlabKey)?.bots).toEqual([BOT_A]);
    },
  );

  it("refuses initial GitLab admission when the fresh row is already connected, without ending the bot as connected", async () => {
    const test = harness({ row: alreadyConnected, capabilities });
    const ended = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const refused = vi.fn<ConnectorPress["refused"]>();

    await beginConnector(
      {
        ...test.press,
        name: "GitLab",
        bot: BOT_A,
        ended,
        refused,
      },
      test.runtime,
    );

    await settled(test);
    expect(refused).toHaveBeenCalledWith(
      "revision_conflict",
      null,
      expect.objectContaining({ state: { kind: "failed" } }),
    );
    expect(ended).not.toHaveBeenCalled();
    expect(sentTo(test, "/prepare")).toEqual([]);
    expect(sentTo(test, "/start")).toEqual([]);
  });

  it.each(["direct", "following Settings"])(
    "does not end a GitLab bot as connected when Try again finds another account (%s)",
    async (way) => {
      const liveOptions: {
        statusResult?: unknown;
        readbackRow?: EnvironmentConnectorSummary;
        row: EnvironmentConnectorSummary;
        capabilities: unknown;
      } = { row: offered, capabilities };
      const test = harness(liveOptions);
      const ended = vi.fn<NonNullable<ConnectorPress["ended"]>>();
      const refused = vi.fn<ConnectorPress["refused"]>();
      if (way === "following Settings")
        await beginConnector({ ...test.press, name: "GitLab" }, test.runtime);
      await beginConnector(
        { ...test.press, name: "GitLab", bot: BOT_A, ended, refused },
        test.runtime,
      );
      liveOptions.statusResult = DENIED;
      act(() => refreshConnectorReturns());
      await waitForBroker(() =>
        expect(returnView(gitlabKey)?.state.kind).toBe("failed"),
      );
      const failed = returnView(gitlabKey);
      if (failed === null) throw new Error("The failed GitLab attempt is gone");

      liveOptions.readbackRow = alreadyConnected;
      const preparesBefore = sentTo(test, "/prepare").length;
      const startsBefore = sentTo(test, "/start").length;

      returnActions(failed).again();
      await settled(test);
      expect(ended).not.toHaveBeenCalled();
      expect(refused).toHaveBeenLastCalledWith(
        "revision_conflict",
        null,
        expect.objectContaining({ state: { kind: "failed" } }),
      );
      expect(sentTo(test, "/prepare")).toHaveLength(preparesBefore);
      expect(sentTo(test, "/start")).toHaveLength(startsBefore);
    },
  );

  async function finishConnected(
    test: Harness,
    wire: {
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    },
  ): Promise<void> {
    await settled(test);
    wire.readbackRow = COMMITTED;
    wire.redeemResult = {
      kind: "connected",
      actionSnapshot: COMMITTED.actionSnapshot,
      githubLink: null,
    };
    expect(
      deliverConnectorReturn({
        attemptId: preparedAttempt(test),
        receipt: "A".repeat(43),
      }),
    ).toBe(true);
    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await settled(test);
  }

  it("tells a bot press it connected after its settings closed, and not a closed press without a bot", async () => {
    const wire: {
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    } = {};
    const test = harness(wire);
    let open = true;
    const botEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const pageEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_A,
        ended: botEnded,
      },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        ended: pageEnded,
      },
      test.runtime,
    );
    open = false;

    await finishConnected(test, wire);

    expect(botEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
    expect(pageEnded).not.toHaveBeenCalled();
  });

  it("joins a second bot onto the open attempt with one browser launch, and tells both when connected", async () => {
    const wire: {
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    } = {};
    const test = harness(wire);
    const firstEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const secondEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      { ...test.press, bot: BOT_A, ended: firstEnded },
      test.runtime,
    );
    await beginConnector(
      { ...test.press, bot: BOT_B, ended: secondEnded },
      test.runtime,
    );

    expect(returnView(key)?.bots).toEqual([BOT_A, BOT_B]);
    expect(
      test.writes.filter((write) => write.startsWith("open:")),
    ).toHaveLength(1);
    expect(sentTo(test, "/start")).toHaveLength(1);

    await finishConnected(test, wire);

    expect(firstEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
    expect(secondEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
  });

  it("tells every waiting bot when the open attempt is cancelled after settings closed", async () => {
    const test = harness({});
    let open = true;
    const firstEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const secondEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_A,
        ended: firstEnded,
      },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_B,
        ended: secondEnded,
      },
      test.runtime,
    );
    await settled(test);
    open = false;
    const waiting = returnView(key);
    if (waiting === null) throw new Error("The attempt is gone.");

    returnActions(waiting).cancel();
    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await settled(test);

    expect(firstEnded).toHaveBeenCalledExactlyOnceWith("cancelled", true);
    expect(secondEnded).toHaveBeenCalledExactlyOnceWith("cancelled", true);
  });

  it("tells a live follower why the attempt failed, and skips a closed follower", async () => {
    const { test, wire } = await startedSlack({});
    let closedFollowerOpen = true;
    const openRefused = vi.fn<ConnectorPress["refused"]>();
    const closedRefused = vi.fn<ConnectorPress["refused"]>();
    await beginConnector(
      { ...test.press, lifetime: () => true, refused: openRefused },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => closedFollowerOpen,
        refused: closedRefused,
      },
      test.runtime,
    );
    await settled(test);
    closedFollowerOpen = false;

    wire.statusResult = DENIED;
    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
    await settled(test);

    expect(openRefused).toHaveBeenCalledExactlyOnceWith(
      "connector_access_denied",
      null,
      returnView(key),
    );
    expect(closedRefused).not.toHaveBeenCalled();
  });

  it("keeps the waiting bots across Try again on a failed attempt and tells them when the retry connects", async () => {
    const wire: {
      statusResult?: unknown;
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    } = {};
    const test = harness(wire);
    let open = true;
    const firstEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const secondEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_A,
        ended: firstEnded,
      },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_B,
        ended: secondEnded,
      },
      test.runtime,
    );
    await settled(test);
    open = false;

    wire.statusResult = DENIED;
    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
    await settled(test);
    const failed = returnView(key);
    if (failed === null) throw new Error("The failed attempt is gone.");

    wire.statusResult = { kind: "waiting" };
    returnActions(failed).again();
    await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
    await settled(test);
    expect(returnView(key)?.bots).toEqual([BOT_A, BOT_B]);

    await finishConnected(test, wire);

    expect(firstEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
    expect(secondEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
  });
});

describe("adding a bot to another Discord server", () => {
  const firstKey = "77777777-7777-4777-8777-777777777777";
  const secondKey = "99999999-9999-4999-8999-999999999999";
  const trip = {
    bot: { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "chat-1" },
    waitingId: "55555555-5555-4555-8555-555555555555",
    botName: "Triage Bot",
    serverId: null,
  };
  const capabilities = {
    version: 1,
    providers: ["discord"],
    fixedMcpCatalogueIds: [],
  };

  function install(installKey: string) {
    return {
      installKey,
      ownershipGeneration: "88888888-8888-4888-8888-888888888888",
      credentialRevision: 1,
    };
  }

  /** Discord's row, which names one of the servers connected. */
  function discordRow(installKey: string): EnvironmentConnectorSummary {
    return {
      catalogueId: "discord",
      tools: null,
      events: {
        status: "connected",
        installs: [
          {
            id: installKey,
            environmentId: ENVIRONMENT_ID,
            provider: "discord",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "connected",
            statusReason: null,
          },
        ],
      },
      actionSnapshot: { tools: null, install: install(installKey) },
    };
  }

  function anotherServer(
    test: Harness,
    server: {
      readonly install: DiscordServer["install"];
      readonly state: "connected" | "removed";
    } | null,
  ): ConnectorPress {
    return {
      ...test.press,
      name: "Discord",
      target: {
        kind: "service",
        row: discordRow(firstKey),
        reconnect: true,
        discord: { server, trip },
      },
    };
  }

  function preparedBody(test: Harness): unknown {
    return test.requests.find(({ path }) => path.endsWith("/discord/prepare"))
      ?.body;
  }

  // The row says "connected" about the first server throughout.
  it.each([
    { page: "a new server", server: null, events: "disconnected" },
    {
      page: "a removed server",
      server: { install: install(secondKey), state: "removed" as const },
      events: "disconnected",
    },
    {
      page: "a connected server",
      server: { install: install(secondKey), state: "connected" as const },
      events: "connected",
    },
  ])(
    "tells Discord's page the bot and how $page stands, and saves neither the bot",
    async ({ server, events }) => {
      const test = harness({
        row: discordRow(firstKey),
        capabilities: { ...capabilities, discordBots: true },
      });

      await beginConnector(anotherServer(test, server), test.runtime);

      expect(preparedBody(test)).toMatchObject({
        selection: {
          catalogueId: "discord",
          part: "events",
          offer: { tools: null, events },
          actionSnapshot: { tools: null, install: server?.install ?? null },
          discord: { waitingId: trip.waitingId, botName: trip.botName },
        },
      });
      const saved = [...test.store.records.values()].at(0);
      expect(saved?.selection.catalogueId).toBe("discord");
      expect(saved?.selection).not.toHaveProperty("discord");
    },
  );

  it.each([
    { page: "a new server", install: null, events: "disconnected" as const },
    {
      page: "a removed server",
      install: install(secondKey),
      events: "disconnected" as const,
    },
    {
      page: "a connected server",
      install: install(secondKey),
      events: "connected" as const,
    },
  ])(
    "starts the page for $page again after a restart found it failed",
    async ({ install: saved, events }) => {
      const test = harness({
        row: discordRow(firstKey),
        capabilities: { ...capabilities, discordBots: true },
        statusResult: {
          kind: "refused",
          code: "connector_access_denied",
          reason: null,
        },
      });
      test.store.records.set(ATTEMPT_ID, {
        ...slackRecord(ATTEMPT_ID, expiry()),
        provider: "discord",
        selection: {
          catalogueId: "discord",
          part: "events",
          serverId: null,
          offer: { tools: null, events },
          actionSnapshot: { tools: null, install: saved },
        },
      });
      const discordKey = connectorKey(ENVIRONMENT_ID, "discord", null);
      await restoreConnectorReturns(test.runtime, test.press.cloud);
      await waitForBroker(() =>
        expect(returnView(discordKey)?.state.kind).toBe("failed"),
      );
      const failed = returnView(discordKey);
      if (failed === null) throw new Error("the attempt has no view");
      // Which of the environment's servers the row to show it in is.
      expect(failed.discordInstall).toBe(saved?.installKey ?? null);

      act(() => returnActions(failed).again());

      await waitForBroker(() =>
        expect(preparedBody(test)).toMatchObject({
          selection: {
            catalogueId: "discord",
            offer: { tools: null, events },
            actionSnapshot: { tools: null, install: saved },
          },
        }),
      );
    },
  );

  it("opens nothing on a service that would replace the first server", async () => {
    const test = harness({ row: discordRow(firstKey), capabilities });
    const refused = vi.fn();

    await beginConnector(
      { ...anotherServer(test, null), refused },
      test.runtime,
    );

    // With the failed view, which the row draws.
    expect(refused).toHaveBeenCalledWith(
      "connector_return_unavailable",
      null,
      expect.objectContaining({ state: { kind: "failed" } }),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });

  it("ends the trip on a server the row does not name", async () => {
    const test = harness({
      row: discordRow(firstKey),
      // The row read back names one server, which needn't be the new one.
      readbackRow: discordRow(firstKey),
      capabilities: { ...capabilities, discordBots: true },
      startResult: {
        kind: "connected",
        actionSnapshot: { tools: null, install: install(secondKey) },
        githubLink: null,
      },
    });
    const ended = vi.fn();

    await beginConnector({ ...anotherServer(test, null), ended }, test.runtime);

    expect(ended).toHaveBeenCalledWith("connected", false);
    expect(
      returnView(connectorKey(ENVIRONMENT_ID, "discord", null)),
    ).toBeNull();
  });

  it("reads the servers before the trip ends, whichever page it began on", async () => {
    const test = harness({
      row: discordRow(firstKey),
      readbackRow: discordRow(firstKey),
      capabilities: { ...capabilities, discordBots: true },
      startResult: {
        kind: "connected",
        actionSnapshot: { tools: null, install: install(secondKey) },
        githubLink: null,
      },
    });

    await beginConnector(
      { ...anotherServer(test, null), needsBots: false },
      test.runtime,
    );

    expect(test.writes).toContain("refresh:true");
    expect(test.writes).not.toContain("refresh:started");
  });
});

describe("a trip for bots' own Teams apps", () => {
  const TEAMS_KEY = connectorKey(ENVIRONMENT_ID, "teams", null);
  const TEAMS_ROW: EnvironmentConnectorSummary = {
    catalogueId: "teams",
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: { tools: null, install: null },
  };
  const BOT_ADDRESS = "bot-address-1";

  function teamsTrip(
    teamsOwnApps: boolean,
    statusResult: { readonly kind: string } | undefined,
  ) {
    const test = harness({
      row: TEAMS_ROW,
      capabilities: {
        version: 1,
        providers: ["teams"],
        fixedMcpCatalogueIds: [],
        teamsOwnApps,
      },
      statusResult,
    });
    const press: ConnectorPress = {
      ...test.press,
      name: "Teams",
      target: { kind: "teams", approval: "full", botAddress: BOT_ADDRESS },
      // As Settings presses it. The row there is drawn from the bots anyway.
      needsBots: false,
    };
    return { test, press };
  }

  async function readConnectedTeams(test: Harness): Promise<void> {
    await test.runtime.client.fetchQuery({
      queryKey: teamsConnectionKey(ENVIRONMENT_ID, VIEWER_ID),
      queryFn: () =>
        Promise.resolve({
          state: "connected" as const,
          access: "full" as const,
          organization: "Contoso",
          fullAsked: null,
          signIn: null,
        }),
    });
  }

  it("names the approval and the bot's address to the server, and saves neither", async () => {
    const { test, press } = teamsTrip(true, undefined);

    await beginConnector(press, test.runtime);

    expect(sentTo(test, "/prepare")[0]?.body).toMatchObject({
      selection: { teamsApproval: "full", botAddress: BOT_ADDRESS },
    });
    const selection = [...test.store.records.values()].at(0)?.selection;
    expect(selection).toBeDefined();
    expect(selection).not.toHaveProperty("teamsApproval");
    expect(selection).not.toHaveProperty("botAddress");
  });

  it("starts nothing on a server without bots' own apps", async () => {
    const { test, press } = teamsTrip(false, undefined);

    await beginConnector(press, test.runtime);

    expect(returnView(TEAMS_KEY)?.line).toBe(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    );
    expect(sentTo(test, "/prepare")).toEqual([]);
  });

  it.each([
    { from: "Settings", botAddress: null },
    { from: "a bot", botAddress: BOT_ADDRESS },
  ])(
    "reconciles a fresh Teams connection with the trip from $from",
    async ({ botAddress }) => {
      const { test, press } = teamsTrip(true, { kind: "waiting" });
      await beginConnector(
        { ...press, target: { kind: "teams", approval: "full", botAddress } },
        test.runtime,
      );
      expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");

      await test.runtime.client.fetchQuery({
        queryKey: teamsConnectionKey(ENVIRONMENT_ID, VIEWER_ID),
        queryFn: () =>
          Promise.resolve({
            state: "connected",
            access: "full",
            organization: "Contoso",
            fullAsked: null,
            signIn: null,
          }),
      });

      if (botAddress === null) expect(returnView(TEAMS_KEY)).toBeNull();
      else expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
    },
  );

  async function startedAndRestored(
    botAddress: string | null,
    legacy: boolean,
  ) {
    const { test, press } = teamsTrip(true, { kind: "waiting" });
    await beginConnector(
      { ...press, target: { kind: "teams", approval: "full", botAddress } },
      test.runtime,
    );
    const saved = [...test.store.records.values()].at(0);
    if (saved === undefined) throw new Error("the Teams attempt was not saved");
    test.live.value = false;
    retireSignedOutConnections();
    if (legacy) localStorage.clear();
    const restarted = harness({
      row: TEAMS_ROW,
      otherAttemptIds: [saved.attemptId],
    });
    restarted.store.records.set(saved.attemptId, saved);
    await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);
    expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
    return restarted;
  }

  it("keeps a restored named Teams bot attempt waiting after Teams connects", async () => {
    const restarted = await startedAndRestored(BOT_ADDRESS, false);
    await readConnectedTeams(restarted);
    expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
  });

  it.each(["receipt", "restored status"])(
    "keeps the Teams refusal from its own %s after a connected Teams read",
    async (source) => {
      const test = harness({
        row: TEAMS_ROW,
        capabilities: {
          version: 1,
          providers: ["teams"],
          fixedMcpCatalogueIds: [],
          teamsOwnApps: true,
        },
        redeemResult: DENIED,
      });
      await beginConnector(
        {
          ...test.press,
          name: "Teams",
          target: { kind: "teams", approval: "full", botAddress: null },
          needsBots: false,
        },
        test.runtime,
      );
      const saved = [...test.store.records.values()].at(0);
      if (!saved) throw new Error("the Teams trip did not start");
      let owner = test;
      if (source === "receipt") {
        deliverConnectorReturn({
          attemptId: saved.attemptId,
          receipt: "A".repeat(43),
        });
      } else {
        test.live.value = false;
        retireSignedOutConnections();
        owner = harness({
          row: TEAMS_ROW,
          otherAttemptIds: [saved.attemptId],
          statusResult: DENIED,
        });
        owner.store.records.set(saved.attemptId, saved);
        await restoreConnectorReturns(owner.runtime, owner.press.cloud);
      }
      await settled(owner);
      expect(returnView(TEAMS_KEY)?.failure?.code).toBe(DENIED.code);

      await readConnectedTeams(owner);

      expect(returnView(TEAMS_KEY)?.failure?.code).toBe(DENIED.code);
    },
  );

  it("uses saved first-connection intent after restore, and leaves legacy intent unknown", async () => {
    const known = await startedAndRestored(null, false);
    await readConnectedTeams(known);
    expect(returnView(TEAMS_KEY)).toBeNull();

    const legacy = await startedAndRestored(null, true);
    await readConnectedTeams(legacy);
    expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
  });

  it.each([
    {
      end: "is connected without an install",
      result: {
        kind: "connected",
        actionSnapshot: { tools: null, install: null },
        githubLink: null,
      },
      left: null,
    },
    {
      end: "waits for an approval",
      result: { kind: "awaiting_approval" },
      left: null,
    },
    { end: "fails", result: DENIED, left: "failed" },
    { end: "is cancelled", result: { kind: "cancelled" }, left: null },
  ])("has the bots read again when it $end", async ({ result, left }) => {
    const { test, press } = teamsTrip(true, result);
    await beginConnector(press, test.runtime);
    expect(test.writes).not.toContain("refresh:true");

    refreshConnectorReturns();

    await waitForBroker(() => expect(test.writes).toContain("refresh:true"));
    await settled(test);
    expect(returnView(TEAMS_KEY)?.state.kind ?? null).toBe(left);
  });
});
