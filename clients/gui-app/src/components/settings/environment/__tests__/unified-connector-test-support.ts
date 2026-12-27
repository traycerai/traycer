import { createElement } from "react";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";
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
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import * as connectorServices from "@/hooks/environment/use-connector-services";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import { declaredServer } from "./mcp-skills-test-support";
import { GITHUB_AUTHORIZE_URL } from "./environment-connectors-support";
import {
  beginConnector,
  connectorKey,
  deliverConnectorReturn,
  ownedAttempts,
  retireSignedOutConnections,
  returnView,
  type ConnectorPress,
  type ConnectorRuntime,
} from "../connector-return-broker";
import { troubleItems } from "./environment-connectors-github-test-support";
import { ConnectorReturnControls } from "../connector-return-controls";
import { useConnectorReturn } from "../use-connector-return";

export const ENVIRONMENT_ID = "env-connectors";
export const VIEWER_ID = "user-1";
const FAMILY_ID = "family-1";
export const ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";
export const PHASE_ID = "22222222-2222-4222-8222-222222222222";
export const SERVER_ID = "33333333-3333-4333-8333-333333333333";
export const LAUNCH_NONCE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
export const expiry = () => Date.now() + 60_000;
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
export const key = connectorKey(ENVIRONMENT_ID, "slack", null);
const liveStates: Array<{ value: boolean }> = [];

export const row: EnvironmentConnectorSummary = {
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

export interface HarnessOptions {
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

export const DEFAULT_CAPABILITIES = {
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

export function bodyField(body: unknown, field: string): string | null {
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

export interface Harness {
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

export function harness(options: Partial<HarnessOptions>): Harness {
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
export function slackRecord(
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
export function watchServiceReads() {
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

export function installRow(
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

export function ReturnPanel(props: { readonly catalogueId: string }) {
  const view = useConnectorReturn(ENVIRONMENT_ID, props.catalogueId, null);
  return view === null
    ? null
    : createElement(ConnectorReturnControls, { view });
}

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Starts the clock at zero and shows the row of an attempt whose claim the
 * server has yet to decide. Returns the attempt's id.
 */
export async function claimUndecided(
  test: Harness,
  press: ConnectorPress,
  catalogueId: string,
): Promise<string> {
  vi.useFakeTimers({ now: 0 });
  await beginConnector(press, test.runtime);
  render(createElement(ReturnPanel, { catalogueId }));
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
export function codeLine(input: HTMLElement): HTMLElement {
  const line = document.getElementById(
    input.getAttribute("aria-describedby") ?? "",
  );
  if (line === null) throw new Error("The field has no line.");
  return line;
}

/** One entry of the "Having trouble?" menu of the open attempt. */
export function troubleItem(name: string): HTMLElement {
  const item = troubleItems(document.body).find(
    (entry) => entry.textContent === name,
  );
  if (item === undefined) throw new Error(`No "${name}" in the menu.`);
  return item;
}

/** When each status read went out, in seconds on the fake clock. */
export function statusSeconds(test: Harness): number[] {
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

export const sentTo = (test: Harness, suffix: string) =>
  test.requests.filter(({ path }) => path.endsWith(suffix));

/** The attempt the last prepare named, which is the one now under way. */
export function preparedAttempt(test: Harness): string {
  const id = bodyField(sentTo(test, "/prepare").at(-1)?.body, "attemptId");
  if (id === null) throw new Error("Nothing was prepared.");
  return id;
}

// Broker reads and writes have no DOM mutation to wake a waiting check.
export function waitForBroker<T>(check: () => T) {
  return vi.waitFor(check, { interval: 5 });
}

export async function settled(test: Harness): Promise<void> {
  await waitForBroker(() => expect(test.runtime.client.isMutating()).toBe(0));
}

export const DENIED = {
  kind: "refused",
  code: "connector_access_denied",
  reason: null,
};

/** A promise a test settles when it wants the held answer to arrive. */
export function held() {
  return Promise.withResolvers<void>();
}

/** A started Slack attempt over a wire whose answers the test can still change. */
export async function startedSlack(options: Partial<HarnessOptions>) {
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
