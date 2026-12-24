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
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import { declaredServer } from "./mcp-skills-test-support";
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_LINKED_RESULT,
  githubAccount,
  githubCandidate,
  githubChooseResult,
  githubConnectedResult,
  githubRow,
  githubSelection,
} from "./environment-connectors-support";
import {
  beginConnector,
  connectorKey,
  deliverConnectorReturn,
  dismissFailedReturn,
  githubPersonKey,
  refreshConnectorReturns,
  restoreConnectorReturns,
  returnActions,
  ownedAttempts,
  retireSignedOutConnections,
  returnView,
  type ConnectorPreview,
  type ConnectorPress,
  type ConnectorRuntime,
  type ReturnView,
} from "../connector-return-broker";
import { ConnectorReturnControls } from "../connector-return-controls";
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
  /** A redeem the server refuses with this status and code. */
  readonly redeemRefusal: {
    readonly statusCode: number;
    readonly code: string;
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
  return envelope(
    { ...state, attemptId },
    state.options.statusResults?.get(attemptId) ??
      state.options.statusResult ?? { kind: "waiting" },
    state.options.statusPhaseId ?? state.phaseId,
  );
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
  return envelope(
    state,
    state.options.cancelResult ?? { kind: "cancelled" },
    state.phaseId,
  );
};

const routeRelaunch: WireRoute = ({ path }, state) => {
  if (!path.endsWith(`/${state.attemptId}/relaunch`)) return null;
  state.phaseNumber += 1;
  state.phaseId = `44444444-4444-4444-8444-${String(state.phaseNumber).padStart(12, "0")}`;
  const { relaunchAnswer } = state.options;
  if (relaunchAnswer)
    return {
      status: relaunchAnswer.status,
      text: JSON.stringify(relaunchAnswer.body),
    };
  return envelope(state, authorizeFor("slack"), state.phaseId);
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
  readonly store: MemoryStore;
  readonly runtime: ConnectorRuntime;
  readonly press: ConnectorPress;
  readonly live: { value: boolean };
  readonly previewCompletions: () => number;
}

function harness(options: Partial<HarnessOptions>): Harness {
  const requests: RequestRecord[] = [];
  const writes: string[] = [];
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
    refresh: async (_environmentId, isConnected, githubChanged, fresh) => {
      writes.push(`refresh:${isConnected}`);
      if (githubChanged) writes.push("grants");
      if (fresh) await options.rereadGate;
    },
    handOver: () => {
      writes.push("hand-over");
      return Promise.resolve();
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
  };
  return {
    requests,
    writes,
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
  expect(screen.getByRole("status").textContent).toBe(
    `We're checking whether ${press.name} connected.`,
  );
  return attemptId;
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
  it("prepares and saves the app attempt before starting, then only reads status on focus", async () => {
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
    await vi.waitFor(() =>
      expect(test.requests.at(-1)?.path).toMatch(/\/status$/),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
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
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID]);
      expect(returnView(key)?.state.kind).toBe("waiting");
      expect(
        deliverConnectorReturn({
          attemptId: SECOND_ATTEMPT_ID,
          receipt: RECEIPT,
        }),
      ).toBe(true);
      await vi.waitFor(() =>
        expect(returnView(key)).toMatchObject({
          state: { kind: "pending" },
          busy: false,
        }),
      );
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID]);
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

      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID]);
      const waiting = returnView(key);
      expect(waiting?.state.kind).toBe("waiting");

      gate.resolve();
      // A status read of the later attempt outlasts what follows the earlier one's reread.
      refreshConnectorReturns();
      await vi.waitFor(() =>
        expect(statusAttempts(test)).toEqual([
          ATTEMPT_ID,
          SECOND_ATTEMPT_ID,
          SECOND_ATTEMPT_ID,
        ]),
      );
      await vi.waitFor(() => expect(test.runtime.client.isMutating()).toBe(0));
      expect(returnView(key)).toMatchObject({
        state: { kind: "waiting" },
        line: null,
      });
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID]);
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
    await vi.waitFor(() =>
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
    await vi.waitFor(() => expect(returnView(key)?.state.kind).toBe("pending"));
  });

  it("rotates copied launch links and stops after the fifth relaunch", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);

    for (let copy = 1; copy <= 5; copy += 1) {
      const view = returnView(key);
      if (view === null) throw new Error("return attempt disappeared");
      returnActions(view).submit({ kind: "copy" });
      await vi.waitFor(() =>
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
      await vi.waitFor(() =>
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
    fireEvent.click(screen.getByRole("button", { name: "Enter return code" }));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "ABCD-EFGH" },
    });
    expect(
      await screen.findByText(
        "Too many incorrect codes. Start again from Connectors.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Return code")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Enter return code" }),
    ).toHaveProperty("disabled", true);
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
    fireEvent.click(screen.getByRole("button", { name: "Enter return code" }));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This code doesn't match this connection. Check the code in your browser.",
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(input, { target: { value: "ABCD EFGH" } });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This code doesn't match this connection. Check the code in your browser.",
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
    fireEvent.click(screen.getByRole("button", { name: "Enter return code" }));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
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
    fireEvent.click(screen.getByRole("button", { name: "Enter return code" }));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await vi.waitFor(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/preview"))).toBe(
        true,
      ),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    releasePreview?.();
    await vi.waitFor(() => expect(test.previewCompletions()).toBe(1));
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
    await vi.waitFor(() =>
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

    await vi.waitFor(() => expect(returnView(key)).toBeNull());
    await vi.waitFor(() => expect(test.store.records.size).toBe(0));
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

    await vi.waitFor(() =>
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
    await vi.waitFor(() =>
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
      await vi.waitFor(() => expect(returnView(jiraKey)).toBeNull());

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
      await vi.waitFor(() => expect(test.store.records.size).toBe(0));
    });

    it("keeps the tools and opens nothing more when the second approval did not come back", async () => {
      const test = trip({ readbackRow: toolsOnly, second: null }, {});
      const refused = vi.fn();
      await returnFromBrowser(test, refused);
      await vi.waitFor(() => expect(returnView(jiraKey)).toBeNull());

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
      await vi.waitFor(() =>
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
      await vi.waitFor(() =>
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
      await vi.waitFor(() =>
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
      fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
      preview.resolve();

      expect(
        await screen.findByText("Waiting for Jira · Northstar"),
      ).toBeTruthy();
      await vi.waitFor(() => expect(redemptions(test)).toHaveLength(2));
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
      await vi.waitFor(() => expect(returnView(jiraKey)).toBeNull());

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
      await vi.waitFor(() =>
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

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Copy link" }),
        ).toHaveProperty("disabled", false),
      );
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

    it("tells a Linear member who is not an admin what to do until both approvals are given", async () => {
      const hint = "Not a Linear admin? Cancel, then connect again.";
      const linear = { ...toolsOnly, catalogueId: "linear" };
      const test = trip(
        { readbackRow: linear, second: null },
        {
          row: { ...offered, catalogueId: "linear" },
          capabilities: {
            version: 1,
            providers: ["mcp", "linear"],
            fixedMcpCatalogueIds: [],
            continuesToEvents: true,
          },
          redeemResult: {
            ...toolsConnected,
            next: {
              ...next,
              provider: "linear",
              selection: { ...next.selection, catalogueId: "linear" },
            },
          },
          previewError: {
            statusCode: 409,
            code: "connector_return_invalid",
            reason: "wrong_code",
          },
        },
      );
      await beginConnector({ ...test.press, name: "Linear" }, test.runtime);
      render(<ReturnPanel catalogueId="linear" />);
      expect(screen.getByText(hint)).toBeTruthy();

      const waiting = returnView(connectorKey(ENVIRONMENT_ID, "linear", null));
      if (waiting === null) throw new Error("the attempt has no view");
      act(() =>
        returnActions(waiting).submit({ kind: "code", code: "ABCDEFGH" }),
      );
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(ownedAttempts()).toEqual([NEXT_ID]);
      expect(screen.getByRole("button", { name: "Copy link" })).toHaveProperty(
        "disabled",
        false,
      );
      expect(screen.queryByText(hint)).toBeNull();
    });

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
      expect(statusSeconds(test)).toEqual([0, 3, 6]);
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
        await vi.waitFor(() => expect(redemptions(test)).toHaveLength(2));
        const settle = async (kind: "waiting" | "pending") => {
          statusResults.set(NEXT_ID, { kind });
          lost.reject(new Error("The transport did not answer."));
          await vi.waitFor(() =>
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
            await vi.waitFor(() => expect(reads()).toBe(before + 1));
          });
          await vi.waitFor(() =>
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
        await vi.waitFor(() => expect(returnView(jiraKey)).toBeNull());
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
            state: { kind: "waiting" },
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
        await vi.waitFor(() => expect(returnView(jiraKey)).toBeNull());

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
      await vi.waitFor(() =>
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
      await vi.waitFor(() => expect(returnView(jiraKey)).toBeNull());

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
      await vi.waitFor(() => expect(redemptions(test)).toHaveLength(2));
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

    fireEvent.click(screen.getByRole("button", { name: "Enter return code" }));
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
    await vi.waitFor(() =>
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
    expect(
      screen.getByText("We're checking whether Slack connected."),
    ).toBeTruthy();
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
    await vi.waitFor(() => expect(test.store.records.size).toBe(0));
    const cancel = test.requests.find(({ path }) => path.endsWith("/cancel"));
    expect(cancel?.body).toMatchObject({ verifier: record.verifier });
    expect(cancel?.body).not.toHaveProperty("attemptId");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("restores the waiting controls when Cancel loses its response", async () => {
    const test = harness({ cancelFails: true });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // The status read restores the waiting controls once React has rendered them.
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/status")),
    ).toHaveLength(1);
    expect(test.store.records.size).toBe(1);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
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

    expect(screen.getByRole("status").textContent).toBe("Waiting for Slack");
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

    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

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
    expect(screen.getByRole("status").textContent).toBe(
      "We're checking whether Slack connected.",
    );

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
    expect(screen.getByRole("status").textContent).toBe(
      "We're checking whether Slack connected.",
    );

    await advance(3_000);
    expect(screen.getByRole("status").textContent).toBe("Waiting for Slack");
    expect(statusSeconds(test)).toEqual([3, 6, 9]);
  });
});

describe("GitHub through the unified return broker", () => {
  const OWN_ROW = githubRow([githubAccount(1, {})], false);
  const COMMITTED = githubAccount(2, { revision: 6 });
  const INSTALL_KEY = connectorKey(ENVIRONMENT_ID, "github", null);
  const PERSON_KEY = githubPersonKey(ENVIRONMENT_ID);
  const GITHUB_CAPABILITIES = {
    version: 1,
    providers: ["github"],
    fixedMcpCatalogueIds: [],
  };

  function githubPress(
    test: Harness,
    purpose: "install" | "person-link",
    connected: (choice: GithubChoice) => void,
  ): ConnectorPress {
    return {
      ...test.press,
      name: "GitHub",
      target: {
        kind: "github",
        row: OWN_ROW,
        purpose,
        account: null,
        connected,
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

  it.each([
    { purpose: "install", part: "events", key: INSTALL_KEY },
    { purpose: "person-link", part: "person", key: PERSON_KEY },
  ] as const)(
    "prepares one $purpose attempt from the fresh row with the github-connect capability, and saves only its own fields",
    async ({ purpose, part, key: ownerKey }) => {
      const test = githubHarness({});
      await beginConnector(githubPress(test, purpose, vi.fn()), test.runtime);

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
        purpose,
        selection: githubSelection(OWN_ROW, part),
      });
      expect(test.writes).toEqual([`open:${LAUNCH_NONCE}`]);
      const saved = [...test.store.records.values()].at(0);
      expect(saved).toMatchObject({ provider: "github", phaseId: PHASE_ID });
      expect(saved?.selection).toEqual(githubSelection(OWN_ROW, part));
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
      expect(returnView(ownerKey)?.state).toEqual({
        kind: "waiting",
        copied: false,
      });
    },
  );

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
      await beginConnector(githubPress(test, "install", vi.fn()), test.runtime);

      await vi.waitFor(() => expect(posts(test, "/cancel")).toHaveLength(1));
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
      await beginConnector(githubPress(test, "install", vi.fn()), test.runtime);

      await vi.waitFor(() => expect(posts(test, "/prepare")).toHaveLength(1));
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
    const started = beginConnector(
      githubPress(test, "install", vi.fn()),
      test.runtime,
    );
    await vi.waitFor(() => expect(posts(test, "/prepare")).toHaveLength(1));
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view yet.");

    returnActions(view).cancel();
    gate.resolve();
    await started;

    expect(posts(test, "/start")).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
    await vi.waitFor(() => expect(test.store.records.size).toBe(0));
  });

  it("restores a stored GitHub record under its own purpose with a status read and no start", async () => {
    const PERSON_ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
    const test = githubHarness({
      statusResult: { kind: "waiting" },
      otherAttemptIds: [PERSON_ATTEMPT_ID],
    });
    for (const [attemptId, part] of [
      [ATTEMPT_ID, "events"],
      [PERSON_ATTEMPT_ID, "person"],
    ] as const) {
      test.store.records.set(attemptId, {
        environmentId: ENVIRONMENT_ID,
        provider: "github",
        attemptId,
        verifier: "A".repeat(43),
        selection: githubSelection(OWN_ROW, part),
        phaseId: PHASE_ID,
        expiresAtMs: expiry(),
        copies: 0,
      });
    }

    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(
      test.requests.filter(({ path }) => /\/(prepare|start)$/u.test(path)),
    ).toEqual([]);
    // Each stored attempt is read back once, by its own id.
    expect(
      test.requests
        .filter(({ path }) => path.endsWith("/status"))
        .map(({ path }) => path.split("/").at(-2))
        .sort(),
    ).toEqual([ATTEMPT_ID, PERSON_ATTEMPT_ID].sort());
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
    expect(returnView(PERSON_KEY)?.state.kind).toBe("waiting");
  });

  it("keeps an install's wait while a person link starts under its own owner", async () => {
    const test = githubHarness({});
    await beginConnector(githubPress(test, "install", vi.fn()), test.runtime);
    const installAttempt = ownedAttempts();

    await beginConnector(
      githubPress(test, "person-link", vi.fn()),
      test.runtime,
    );

    expect(ownedAttempts()).toHaveLength(2);
    expect(ownedAttempts()).toEqual(expect.arrayContaining(installAttempt));
    expect(returnView(INSTALL_KEY)?.state).toEqual({
      kind: "waiting",
      copied: false,
    });
    expect(returnView(PERSON_KEY)?.state).toEqual({
      kind: "waiting",
      copied: false,
    });
    expect(
      posts(test, "/prepare").map(({ body }) => bodyField(body, "purpose")),
    ).toEqual(["install", "person-link"]);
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

    await beginConnector(githubPress(test, "install", connected), test.runtime);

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

    await beginConnector(githubPress(test, "install", connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(test.writes).not.toContain("refresh:true");
    expect(returnView(INSTALL_KEY)?.line).toBe(
      "The GitHub connection changed. Try again.",
    );
  });

  it.each([
    {
      title: "a connected result",
      purpose: "person-link",
      result: githubConnectedResult(COMMITTED),
    },
    {
      title: "an awaiting result",
      purpose: "person-link",
      result: GITHUB_AWAITING_RESULT,
    },
    {
      title: "a linked result",
      purpose: "install",
      result: GITHUB_LINKED_RESULT,
    },
  ] as const)(
    "refuses $title for a $purpose attempt",
    async ({ purpose, result }) => {
      const connected = vi.fn();
      const test = githubHarness({ startResult: result });

      await beginConnector(githubPress(test, purpose, connected), test.runtime);

      expect(connected).not.toHaveBeenCalled();
      expect(
        returnView(purpose === "install" ? INSTALL_KEY : PERSON_KEY)?.line,
      ).toBe("Couldn't connect");
    },
  );

  it("records a request awaiting approval without connecting it", async () => {
    const connected = vi.fn();
    const test = githubHarness({ startResult: GITHUB_AWAITING_RESULT });

    await beginConnector(githubPress(test, "install", connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(test.writes).toContain("refresh:false");
    expect(test.writes).not.toContain("refresh:true");
    expect(returnView(INSTALL_KEY)).toBeNull();
  });

  it("offers only the candidates the phase names, and sends a choice with the current phase", async () => {
    const candidates = [githubCandidate(1), githubCandidate(2)];
    const test = githubHarness({
      redeemResult: githubChooseResult(candidates, false),
    });
    await beginConnector(githubPress(test, "install", vi.fn()), test.runtime);
    const attemptId = ownedAttempts().at(0) ?? "";
    expect(deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) })).toBe(
      true,
    );
    await vi.waitFor(() =>
      expect(returnView(INSTALL_KEY)?.state.kind).toBe("choose-github"),
    );
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).submit({
      kind: "github",
      installationId: "not-offered",
    });
    returnActions(view).submit({ kind: "github-another" });
    expect(posts(test, "/choose")).toEqual([]);

    returnActions(view).submit({
      kind: "github",
      installationId: candidates[1].installationId,
    });
    await vi.waitFor(() => expect(posts(test, "/choose")).toHaveLength(1));
    expect(posts(test, "/choose")[0].body).toMatchObject({
      phaseId: PHASE_ID,
      choice: { kind: "github", installationId: candidates[1].installationId },
    });
  });

  it("offers the candidates by itself once a status read after an undecided claim names them", async () => {
    const candidate = githubCandidate(1);
    const test = githubHarness({
      statusResult: githubChooseResult([candidate], false),
    });
    await claimUndecided(test, githubPress(test, "install", vi.fn()), "github");

    await advance(3_000);

    expect(
      screen.getByRole("button", { name: candidate.accountLogin }),
    ).toBeTruthy();
  });

  it("ends the attempt with the update line and reads no status after a redeem refused with 409 connector_app_update_required", async () => {
    const test = githubHarness({
      redeemRefusal: {
        statusCode: 409,
        code: "connector_app_update_required",
      },
    });
    await beginConnector(githubPress(test, "install", vi.fn()), test.runtime);
    const attemptId = ownedAttempts().at(0) ?? "";

    expect(deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) })).toBe(
      true,
    );

    await vi.waitFor(() =>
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

  describe("the relink offer on a failed install view", () => {
    const MISMATCH = {
      kind: "refused",
      code: "github_identity_mismatch",
      reason: null,
    } as const;
    const RECEIPT = "E".repeat(43);
    const GENERIC_LINE = "Couldn't connect";

    /** A press that hands the test the exact view `fail()` publishes. */
    interface FailingPress {
      readonly press: ConnectorPress;
      readonly failed: Promise<ReturnView>;
    }

    function failingPress(
      test: Harness,
      purpose: "install" | "person-link",
    ): FailingPress {
      const { promise, resolve } = Promise.withResolvers<ReturnView>();
      return {
        press: {
          ...githubPress(test, purpose, vi.fn()),
          refused: (_code, _serverId, failed) => {
            if (failed !== null) resolve(failed);
          },
        },
        failed: promise,
      };
    }

    /** Hands the browser's receipt to the one attempt the press owns. */
    function claim() {
      const attemptId = ownedAttempts().at(0) ?? "";
      expect(deliverConnectorReturn({ attemptId, receipt: RECEIPT })).toBe(
        true,
      );
    }

    it("offers it after a claim refused as an identity mismatch without a linked login, and starts nothing else", async () => {
      const test = githubHarness({ redeemResult: MISMATCH });
      const press = failingPress(test, "install");
      await beginConnector(press.press, test.runtime);

      claim();

      const view = await press.failed;
      expect(view.relink).toBe(true);
      expect(view.line).toBe(GENERIC_LINE);
      expect(posts(test, "/prepare")).toHaveLength(1);
      expect(posts(test, "/start")).toHaveLength(1);
    });

    /** A way the same mismatch reaches the view, and what the test does to get it there. */
    interface MismatchAnswer {
      readonly source: string;
      readonly options: Partial<HarnessOptions>;
      readonly reach: () => void;
    }

    const ANSWERS: readonly MismatchAnswer[] = [
      {
        source: "a start",
        options: { startResult: MISMATCH },
        reach: (): void => undefined,
      },
      {
        source: "a status read",
        options: { statusResult: MISMATCH },
        reach: (): void => {
          act(() => {
            refreshConnectorReturns();
          });
        },
      },
      {
        source: "a cancel",
        options: { cancelResult: MISMATCH },
        reach: (): void => {
          const view = returnView(INSTALL_KEY);
          if (view === null) throw new Error("The press owns no view.");
          act(() => {
            returnActions(view).cancel();
          });
        },
      },
    ];

    it.each(ANSWERS)(
      "does not offer it when $source answers the same mismatch",
      async ({ options, reach }) => {
        const test = githubHarness(options);
        const press = failingPress(test, "install");
        await beginConnector(press.press, test.runtime);

        reach();

        const view = await press.failed;
        expect(view.line).toBe(GENERIC_LINE);
        expect(view.relink).toBe(false);
      },
    );

    it("does not offer it when a manual-code preview answers the mismatch, though the wire carries the linked login, and does when redeem answers it", async () => {
      const test = githubHarness({
        previewResult: { ...MISMATCH, linkedLogin: "octo-1" },
        redeemResult: MISMATCH,
      });
      const previewed = failingPress(test, "install");
      await beginConnector(previewed.press, test.runtime);
      const waiting = returnView(INSTALL_KEY);
      if (waiting === null) throw new Error("The press owns no view.");
      const report = vi.fn<(result: ConnectorPreview) => void>();

      expect(
        returnActions(waiting).preview("ABCDEFGH", () => true, report),
      ).not.toBeNull();

      const refused = await previewed.failed;
      expect(posts(test, "/preview")).toHaveLength(1);
      expect(report).not.toHaveBeenCalled();
      expect(refused.line).toBe(GENERIC_LINE);
      expect(refused.relink).toBe(false);
      dismissFailedReturn(refused);

      const claimed = failingPress(test, "install");
      await beginConnector(claimed.press, test.runtime);
      claim();

      expect((await claimed.failed).relink).toBe(true);
    });

    it("does not offer it for a person link refused the same way", async () => {
      const test = githubHarness({ redeemResult: MISMATCH });
      const press = failingPress(test, "person-link");
      await beginConnector(press.press, test.runtime);

      claim();

      const view = await press.failed;
      expect(view.line).toBe(GENERIC_LINE);
      expect(view.relink).toBe(false);
    });

    it("does not offer it when the refusal names the linked login", async () => {
      const test = githubHarness({
        redeemResult: { ...MISMATCH, linkedLogin: "octo-1" },
      });
      const press = failingPress(test, "install");
      await beginConnector(press.press, test.runtime);

      claim();

      const view = await press.failed;
      expect(view.line).toBe(
        "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.",
      );
      expect(view.relink).toBe(false);
    });

    it("does not offer it for another refusal code or for the mismatch code on a failed prepare", async () => {
      const owner = githubHarness({
        redeemResult: {
          kind: "refused",
          code: "github_owner_required",
          reason: null,
        },
      });
      const ownerPress = failingPress(owner, "install");
      await beginConnector(ownerPress.press, owner.runtime);
      claim();
      const ownerView = await ownerPress.failed;
      expect(ownerView.line).toBe(
        "Only an owner of this account on GitHub can connect it here.",
      );
      expect(ownerView.relink).toBe(false);
      dismissFailedReturn(ownerView);

      const prepare = githubHarness({
        prepareAnswer: {
          status: 409,
          body: {
            statusCode: 409,
            error: "refused",
            code: "github_identity_mismatch",
          },
        },
      });
      const preparePress = failingPress(prepare, "install");
      await beginConnector(preparePress.press, prepare.runtime);
      const prepareView = await preparePress.failed;
      expect(posts(prepare, "/start")).toEqual([]);
      expect(prepareView.line).toBe(GENERIC_LINE);
      expect(prepareView.relink).toBe(false);
    });

    it("starts a new press without it, and drops it with the view when it is dismissed", async () => {
      const test = githubHarness({ redeemResult: MISMATCH });
      const first = failingPress(test, "install");
      await beginConnector(first.press, test.runtime);
      claim();
      expect((await first.failed).relink).toBe(true);
      const second = failingPress(test, "install");

      await beginConnector(second.press, test.runtime);

      expect(posts(test, "/prepare")).toHaveLength(2);
      expect(returnView(INSTALL_KEY)).toMatchObject({
        state: { kind: "waiting", copied: false },
        relink: false,
      });
      claim();
      const again = await second.failed;
      expect(again.relink).toBe(true);

      dismissFailedReturn(again);

      expect(returnView(INSTALL_KEY)).toBeNull();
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

      await vi.waitFor(() =>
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
      expect(
        deliverConnectorReturn({
          attemptId: attemptId ?? "",
          receipt: "R".repeat(43),
        }),
      ).toBe(false);
      await beginConnector(press, test.runtime);
      expect(returnView(key)).toBe(rereading);
      expect(refused).not.toHaveBeenCalled();

      gate.resolve();
      await vi.waitFor(() =>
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

    await vi.waitFor(() => expect(returnView(key)?.state.kind).toBe("failed"));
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

    await vi.waitFor(() => expect(copied).toHaveBeenCalledWith(null));
    expect(returnView(key)?.state.kind).toBe("rereading");
    gate.resolve();
    await vi.waitFor(() => expect(returnView(key)?.state.kind).toBe("failed"));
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

    await vi.waitFor(() =>
      expect(returnView(key)?.line).toBe("This connector changed. Try again."),
    );
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });
});
