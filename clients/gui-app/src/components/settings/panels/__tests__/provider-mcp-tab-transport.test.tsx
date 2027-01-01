// A cold MCP list that failed to read: the computer never answering shows the
// away notice with the tab's own Retry inside it; a press reads again. The
// scope the notice names is the REAL `usePersonalHostScope`; only the host
// lists it reads, the host client and the tab's workspace reads are stood in.
const hostMock = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    activeHostId: string;
    localHostId: string;
  } => ({
    client: null,
    activeHostId: "host-a",
    localHostId: "host-a",
  }),
);
const linkMock = vi.hoisted(() => ({ openLink: vi.fn() }));
const directoryMock = vi.hoisted(
  (): { entries: Map<string, RemoteHostDirectoryEntry> } => ({
    entries: new Map(),
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hostMock.client,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => hostMock.activeHostId,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (directoryMock.entries.get(hostId) ?? null),
}));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => hostMock.localHostId,
}));
vi.mock("@/lib/sandboxes/sandbox-host-directory", () => ({
  isSandboxHostId: (hostId: string | null) => hostId === "cloud-host",
}));
// The host lists the scope reads: one listed, reachable computer.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({
    hosts: [hostScopeOptionFixture({ hostId: "host-a", name: "Studio Mac" })],
  });
  return { useHostOptions: () => options };
});
// The scope would dial a host it does not follow; this one is followed, so no
// client of its own is built.
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => linkMock.openLink,
}));
// The scope picker needs the app's workspace stores; the list is global here.
vi.mock("@/components/settings/panels/use-provider-native-scope", async () => {
  const { GLOBAL_ONLY_NATIVE_SCOPE } =
    await import("@/components/settings/panels/__tests__/provider-native-scope-test-mocks");
  return {
    useProviderNativeScope: () => ({
      ...GLOBAL_ONLY_NATIVE_SCOPE,
      hostId: hostMock.activeHostId,
    }),
  };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type {
  ProviderMcpCapabilities,
  NativeAuthResult,
  ProviderMcpServer,
} from "@traycer/protocol/host/provider-native-schemas";
import { ProviderMcpTab } from "@/components/settings/panels/provider-mcp-tab";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { useMcpPendingAuthStore } from "@/stores/settings/mcp-pending-auth-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";

const OWN_TITLE = "Couldn't load MCP servers";
const AWAY_TITLE = "Can't reach Studio Mac from here";

const CAPS: ProviderMcpCapabilities = {
  transports: ["stdio", "http"],
  authTypes: ["none"],
  authActions: [],
  actionScopes: {
    list: ["global"],
    add: ["global"],
    update: ["global"],
    remove: ["global"],
    toggleServer: ["global"],
    toggleTool: ["global"],
    discover: ["global"],
    auth: [],
  },
  addServer: "cli",
  removeServer: "cli",
  updateServer: "patch",
  perToolBacking: "native",
  statusSource: "probe",
  toolsSource: "probe",
  schemasSource: "probe",
  instructionsSource: "probe",
  traycerSessionsOnlyEnforcement: false,
  stdioDegradeNotice: false,
  oauthDegradesToConfigOnly: false,
};

const DOCS_SERVER: ProviderMcpServer = {
  name: "docs-server",
  enabled: true,
  transport: { type: "http", url: "https://docs.example.test/mcp", auth: null },
  status: "connected",
  statusSource: "probe",
  statusDetail: null,
  tools: [],
  discoveryPending: false,
  instructions: null,
  configOnly: false,
  stdioDegraded: false,
};

const AUTH_CAPS: ProviderMcpCapabilities = {
  ...CAPS,
  authTypes: ["none", "oauth"],
  authActions: ["login"],
  actionScopes: { ...CAPS.actionScopes, auth: ["global"] },
};

function mobileEntry(
  hostId: string,
  owner: RemoteHostDirectoryEntry["owner"],
  sandbox: boolean,
): RemoteHostDirectoryEntry {
  const entry = remoteEntry(hostId, sandbox ? sandboxFacts(null) : null);
  return { ...entry, owner };
}

beforeEach(() => {
  serveComputer("host-a");
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetNegotiatedManifests();
  useMcpPendingAuthStore.setState({ entries: {} });
  resetNegotiatedStreamVersions();
  directoryMock.entries.clear();
  useAuthStore.setState({ contextMetadata: null });
  hostMock.client = null;
  hostMock.activeHostId = "host-a";
  hostMock.localHostId = "host-a";
  linkMock.openLink.mockReset();
  setMobileApp(false);
  setWebApp(false);
});

interface AuthScenarioOptions {
  readonly providerId?: ProviderId;
  readonly serverTransport?: ProviderMcpServer["transport"];
  readonly hostId?: string;
  readonly methods?: readonly string[];
  readonly startResult?: NativeAuthResult;
  readonly awaitResults?: readonly NativeAuthResult[];
  readonly serverStatus?: ProviderMcpServer["status"];
  readonly serverConfigOnly?: boolean;
  readonly serverEnabled?: boolean;
  readonly discoveryPending?: boolean;
  readonly statusDetail?: string | null;
  readonly runnerHostAvailable?: boolean;
  readonly remoteMcpLoginResult?:
    | "done"
    | "denied"
    | "busy"
    | "oldHost"
    | "unsupported"
    | "failed"
    | "timeout"
    | "other";
  readonly remoteMcpLoginAvailable?: boolean;
  readonly authActions?: ReadonlyArray<
    ProviderMcpCapabilities["authActions"][number]
  >;
  readonly authScopes?: ReadonlyArray<
    ProviderMcpCapabilities["actionScopes"]["auth"][number]
  >;
  readonly streamVersion?:
    | { readonly major: number; readonly minor: number }
    | false;
  readonly directoryEntry?: RemoteHostDirectoryEntry;
  readonly viewerId?: string;
}

interface MobileHintCase extends AuthScenarioOptions {
  readonly name: string;
  readonly expected: string;
}

interface RemoteMcpLoginCall {
  hostId: string;
  providerId: string;
  context: {
    scope: string;
    workspaceRoot: string | null;
    serverName: string;
  };
  action: "login" | "logout" | "forceReauth";
}

function configureAuthScenarioHost(
  hostId: string,
  options: AuthScenarioOptions,
): void {
  hostMock.activeHostId = hostId;
  directoryMock.entries.clear();
  if (options.directoryEntry !== undefined) {
    directoryMock.entries.set(hostId, options.directoryEntry);
  }
  if (options.viewerId !== undefined) {
    useAuthStore.setState({
      contextMetadata: { userId: options.viewerId, username: "Person" },
    });
  }
}

function configureNegotiatedVersions(
  hostId: string,
  options: AuthScenarioOptions,
): void {
  recordNegotiatedHostMethods(hostId, [
    ...(options.methods ?? [
      "providers.list",
      "providers.mcpAuth",
      "providers.awaitMcpAuth",
    ]),
  ]);
  if (options.streamVersion === false) {
    recordNegotiatedStreamMethodVersions(hostId, new Map());
    return;
  }
  if (options.streamVersion !== undefined) {
    recordNegotiatedStreamMethodVersions(
      hostId,
      new Map([["providers.mcpRemoteLogin", options.streamVersion]]),
    );
  }
}

function buildScenarioServer(
  options: AuthScenarioOptions,
  serverStatus: ProviderMcpServer["status"],
): ProviderMcpServer {
  const defaultTransport: ProviderMcpServer["transport"] =
    options.serverConfigOnly === true
      ? {
          type: "http",
          url: "https://docs.example.test/mcp",
          auth: { type: "oauth" },
        }
      : DOCS_SERVER.transport;
  return {
    ...DOCS_SERVER,
    enabled: options.serverEnabled ?? DOCS_SERVER.enabled,
    status: serverStatus,
    statusDetail: options.statusDetail ?? DOCS_SERVER.statusDetail,
    discoveryPending: options.discoveryPending ?? DOCS_SERVER.discoveryPending,
    configOnly: options.serverConfigOnly ?? DOCS_SERVER.configOnly,
    transport: options.serverTransport ?? defaultTransport,
  };
}

function createScenarioRunnerHost(options: AuthScenarioOptions): {
  readonly runnerHost: MockRunnerHost | null;
  readonly remoteCalls: RemoteMcpLoginCall[];
  readonly waitForRemoteLogin: () => Promise<void>;
} {
  const remoteCalls: RemoteMcpLoginCall[] = [];
  let remoteLoginPromise: Promise<
    NonNullable<AuthScenarioOptions["remoteMcpLoginResult"]>
  > | null = null;
  const waitForRemoteLogin = async (): Promise<void> => {
    await remoteLoginPromise;
  };
  if (options.runnerHostAvailable === false) {
    return { runnerHost: null, remoteCalls, waitForRemoteLogin };
  }
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  if (options.remoteMcpLoginAvailable === true) {
    Object.assign(runnerHost, {
      remoteMcpLogin: (request: RemoteMcpLoginCall) => {
        remoteCalls.push(request);
        remoteLoginPromise = Promise.resolve(
          options.remoteMcpLoginResult ?? "done",
        );
        return remoteLoginPromise;
      },
    });
  }
  return { runnerHost, remoteCalls, waitForRemoteLogin };
}

function buildScenarioCapabilities(
  options: AuthScenarioOptions,
): ProviderMcpCapabilities {
  return {
    ...AUTH_CAPS,
    authActions:
      options.authActions === undefined
        ? AUTH_CAPS.authActions
        : [...options.authActions],
    actionScopes: {
      ...AUTH_CAPS.actionScopes,
      auth:
        options.authScopes === undefined
          ? AUTH_CAPS.actionScopes.auth
          : [...options.authScopes],
    },
  };
}

function renderAuthScenario(options: AuthScenarioOptions) {
  const hostId = options.hostId ?? "host-a";
  configureAuthScenarioHost(hostId, options);
  configureNegotiatedVersions(hostId, options);
  const awaitCalls: Array<{
    providerId: string;
    context: {
      scope: string;
      workspaceRoot: string | null;
      serverName: string;
    };
  }> = [];
  const authCalls: Array<{
    providerId: string;
    action: {
      action: string;
      scope: string;
      workspaceRoot: string | null;
      serverName: string;
    };
  }> = [];
  let listReads = 0;
  let serverStatus: ProviderMcpServer["status"] =
    options.serverStatus ?? "needs_auth";
  const serverNames = [DOCS_SERVER.name];
  const listServers = (): ProviderMcpServer[] =>
    serverNames.map((name) => ({
      ...buildScenarioServer(options, serverStatus),
      name,
    }));
  const results = [...(options.awaitResults ?? [])];
  const startResult = options.startResult ?? { kind: "pending" as const };
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "providers.list": () => {
      listReads += 1;
      return Promise.resolve({
        providers: [],
        native: {
          ok: true as const,
          kind: "mcp" as const,
          servers: listServers(),
        },
      });
    },
    "providers.nativeMutate": ({ mutation }) => {
      if (mutation.kind !== "mcp" || mutation.mutation.action !== "add") {
        throw new Error("This computer only takes an added MCP server.");
      }
      serverNames.push(mutation.mutation.name);
      return Promise.resolve({
        result: {
          ok: true as const,
          kind: "mcp" as const,
          servers: listServers(),
        },
      });
    },
    "providers.mcpAuth": (request) => {
      authCalls.push(request);
      return Promise.resolve({ result: startResult });
    },
    "providers.awaitMcpAuth": (request) => {
      awaitCalls.push(request);
      const result = results.shift() ?? { kind: "pending" as const };
      return Promise.resolve({ result });
    },
  };
  hostMock.client = buildEnvironmentClient({
    hostId,
    handlers,
  }).client;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { runnerHost, remoteCalls, waitForRemoteLogin } =
    createScenarioRunnerHost(options);
  const tab = (
    <ProviderMcpTab
      providerId={options.providerId ?? "codex"}
      capabilities={buildScenarioCapabilities(options)}
      providerLabel="Codex"
      cliBinaryResolved
    />
  );
  const tree = (
    <QueryClientProvider client={queryClient}>
      {runnerHost === null ? (
        tab
      ) : (
        <RunnerHostProvider runnerHost={runnerHost}>{tab}</RunnerHostProvider>
      )}
    </QueryClientProvider>
  );
  return {
    awaitCalls,
    authCalls,
    remoteCalls,
    queryClient,
    render: () => render(tree),
    waitForRemoteLogin,
    enqueueAwaitResult: (result: NativeAuthResult): void => {
      results.push(result);
    },
    setServerStatus: (status: ProviderMcpServer["status"]): void => {
      serverStatus = status;
    },
    get listReads() {
      return listReads;
    },
  };
}

describe("<ProviderMcpTab /> host MCP auth polling", () => {
  it.each([
    {
      name: "another computer",
      hostId: "remote-personal",
      action: "login" as const,
      button: "Sign in",
      authActions: ["login"] as const,
      remoteMcpLoginResult: "denied" as const,
      serverStatus: undefined,
      serverConfigOnly: false,
    },
    {
      name: "another computer",
      hostId: "remote-personal",
      action: "forceReauth" as const,
      button: "Re-authenticate",
      authActions: ["login", "forceReauth"] as const,
      serverStatus: undefined,
      serverConfigOnly: false,
    },
    {
      name: "own cloud computer",
      hostId: "cloud-host",
      action: "login" as const,
      button: "Sign in",
      authActions: ["login"] as const,
      serverStatus: "config_only" as const,
      serverConfigOnly: true,
    },
    {
      name: "own cloud computer",
      hostId: "cloud-host",
      action: "forceReauth" as const,
      button: "Re-authenticate",
      authActions: ["login", "forceReauth"] as const,
      serverStatus: "needs_auth" as const,
      serverConfigOnly: false,
    },
  ])("routes $action to $name through the runner host", async (entry) => {
    const scenario = renderAuthScenario({
      hostId: entry.hostId,
      authActions: [...entry.authActions],
      remoteMcpLoginResult: entry.remoteMcpLoginResult ?? "done",
      serverStatus: entry.serverStatus,
      serverConfigOnly: entry.serverConfigOnly,
      remoteMcpLoginAvailable: true,
    });
    scenario.render();
    const button = await screen.findByRole("button", { name: entry.button });
    const readsBeforeAuth = scenario.listReads;
    fireEvent.click(button);
    await scenario.waitForRemoteLogin();
    await waitFor(() =>
      expect(useMcpPendingAuthStore.getState().entries).toEqual({}),
    );

    expect(scenario.remoteCalls).toEqual([
      {
        hostId: entry.hostId,
        providerId: "codex",
        context: {
          scope: "global",
          workspaceRoot: null,
          serverName: "docs-server",
        },
        action: entry.action,
      },
    ]);
    expect(scenario.authCalls).toHaveLength(0);
    expect(scenario.awaitCalls).toHaveLength(0);
    expect(useMcpPendingAuthStore.getState().entries).toEqual({});
    expect(scenario.listReads).toBeGreaterThan(readsBeforeAuth);
  });

  it.each([
    {
      result: "busy" as const,
      reason: "Another app is using the sign-in port. Close it and try again.",
    },
    {
      result: "oldHost" as const,
      reason: "Update Traycer on that computer to sign in.",
    },
    {
      result: "other" as const,
      reason: "Sign in from Traycer on that computer.",
    },
  ])(
    "shows the remote sign-in refusal for $result and clears pending state",
    async (entry) => {
      const scenario = renderAuthScenario({
        hostId: "remote-personal",
        remoteMcpLoginAvailable: true,
        remoteMcpLoginResult: entry.result,
      });
      scenario.render();

      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
      await scenario.waitForRemoteLogin();
      await waitFor(() =>
        expect(useMcpPendingAuthStore.getState().entries).toEqual({}),
      );

      expect(await screen.findByText(entry.reason)).toBeTruthy();
      expect(scenario.authCalls).toHaveLength(0);
      expect(scenario.awaitCalls).toHaveLength(0);
      expect(useMcpPendingAuthStore.getState().entries).toEqual({});
    },
  );

  const outdatedEntry = remoteEntry("host-outdated", null);
  const mobileHintCases: readonly MobileHintCase[] = [
    {
      name: "owned physical host with known remote support",
      hostId: "host-self",
      directoryEntry: mobileEntry(
        "host-self",
        { kind: "user", id: "person-a" },
        false,
      ),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign in from the Traycer desktop app",
    },
    {
      name: "owned sandbox with known remote support",
      hostId: "sandbox-self",
      directoryEntry: mobileEntry(
        "sandbox-self",
        { kind: "user", id: "person-a" },
        true,
      ),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign in from the Traycer desktop app",
    },
    {
      name: "owned host with SSE service and known remote support",
      hostId: "host-sse",
      providerId: "opencode",
      directoryEntry: mobileEntry(
        "host-sse",
        { kind: "user", id: "person-a" },
        false,
      ),
      streamVersion: { major: 1, minor: 0 },
      serverTransport: {
        type: "sse",
        url: "https://docs.example.test/mcp",
        auth: null,
      },
      expected: "Sign in from the Traycer desktop app",
    },
    {
      name: "physical host before remote support is known",
      hostId: "host-unknown",
      directoryEntry: mobileEntry(
        "host-unknown",
        { kind: "user", id: "person-a" },
        false,
      ),
      expected: "Sign in from Traycer on that computer.",
    },
    {
      name: "physical host after remote support is absent",
      hostId: "host-absent",
      directoryEntry: mobileEntry(
        "host-absent",
        { kind: "user", id: "person-a" },
        false,
      ),
      streamVersion: false,
      expected: "Sign in from Traycer on that computer.",
    },
    {
      name: "physical host without auth polling",
      hostId: "host-no-poll",
      directoryEntry: mobileEntry(
        "host-no-poll",
        { kind: "user", id: "person-a" },
        false,
      ),
      methods: ["providers.list", "providers.mcpAuth"],
      expected: "Sign-in unavailable",
    },
    {
      name: "physical host owned by someone else",
      hostId: "host-other",
      directoryEntry: mobileEntry(
        "host-other",
        { kind: "user", id: "person-b" },
        false,
      ),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign in from Traycer on that computer.",
    },
    {
      name: "Cursor on an owned physical host with stream support",
      hostId: "host-cursor",
      providerId: "cursor",
      directoryEntry: mobileEntry(
        "host-cursor",
        { kind: "user", id: "person-a" },
        false,
      ),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign in from Traycer on that computer.",
    },
    {
      name: "team sandbox",
      hostId: "sandbox-team",
      directoryEntry: {
        ...remoteEntry("sandbox-team", sandboxFacts("team-1")),
        owner: { kind: "team", id: "team-1", name: "Team" },
      },
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign-in unavailable",
    },
    {
      name: "team physical computer with only a local route",
      hostId: "host-team",
      directoryEntry: {
        ...remoteEntry("host-team", null),
        owner: { kind: "team", id: "team-1", name: "Team" },
      },
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign in from Traycer on that computer.",
    },
    {
      name: "sandbox owned by someone else",
      hostId: "sandbox-other",
      directoryEntry: mobileEntry(
        "sandbox-other",
        { kind: "user", id: "person-b" },
        true,
      ),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign-in unavailable",
    },
    {
      name: "sandbox with unknown owner",
      hostId: "sandbox-owner-unknown",
      directoryEntry: mobileEntry("sandbox-owner-unknown", null, true),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign-in unavailable",
    },
    {
      name: "unsupported sandbox provider",
      hostId: "sandbox-cursor",
      providerId: "cursor",
      directoryEntry: mobileEntry(
        "sandbox-cursor",
        { kind: "user", id: "person-a" },
        true,
      ),
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign-in unavailable",
    },
    {
      name: "owned Codex sandbox without a negotiated stream method",
      hostId: "sandbox-codex-unknown",
      directoryEntry: mobileEntry(
        "sandbox-codex-unknown",
        { kind: "user", id: "person-a" },
        true,
      ),
      expected: "Sign-in unavailable",
    },
    {
      name: "missing directory entry",
      hostId: "host-missing",
      expected: "Sign-in unavailable",
    },
    {
      name: "Claude Code stdio service",
      hostId: "host-claude-stdio",
      providerId: "claude-code",
      directoryEntry: mobileEntry(
        "host-claude-stdio",
        { kind: "user", id: "person-a" },
        false,
      ),
      streamVersion: { major: 1, minor: 0 },
      serverTransport: { type: "stdio", command: "claude", env: null },
      expected: "Sign-in unavailable",
    },
    {
      name: "Codex stdio service on an owned physical host",
      hostId: "host-codex-stdio",
      providerId: "codex",
      directoryEntry: mobileEntry(
        "host-codex-stdio",
        { kind: "user", id: "person-a" },
        false,
      ),
      streamVersion: { major: 1, minor: 0 },
      serverTransport: { type: "stdio", command: "docs-mcp", env: null },
      expected: "Sign in from Traycer on that computer.",
    },
    {
      name: "owned physical host below the minimum version",
      hostId: "host-outdated",
      directoryEntry: {
        ...outdatedEntry,
        owner: { kind: "user", id: "person-a" },
        version: "1.9.0",
        remoteStatus: { ...outdatedEntry.remoteStatus, appVersion: "1.9.0" },
      },
      streamVersion: { major: 1, minor: 0 },
      expected: "Sign in from Traycer on that computer.",
    },
  ];

  it.each(mobileHintCases)(
    "shows the right mobile hint for $name",
    async (entry) => {
      setMobileApp(true);
      const scenario = renderAuthScenario({
        ...entry,
        viewerId: "person-a",
      });
      scenario.render();

      expect(await screen.findByText(entry.expected)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
      expect(scenario.remoteCalls).toHaveLength(0);
      expect(scenario.authCalls).toHaveLength(0);
    },
  );

  it("keeps one hint for login and force reauthentication when the row expands", async () => {
    setMobileApp(true);
    const scenario = renderAuthScenario({
      directoryEntry: mobileEntry(
        "host-a",
        { kind: "user", id: "person-a" },
        false,
      ),
      viewerId: "person-a",
      streamVersion: { major: 1, minor: 0 },
      authActions: ["login", "forceReauth"],
    });
    scenario.render();

    const hint = "Sign in from the Traycer desktop app";
    expect(await screen.findByText(hint)).toBeTruthy();
    expect(screen.getByText("Needs auth")).toBeTruthy();
    expect(screen.getAllByText(hint)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Expand docs-server" }));
    expect(screen.getAllByText(hint)).toHaveLength(1);
    expect(
      screen.getByText("Sign in to discover tools for this server."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Re-authenticate" }),
    ).toBeNull();
  });

  it("updates the hint when the negotiated stream version and viewer change", async () => {
    setMobileApp(true);
    const scenario = renderAuthScenario({
      directoryEntry: mobileEntry(
        "host-a",
        { kind: "user", id: "person-a" },
        false,
      ),
      viewerId: "person-a",
    });
    scenario.render();
    expect(
      await screen.findByText("Sign in from Traycer on that computer."),
    ).toBeTruthy();

    act(() => {
      recordNegotiatedStreamMethodVersions(
        "host-a",
        new Map([["providers.mcpRemoteLogin", { major: 1, minor: 0 }]]),
      );
    });
    expect(
      await screen.findByText("Sign in from the Traycer desktop app"),
    ).toBeTruthy();

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "person-b", username: "Other" },
      });
    });
    expect(
      await screen.findByText("Sign in from Traycer on that computer."),
    ).toBeTruthy();

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "person-a", username: "Person" },
      });
    });
    expect(
      await screen.findByText("Sign in from the Traycer desktop app"),
    ).toBeTruthy();

    act(() => {
      useAuthStore.setState({ contextMetadata: null });
    });
    expect(
      await screen.findByText("Sign in from Traycer on that computer."),
    ).toBeTruthy();
  });

  it.each([
    {
      name: "Error",
      serverStatus: "error" as const,
      statusDetail: "Connection failed.",
    },
    {
      name: "Disabled",
      serverStatus: "needs_auth" as const,
      serverEnabled: false,
    },
    {
      name: "Connecting…",
      serverStatus: "needs_auth" as const,
      discoveryPending: true,
    },
  ])(
    "keeps the phone hint beside $name and the existing row state",
    async (entry) => {
      setMobileApp(true);
      const scenario = renderAuthScenario({
        directoryEntry: mobileEntry(
          "host-a",
          { kind: "user", id: "person-a" },
          false,
        ),
        viewerId: "person-a",
        streamVersion: { major: 1, minor: 0 },
        ...entry,
      });
      scenario.render();

      expect(
        await screen.findByText("Sign in from the Traycer desktop app"),
      ).toBeTruthy();
      expect(screen.getByText(entry.name)).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Expand docs-server" }),
      );
      if (entry.serverStatus === "error") {
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        expect(
          screen.getAllByText("Connection failed.").length,
        ).toBeGreaterThan(0);
      }
    },
  );

  it.each([
    {
      name: "connected",
      serverStatus: "connected" as const,
      authActions: ["login", "logout"] as const,
    },
    { name: "connecting", serverStatus: "connecting" as const },
    { name: "disconnected", serverStatus: "disconnected" as const },
  ])(
    "keeps no auth hint for $name while retaining the mobile positive control",
    async (entry) => {
      setMobileApp(true);
      const positive = renderAuthScenario({
        directoryEntry: mobileEntry(
          "host-a",
          { kind: "user", id: "person-a" },
          false,
        ),
        viewerId: "person-a",
        streamVersion: { major: 1, minor: 0 },
        serverStatus: "needs_auth",
      });
      positive.render();
      expect(
        await screen.findByText("Sign in from the Traycer desktop app"),
      ).toBeTruthy();
      cleanup();

      const scenario = renderAuthScenario({
        directoryEntry: mobileEntry(
          "host-a",
          { kind: "user", id: "person-a" },
          false,
        ),
        viewerId: "person-a",
        streamVersion: { major: 1, minor: 0 },
        authActions: entry.authActions,
        serverStatus: entry.serverStatus,
      });
      scenario.render();
      await screen.findByText("docs-server");
      expect(
        screen.queryByText("Sign in from the Traycer desktop app"),
      ).toBeNull();
      expect(
        screen.queryByText("Sign in from Traycer on that computer."),
      ).toBeNull();
      expect(screen.queryByText("Sign-in unavailable")).toBeNull();
      if (entry.serverStatus === "connected") {
        expect(
          screen.getByRole("button", { name: "Log out docs-server" }),
        ).toBeTruthy();
      }
    },
  );

  it("keeps Not logged in and expanded discovery copy with the unavailable hint", async () => {
    setMobileApp(true);
    const scenario = renderAuthScenario({
      directoryEntry: mobileEntry(
        "host-a",
        { kind: "user", id: "person-a" },
        false,
      ),
      viewerId: "person-a",
      methods: ["providers.list", "providers.mcpAuth"],
      serverStatus: "needs_auth",
      statusDetail: "Not logged in",
    });
    scenario.render();
    expect(await screen.findByText("Sign-in unavailable")).toBeTruthy();
    expect(screen.getByText("Not logged in")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand docs-server" }));
    expect(
      screen.getByText("Sign in to discover tools for this server."),
    ).toBeTruthy();
  });

  // The website, like the phone, has no computer of its own to sign in on.
  it.each(mobileHintCases)(
    "shows the same hint on the website for $name",
    async (entry) => {
      setWebApp(true);
      const scenario = renderAuthScenario({
        ...entry,
        viewerId: "person-a",
      });
      scenario.render();

      expect(await screen.findByText(entry.expected)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
      expect(scenario.authCalls).toHaveLength(0);
    },
  );

  it("keeps the Sign in button outside the phone app", async () => {
    setMobileApp(true);
    const mobile = renderAuthScenario({
      directoryEntry: mobileEntry(
        "host-a",
        { kind: "user", id: "person-a" },
        false,
      ),
      viewerId: "person-a",
      streamVersion: { major: 1, minor: 0 },
    });
    mobile.render();
    expect(
      await screen.findByText("Sign in from the Traycer desktop app"),
    ).toBeTruthy();

    cleanup();
    setMobileApp(false);
    const scenario = renderAuthScenario({
      directoryEntry: mobileEntry(
        "host-a",
        { kind: "user", id: "person-a" },
        false,
      ),
      viewerId: "person-a",
      streamVersion: { major: 1, minor: 0 },
    });
    scenario.render();
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(
      screen.queryByText("Sign in from the Traycer desktop app"),
    ).toBeNull();
  });

  // The runner can sign in remotely here, so only the phone check stops it. The
  // computer's refusal reads like a row hint, so it is read from the row's alert.
  it.each([
    {
      name: "a computer",
      hostId: "host-self",
      sandbox: false,
      reason: "Sign in from Traycer on that computer.",
    },
    {
      name: "a cloud computer",
      hostId: "cloud-host",
      sandbox: true,
      reason: "This sign-in isn't available on cloud computers.",
    },
  ])(
    "refuses sign-in on the phone after adding a service on $name",
    async (entry) => {
      setMobileApp(true);
      const scenario = renderAuthScenario({
        hostId: entry.hostId,
        directoryEntry: mobileEntry(
          entry.hostId,
          { kind: "user", id: "person-a" },
          entry.sandbox,
        ),
        viewerId: "person-a",
        streamVersion: { major: 1, minor: 0 },
        remoteMcpLoginAvailable: true,
      });
      scenario.render();
      await screen.findByText("docs-server");

      fireEvent.click(screen.getByRole("button", { name: "Add MCP server" }));
      const dialog = within(screen.getByTestId("provider-mcp-add-dialog"));
      fireEvent.change(dialog.getByLabelText("Name"), {
        target: { value: "added-server" },
      });
      fireEvent.change(dialog.getByLabelText("Server URL"), {
        target: { value: "https://added.example.test/mcp" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "OAuth" }));
      fireEvent.click(dialog.getByRole("button", { name: "Add server" }));

      const refusal = await screen.findByRole("alert");
      expect(refusal.textContent).toBe(entry.reason);
      expect(refusal.closest("li")?.textContent).toContain("added-server");
      expect(scenario.authCalls).toHaveLength(0);
      expect(scenario.remoteCalls).toHaveLength(0);
    },
  );

  it.each([
    {
      name: "without an auth scope",
      authScopes: [] as const,
      serverStatus: "needs_auth" as const,
    },
    {
      name: "for config-only service",
      authScopes: ["global"] as const,
      serverStatus: "config_only" as const,
      serverConfigOnly: true,
    },
  ])(
    "keeps the positive phone hint and shows no action $name",
    async (entry) => {
      setMobileApp(true);
      const positive = renderAuthScenario({
        directoryEntry: mobileEntry(
          "host-a",
          { kind: "user", id: "person-a" },
          false,
        ),
        viewerId: "person-a",
        streamVersion: { major: 1, minor: 0 },
      });
      positive.render();
      expect(
        await screen.findByText("Sign in from the Traycer desktop app"),
      ).toBeTruthy();
      cleanup();

      const scenario = renderAuthScenario({
        directoryEntry: mobileEntry(
          "host-a",
          { kind: "user", id: "person-a" },
          false,
        ),
        viewerId: "person-a",
        streamVersion: { major: 1, minor: 0 },
        ...entry,
      });
      scenario.render();
      await screen.findByText("docs-server");
      expect(
        screen.queryByText("Sign in from the Traycer desktop app"),
      ).toBeNull();
      expect(
        screen.queryByText("Sign in from Traycer on that computer."),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    },
  );

  it("uses the same tuple, opens a delayed URL once across reads and navigation, and refreshes after done", async () => {
    vi.useFakeTimers();
    const scenario = renderAuthScenario({
      awaitResults: [
        {
          kind: "authorizationUrl",
          authorizationUrl: "https://auth.example.test/authorize",
        },
        {
          kind: "authorizationUrl",
          authorizationUrl: "https://auth.example.test/authorize",
        },
        { kind: "done" },
      ],
    });
    linkMock.openLink.mockResolvedValue(undefined);
    const page = scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(scenario.authCalls).toEqual([
      {
        providerId: "codex",
        action: {
          action: "login",
          scope: "global",
          workspaceRoot: null,
          serverName: "docs-server",
        },
      },
    ]);
    expect(scenario.awaitCalls).toHaveLength(1);
    expect(scenario.awaitCalls[0]).toEqual({
      providerId: "codex",
      context: {
        scope: "global",
        workspaceRoot: null,
        serverName: "docs-server",
      },
    });
    expect(linkMock.openLink).toHaveBeenCalledTimes(1);

    scenario.setServerStatus("connected");
    await act(async () => {
      await scenario.queryClient.invalidateQueries();
    });
    const readsAfterManualRefresh = scenario.listReads;
    expect(
      Object.values(useMcpPendingAuthStore.getState().entries),
    ).toHaveLength(1);

    page.unmount();
    scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(scenario.awaitCalls).toHaveLength(3);
    expect(
      scenario.awaitCalls.every(
        (call) =>
          call.providerId === "codex" &&
          call.context.scope === "global" &&
          call.context.workspaceRoot === null &&
          call.context.serverName === "docs-server",
      ),
    ).toBe(true);
    expect(linkMock.openLink).toHaveBeenCalledTimes(1);
    expect(scenario.listReads).toBeGreaterThan(readsAfterManualRefresh);
  });

  it("opens a legacy immediate authorization URL", async () => {
    vi.useFakeTimers();
    const scenario = renderAuthScenario({
      startResult: {
        kind: "authorizationUrl",
        authorizationUrl: "https://auth.example.test/authorize",
      },
      awaitResults: [{ kind: "done" }],
    });
    linkMock.openLink.mockResolvedValue(undefined);
    scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(linkMock.openLink).toHaveBeenCalledTimes(1);
    expect(scenario.awaitCalls).toHaveLength(1);
  });

  it("makes one final status read when Settings returns after the poll deadline", async () => {
    vi.useFakeTimers();
    const scenario = renderAuthScenario({
      awaitResults: [{ kind: "pending" }],
    });
    const page = scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(scenario.awaitCalls).toHaveLength(1);
    const [entry] = Object.values(useMcpPendingAuthStore.getState().entries);
    expect(entry).toBeDefined();

    page.unmount();
    vi.setSystemTime(entry.startedAt + 180_001);
    scenario.enqueueAwaitResult({ kind: "done" });
    scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(scenario.awaitCalls).toHaveLength(2);
    expect(useMcpPendingAuthStore.getState().entries).toEqual({});
    expect(linkMock.openLink).not.toHaveBeenCalled();
  });

  it("shows a terminal auth error inline", async () => {
    vi.useFakeTimers();
    const scenario = renderAuthScenario({
      awaitResults: [
        {
          kind: "error",
          code: "unsupported_action",
          detail: "Authentication could not be completed.",
        },
      ],
    });
    scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const error = screen.getByText("Authentication could not be completed.");
    expect(error.closest("li")?.textContent).toContain("docs-server");
    expect(linkMock.openLink).not.toHaveBeenCalled();
  });

  it("shows provider instructions inline", async () => {
    vi.useFakeTimers();
    const scenario = renderAuthScenario({
      awaitResults: [
        {
          kind: "pendingInstruction",
          instruction: "Run the provider sign-in command.",
        },
      ],
    });
    scenario.render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const instruction = screen.getByText("Run the provider sign-in command.");
    expect(instruction.closest("li")?.textContent).toContain("docs-server");
    expect(linkMock.openLink).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "another computer",
      hostId: "remote-personal",
      methods: [
        "providers.list",
        "providers.mcpAuth",
        "providers.awaitMcpAuth",
      ],
      reason: "Sign in from Traycer on that computer.",
      runnerHostAvailable: false,
    },
    {
      name: "a cloud computer",
      hostId: "cloud-host",
      methods: [
        "providers.list",
        "providers.mcpAuth",
        "providers.awaitMcpAuth",
      ],
      reason: "This sign-in isn't available on cloud computers.",
      runnerHostAvailable: false,
    },
    {
      name: "a computer without auth polling",
      hostId: "host-a",
      methods: ["providers.list", "providers.mcpAuth"],
      reason: "Update Traycer on this computer to sign in.",
      runnerHostAvailable: true,
    },
  ])("refuses sign-in on $name without starting auth", async (entry) => {
    const scenario = renderAuthScenario(entry);
    scenario.render();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    expect(screen.getByText(entry.reason)).toBeTruthy();
    expect(scenario.authCalls).toHaveLength(0);
    expect(scenario.awaitCalls).toHaveLength(0);
    expect(linkMock.openLink).not.toHaveBeenCalled();
  });
});

interface Page {
  readonly answer: { current: "transport" | "answered" };
  readonly reads: { current: number };
}

function renderPage(): Page {
  const answer: Page["answer"] = { current: "transport" };
  const reads = { current: 0 };
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "providers.list": () => {
      reads.current += 1;
      if (answer.current === "transport") {
        return Promise.reject(
          new RetryableTransportError({
            replaySafetyFromKey: false,
            code: "RPC_ERROR",
            message: "The relay did not answer.",
            requestId: "req-away",
            method: "providers.list",
            fatalDetails: null,
          }),
        );
      }
      return Promise.resolve({
        providers: [],
        native: {
          ok: true as const,
          kind: "mcp" as const,
          servers: [DOCS_SERVER],
        },
      });
    },
  };
  hostMock.client = buildEnvironmentClient({
    hostId: "host-a",
    handlers,
  }).client;
  recordNegotiatedHostMethods("host-a", ["providers.list"]);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <ProviderMcpTab
          providerId="codex"
          capabilities={CAPS}
          providerLabel="Codex"
          cliBinaryResolved
        />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return { answer, reads };
}

describe("<ProviderMcpTab /> a cold list the computer never answered", () => {
  it("draws the tab's own Retry inside the away notice, and a press reads again and brings the servers back", async () => {
    const page = renderPage();

    const notice = await screen.findByTestId("host-scope-unreachable");
    expect(notice.textContent).toContain(AWAY_TITLE);
    const retry = within(notice).getByRole("button", { name: "Retry" });
    expect(screen.queryByText(OWN_TITLE)).toBeNull();
    const readsBefore = page.reads.current;

    page.answer.current = "answered";
    await userEvent.click(retry);

    expect(await screen.findByText("docs-server")).toBeTruthy();
    expect(page.reads.current).toBeGreaterThan(readsBefore);
    expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    expect(screen.queryByText(OWN_TITLE)).toBeNull();
  });
});
