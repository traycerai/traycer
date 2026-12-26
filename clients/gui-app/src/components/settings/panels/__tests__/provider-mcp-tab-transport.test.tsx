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
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hostMock.client,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => hostMock.activeHostId,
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
import type {
  ProviderMcpCapabilities,
  NativeAuthResult,
  ProviderMcpServer,
} from "@traycer/protocol/host/provider-native-schemas";
import { ProviderMcpTab } from "@/components/settings/panels/provider-mcp-tab";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { setMobileApp } from "@/lib/mobile-app";
import { useMcpPendingAuthStore } from "@/stores/settings/mcp-pending-auth-store";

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
  authActions: ["login"],
  actionScopes: { ...CAPS.actionScopes, auth: ["global"] },
};

beforeEach(() => {
  serveComputer("host-a");
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetNegotiatedManifests();
  useMcpPendingAuthStore.setState({ entries: {} });
  hostMock.client = null;
  hostMock.activeHostId = "host-a";
  hostMock.localHostId = "host-a";
  linkMock.openLink.mockReset();
  setMobileApp(false);
});

interface AuthScenarioOptions {
  readonly hostId?: string;
  readonly localHostId?: string;
  readonly methods?: readonly string[];
  readonly startResult?: NativeAuthResult;
  readonly awaitResults?: readonly NativeAuthResult[];
  readonly serverStatus?: ProviderMcpServer["status"];
  readonly serverConfigOnly?: boolean;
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
  readonly authActions?: ProviderMcpCapabilities["authActions"];
}

function renderAuthScenario(options: AuthScenarioOptions) {
  const hostId = options.hostId ?? "host-a";
  hostMock.activeHostId = hostId;
  hostMock.localHostId = options.localHostId ?? "host-a";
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
          servers: [
            {
              ...DOCS_SERVER,
              status: serverStatus,
              configOnly: options.serverConfigOnly ?? DOCS_SERVER.configOnly,
              transport:
                options.serverConfigOnly === true
                  ? { ...DOCS_SERVER.transport, auth: { type: "oauth" } }
                  : DOCS_SERVER.transport,
            },
          ],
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
  recordNegotiatedHostMethods(hostId, [
    ...(options.methods ?? [
      "providers.list",
      "providers.mcpAuth",
      "providers.awaitMcpAuth",
    ]),
  ]);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const runnerHost =
    options.runnerHostAvailable === false
      ? null
      : new MockRunnerHost({
          signInUrl: "https://auth.traycer.invalid/sign-in",
          authnBaseUrl: "https://authn.traycer.invalid",
          localHost: null,
          hosts: [],
          workspaceFolderPickerPaths: undefined,
          hasLocalHost: undefined,
          traycerCli: undefined,
        });
  const remoteCalls: Array<{
    hostId: string;
    providerId: string;
    context: {
      scope: string;
      workspaceRoot: string | null;
      serverName: string;
    };
    action: "login" | "logout" | "forceReauth";
  }> = [];
  let remoteLoginPromise: Promise<
    NonNullable<AuthScenarioOptions["remoteMcpLoginResult"]>
  > | null = null;
  if (runnerHost !== null && options.remoteMcpLoginAvailable === true) {
    Object.assign(runnerHost, {
      remoteMcpLogin: (request: (typeof remoteCalls)[number]) => {
        remoteCalls.push(request);
        remoteLoginPromise = Promise.resolve(
          options.remoteMcpLoginResult ?? "done",
        );
        return remoteLoginPromise;
      },
    });
  }
  const tab = (
    <ProviderMcpTab
      providerId="codex"
      capabilities={{
        ...AUTH_CAPS,
        authActions: options.authActions ?? AUTH_CAPS.authActions,
      }}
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
    waitForRemoteLogin: async (): Promise<void> => {
      await remoteLoginPromise;
    },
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
      remoteMcpLoginAvailable: true,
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
      remoteMcpLoginAvailable: true,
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
      remoteMcpLoginAvailable: true,
    },
    {
      name: "own cloud computer",
      hostId: "cloud-host",
      action: "forceReauth" as const,
      button: "Re-authenticate",
      authActions: ["login", "forceReauth"] as const,
      serverStatus: "needs_auth" as const,
      serverConfigOnly: false,
      remoteMcpLoginAvailable: true,
    },
  ])("routes $action to $name through the runner host", async (entry) => {
    const scenario = renderAuthScenario({
      hostId: entry.hostId,
      authActions: [...entry.authActions],
      remoteMcpLoginResult: entry.remoteMcpLoginResult ?? "done",
      serverStatus: entry.serverStatus,
      serverConfigOnly: entry.serverConfigOnly,
      remoteMcpLoginAvailable: entry.remoteMcpLoginAvailable,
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

  it.each([
    {
      name: "another computer",
      hostId: "remote-personal",
      reason: "Sign in from Traycer on that computer.",
    },
    {
      name: "a cloud computer",
      hostId: "cloud-host",
      reason: "This sign-in isn't available on cloud computers.",
    },
  ])("keeps the $name refusal on mobile", async (entry) => {
    setMobileApp(true);
    const scenario = renderAuthScenario({
      hostId: entry.hostId,
      remoteMcpLoginAvailable: true,
    });
    scenario.render();

    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    expect(screen.getByText(entry.reason)).toBeTruthy();
    expect(scenario.remoteCalls).toHaveLength(0);
    expect(scenario.authCalls).toHaveLength(0);
  });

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
      localHostId: "host-a",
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
      localHostId: "host-a",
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
      localHostId: "host-a",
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
