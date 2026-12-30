import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import * as intervals from "@/lib/dom/visible-interval";
import { rereadMountedQueries } from "@/lib/host/reread-mounted-queries";
import { responseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { configurationMcpServersKey } from "@/hooks/environment/team/use-mcp-servers";
import { withRouter } from "@/__tests__/connector-router";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import { listActivity } from "@/lib/list-reads";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import {
  ALL_METHODS,
  handlers,
  offFor,
} from "./environment-mcp-servers-test-support";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  negotiateMethodsOn,
  WINDOW_HOST_ID,
} from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
  mountSignedInTeamPage,
  poolSource,
  requireViewingHostClient,
  teamHostBoundary,
} from "./team-configuration-test-support";
import {
  press,
  connectedOAuthAuthnServer,
  settled,
} from "./environment-connectors-plain-row-support";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";

const methods = { ...ALL_METHODS, "providers.list": { major: 10, minor: 25 } };
const servers = () => [
  declaredServer({ serverId: "srv-a", name: "docs" }),
  declaredServer({ serverId: "srv-b", name: "disabled", item: null }),
];

it("refreshes warm provider lists once per shared connector and follows an older poll", async () => {
  negotiateMethods(methods);
  const count = vi.spyOn(listActivity, "count");
  const old = { ...hostMcpServer("docs", ["search"]), discoveryId: "shared" };
  const hostServers = [old, hostMcpServer("disabled", [])];
  const providers = ["codex", "opencode"] as const;
  const pending = Promise.withResolvers<void>();
  const requests = handlers({ servers, hostServers, providers });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  const forced: string[] = [];
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      const native = request.native;
      if (native?.kind === "mcpDiscover" && native.forceRefresh) {
        forced.push(native.serverName);
        hostServers[0] = {
          ...hostMcpServer("docs", ["fetch"]),
          discoveryId: "shared",
        };
      }
      return list(request);
    },
  });
  const keys = providers.map((providerId) =>
    providersNativeQueryKeys.mcpList(WINDOW_HOST_ID, {
      providerId,
      account: "environment",
      scope: "global",
      workspaceRoot: null,
    }),
  );
  for (const queryKey of keys)
    harness.queryClient.setQueryData(queryKey, {
      servers: [...hostServers],
      notices: [],
      coverage: null,
      refreshError: null,
    });
  const first = keys[0];
  const before = harness.queryClient.getQueryData(first);
  const queryFn = () => pending.promise.then(() => before);
  const poll = harness.queryClient.fetchQuery({
    queryKey: first,
    staleTime: 0,
    queryFn,
  });
  const rendered = render(<EnvironmentMcpServersPage />, {
    wrapper: withRouter(harness),
  });
  await waitFor(() => expect(forced).toEqual(["docs"]));
  await press("docs", "Tools");
  await act(async () => {
    pending.resolve();
    await poll;
  });
  expect(await screen.findByText("Fetch")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Search")).toBeNull());
  rendered.rerender(<EnvironmentMcpServersPage />);
  expect(forced).toEqual(["docs"]);
  expect(count).toHaveBeenCalledWith("host-relay:page", "trigger", 1);
  for (const queryKey of keys)
    expect(harness.queryClient.getQueryData(queryKey)).toMatchObject({
      servers: hostServers,
    });
});

it("keeps a late discovery on the computer that was selected at dispatch", async () => {
  negotiateMethods(methods);
  negotiateMethodsOn(mockRemoteHostEntry.hostId, methods);
  const old = Promise.withResolvers<void>();
  const hostServers: ProviderMcpServer[] = [
    { ...hostMcpServer("docs", ["search"]), discoveryId: "same-id" },
  ];
  const requests = handlers({ servers, hostServers, providers: ["codex"] });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  let attempts = 0;
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      if (request.native?.kind === "mcpDiscover") {
        attempts++;
        if (attempts === 1) {
          const result = list(request);
          return old.promise.then(() => result);
        }
        hostServers[0] = {
          ...hostMcpServer("docs", ["fetch"]),
          discoveryId: "same-id",
        };
      }
      return list(request);
    },
  });
  const rendered = render(<EnvironmentMcpServersPage />, {
    wrapper: withRouter(harness),
  });
  await waitFor(() => expect(attempts).toBe(1));
  teamHostBoundary.client = requireViewingHostClient();
  rendered.rerender(<EnvironmentMcpServersPage />);
  await waitFor(() => expect(attempts).toBe(2));
  await press("docs", "Tools");
  expect(await screen.findByText("Fetch")).toBeTruthy();
  const calls = harness.messenger.calls.filter(
    (call) =>
      call.method === "providers.list" &&
      JSON.stringify(call.params).includes("mcpDiscover"),
  );
  expect(calls.map((call) => call.authority.endpoint.hostId)).toEqual([
    WINDOW_HOST_ID,
    mockRemoteHostEntry.hostId,
  ]);
  await act(() => {
    old.resolve();
    return old.promise;
  });
  await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
  expect(screen.queryByText("Search")).toBeNull();
  expect(screen.getByText("Fetch")).toBeTruthy();
});

it("discovers each eligible target again on returning, including accountless Antigravity", async () => {
  negotiateMethods(methods);
  const hostServers = [
    hostMcpServer("docs", ["search"]),
    hostMcpServer("notes", ["open"]),
  ];
  const forced: string[] = [];
  const requests = handlers({
    servers: () => [
      ...servers(),
      declaredServer({
        serverId: "srv-c",
        name: "notes",
        item: {
          key: "notes",
          revision: 1,
          toolToggles: {},
          offFor: offFor(["codex"]),
        },
      }),
    ],
    hostServers,
    providers: ["codex", "antigravity"],
  });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      const native = request.native;
      if (
        native?.kind === "mcpDiscover" &&
        native.account === null &&
        native.forceRefresh
      ) {
        forced.push(native.providerId + "/" + native.serverName);
        if (native.providerId === "antigravity")
          hostServers[1] = hostMcpServer("notes", [
            forced.length > 2 ? "fetch" : "search",
          ]);
      }
      return list(request);
    },
  });
  harness.queryClient.setQueryDefaults(["host"], { gcTime: Infinity });
  const rendered = render(<EnvironmentMcpServersPage />, {
    wrapper: withRouter(harness),
  });
  await waitFor(() => expect(forced).toHaveLength(2));
  await press("notes", "Tools");
  expect(await screen.findByText("Search")).toBeTruthy();
  rendered.rerender(<div />);
  rendered.rerender(<EnvironmentMcpServersPage />);
  await press("notes", "Tools");
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(forced.sort()).toEqual([
    "antigravity/notes",
    "antigravity/notes",
    "codex/docs",
    "codex/docs",
  ]);
});

it.each(["empty", "failed"])(
  "confirms a target after a pre-arrival list is %s",
  async (outcome) => {
    negotiateMethods(methods);
    const hostServers = [hostMcpServer("docs", ["search"])];
    const discoverServer = vi.fn(() => {
      hostServers[0] = hostMcpServer("docs", ["fetch"]);
      return hostServers[0];
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers, hostServers, providers: ["codex"], discoverServer }),
    );
    // The page used to omit the account. Hold both keys so reverting the
    // selector still reaches the race with the original provider list.
    const keys = (["environment", null] as const).map((account) =>
      providersNativeQueryKeys.mcpList(WINDOW_HOST_ID, {
        providerId: "codex",
        scope: "global",
        workspaceRoot: null,
        account,
      }),
    );
    const pending = Promise.withResolvers<void>();
    const queryFn = () =>
      pending.promise.then(() => ({
        servers: [],
        notices: [],
        coverage: null,
        refreshError: null,
      }));
    const earlier = Promise.allSettled(
      keys.map((queryKey) =>
        harness.queryClient.fetchQuery({ queryKey, queryFn, retry: false }),
      ),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() =>
      expect(
        keys.some((queryKey) =>
          harness.queryClient
            .getQueryCache()
            .find({ queryKey, exact: true })
            ?.getObserversCount(),
        ),
      ).toBe(true),
    );
    await act(async () => {
      if (outcome === "empty") pending.resolve();
      else pending.reject(new Error("old read failed"));
      await earlier;
    });
    await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
    await press("docs", "Tools");
    expect(await screen.findByText("Fetch")).toBeTruthy();
  },
);

it("keeps the ordinary Codex read on a 10.24 host without arrival discovery", async () => {
  negotiateMethods({ ...methods, "providers.list": { major: 10, minor: 24 } });
  const discoverServer = vi.fn(() => hostMcpServer("docs", ["unexpected"]));
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({
      servers,
      hostServers: [hostMcpServer("docs", ["search"])],
      providers: ["codex"],
      discoverServer,
    }),
  );
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await press("docs", "Tools");
  expect(await screen.findByText("Search")).toBeTruthy();
  expect(discoverServer).not.toHaveBeenCalled();
});

it("targets Retry at the accountless Antigravity connector after a failed arrival", async () => {
  negotiateMethods(methods);
  const failed = {
    ...hostMcpServer("docs", []),
    status: "error" as const,
    statusDetail: "HTTP 503",
  };
  const discoverServer = vi
    .fn()
    .mockReturnValueOnce(failed)
    .mockReturnValue(hostMcpServer("docs", ["fetch"]));
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({
      servers,
      hostServers: [failed],
      providers: ["antigravity"],
      discoverServer,
    }),
  );
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
  await press("docs", "Tools");
  await setupConnectorUser().click(
    await screen.findByRole("button", { name: "Retry" }),
  );
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(discoverServer).toHaveBeenCalledTimes(2);
});

function capturePolls() {
  const ticks = new Set<() => void>();
  const original = intervals.startVisibleInterval;
  vi.spyOn(intervals, "startVisibleInterval").mockImplementation((options) => {
    if (options.intervalMs !== 800) return original(options);
    // Drive ticks explicitly, keeping the real catch-up on show.
    const stop = original({ ...options, intervalMs: 60_000 });
    ticks.add(options.tick);
    return () => {
      stop();
      ticks.delete(options.tick);
    };
  });
  return ticks;
}

async function pollTools(
  ticks: ReadonlySet<() => void>,
  harness: TeamPageHarness,
) {
  await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
  act(() => {
    for (const tick of [...ticks]) tick();
  });
  await settled(harness);
}

it.each([false, true])(
  "only looks up the environment and targets the connected OAuth relay on a cold page (pending %s)",
  async (pending) => {
    const ticks = capturePolls();
    negotiateMethods(methods);
    const declaration = declaredServer({
      serverId: "srv-a",
      name: "docs",
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const relay = {
      ...hostMcpServer("docs", ["fetch"]),
      discoveryPending: pending,
      transport: {
        type: "http" as const,
        url: "https://auth.example.com/api/v3/mcp-relay/srv-a",
        auth: null,
      },
    };
    const requests = handlers({
      servers: () => [declaration],
      hostServers: [relay],
      providers: ["codex"],
    });
    const list = requests["providers.list"];
    if (!list) throw new Error("missing list");
    const reads: unknown[] = [];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...requests,
      "providers.list": (request) => {
        if (request.native) reads.push(request.native);
        return list(request);
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [connectedOAuthAuthnServer(declaration)],
        }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => expect(reads).toHaveLength(3));
    await settled(harness);
    const target = {
      providerId: "codex",
      scope: "global",
      workspaceRoot: null,
      account: null,
    };
    expect(ticks.size).toBe(0);
    expect(reads).toEqual([
      { ...target, kind: "mcp" },
      {
        ...target,
        kind: "mcpDiscover",
        serverName: "docs",
        forceRefresh: true,
      },
      { ...target, kind: "mcp" },
    ]);
    if (pending) {
      await press("docs", "Tools");
      await waitFor(() => expect(ticks.size).toBe(1));
      await setupConnectorUser().click(
        screen.getByRole("button", { name: "Close" }),
      );
      await waitFor(() => expect(ticks.size).toBe(0));
    }
  },
);

function coldCommand() {
  const command = declaredServer({
    name: "docs",
    serverId: "770e8400-e29b-41d4-a716-446655440200",
    transport: "stdio",
    url: null,
    command: "docs-cli",
  });
  const cold: ProviderMcpServer = {
    ...hostMcpServer("docs", []),
    status: "config_only",
    configOnly: true,
    transport: { type: "stdio", command: "docs-cli", env: null },
  };
  const ready = {
    ...hostMcpServer("docs", ["fetch"]),
    transport: cold.transport,
  };
  return { command, cold, ready };
}

it.each([
  ["codex", "cold"],
  ["antigravity", "cold"],
  ["antigravity", "warm with ID"],
  ["antigravity", "warm without ID"],
] as const)(
  "starts native %s discovery from Tools when the provider catalog fails (%s)",
  async (provider, cache) => {
    negotiateMethods(methods);
    const { command, cold, ready } = coldCommand();
    const ticks = capturePolls();
    const warm = cache !== "cold";
    const answer: ProviderMcpServer = warm
      ? { ...cold, status: "disconnected", configOnly: false }
      : ready;
    const identity = cache === "warm without ID" ? {} : { discoveryId: "cmd" };
    const hostServers: ProviderMcpServer[] = [{ ...cold, ...identity }];
    const item = {
      key: "docs",
      revision: 1,
      toolToggles: {},
      offFor: offFor(
        ORDERED_PROVIDERS.map((p) => p.providerId).filter(
          (id) => id !== provider,
        ),
      ),
    };
    const requests = handlers({
      servers: () => [{ ...command, item }],
      hostServers,
    });
    const list = requests["providers.list"];
    if (!list) throw new Error("missing list");
    const reads: string[] = [];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...requests,
      "providers.list": (request) => {
        const native = request.native;
        if (!native) throw new Error("catalog unavailable");
        reads.push(native.kind);
        if (native.kind !== "mcp" && native.kind !== "mcpDiscover")
          throw new Error("unexpected action");
        if (native.providerId !== provider)
          throw new Error("unexpected provider");
        if (provider === "antigravity") {
          if (native.account !== null)
            throw new Error("expected accountless read");
          if (native.kind === "mcpDiscover" && native.forceRefresh)
            hostServers[0] = { ...answer, ...identity };
        } else if (
          native.kind === "mcp" &&
          !("account" in native) &&
          hostServers[0].status === "config_only"
        ) {
          hostServers[0] = { ...cold, discoveryPending: true };
        }
        return list(request);
      },
    });
    if (warm)
      harness.queryClient.setQueryDefaults(["host"], { gcTime: 5 * 60_000 });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await settled(harness);
    expect(reads).toEqual([]);
    await press("docs", "Tools");
    await settled(harness);
    if (provider === "codex") {
      expect(reads).toEqual(["mcp"]);
      expect(screen.getByText("Connecting…")).toBeTruthy();
      hostServers[0] = ready;
      act(() => {
        for (const tick of [...ticks]) tick();
      });
    }
    async function expectSettledPanel() {
      if (!warm) return expect(await screen.findByText("Fetch")).toBeTruthy();
      const retry = await screen.findByRole("button", { name: "Retry" });
      expect(retry.hasAttribute("disabled")).toBe(false);
    }
    await expectSettledPanel();
    expect(reads).toEqual(
      provider === "codex" ? ["mcp", "mcp"] : ["mcp", "mcpDiscover", "mcp"],
    );
    if (provider === "antigravity") {
      await setupConnectorUser().click(
        screen.getByRole("button", { name: "Close" }),
      );
      await settled(harness);
      const onClose = reads.length;
      await press("docs", "Tools");
      await settled(harness);
      await expectSettledPanel();
      if (warm) expect(reads.slice(onClose)).toEqual([]);
      else
        expect(reads.filter((kind) => kind === "mcpDiscover")).toHaveLength(1);
    }
    expect(ticks.size).toBe(0);
  },
);

async function openColdCommand(start: "cold" | "failed" | "running") {
  negotiateMethods(methods);
  const { command, cold: initial, ready: answer } = coldCommand();
  const cold = { ...initial, discoveryId: "command" };
  const ready = { ...answer, discoveryId: cold.discoveryId };
  const pending = Promise.withResolvers<ProviderMcpServer>();
  const discoverServer = vi.fn(() => pending.promise);
  const hostServers: ProviderMcpServer[] = [
    { ...cold, discoveryPending: start === "running" },
  ];
  if (start === "failed") {
    const failure = {
      ...cold,
      status: "error" as const,
      statusDetail: "HTTP 503",
    };
    discoverServer.mockImplementationOnce(() => {
      hostServers[0] = failure;
      return Promise.resolve(failure);
    });
  }
  const recovery = { failures: 0, reads: 0 };
  const requests = handlers({
    servers: () => [command],
    providers: ["codex"],
    hostServers,
    discoverServer,
  });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      if (request.native?.kind === "mcp" && discoverServer.mock.calls.length) {
        recovery.reads++;
        if (recovery.failures > 0) {
          recovery.failures--;
          throw new Error("snapshot unavailable");
        }
      }
      return list(request);
    },
  });
  const rendered = render(<EnvironmentMcpServersPage />, {
    wrapper: withRouter(harness),
  });
  await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
  await press("docs", "Tools");
  return {
    rendered,
    cold,
    ready,
    pending,
    hostServers,
    discoverServer,
    harness,
    recovery,
  };
}

const localTimeout = responseTimeoutMessage(30_000);
const remoteTimeout =
  "Remote unary 'providers.list' timed out awaiting a response";
it.each([
  ["arrival", localTimeout, 0],
  ["Retry", localTimeout, 0],
  ["arrival", remoteTimeout, 0],
  ["Retry", remoteTimeout, 0],
  ["arrival", localTimeout, 1],
  ["Retry", remoteTimeout, 1],
] as const)(
  "observes cold completion after %s (%s, %i failed snapshots) without another force",
  async (step, timeout, failures) => {
    const ticks = capturePolls();
    const {
      cold,
      ready,
      pending,
      hostServers,
      discoverServer,
      harness,
      recovery,
    } = await openColdCommand(step === "Retry" ? "failed" : "cold");
    if (step === "Retry") {
      await settled(harness);
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() => expect(discoverServer).toHaveBeenCalledTimes(2));
    }
    hostServers[0] = { ...cold, discoveryPending: true };
    recovery.failures = failures;
    act(() => pending.reject(new Error(timeout)));
    await settled(harness);
    if (failures) await pollTools(ticks, harness);
    hostServers[0] = ready;
    await pollTools(ticks, harness);
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledTimes(step === "Retry" ? 2 : 1);
  },
);

it.each([true, false])(
  "discovers the same command again after turning it off and back on (IDs %s)",
  async (identified) => {
    negotiateMethods(methods);
    const { command, cold, ready } = coldCommand();
    let enabled = true;
    const hostServers: ProviderMcpServer[] = [
      identified ? { ...cold, discoveryId: "first" } : cold,
    ];
    const discoverServer = vi.fn(() => {
      hostServers[0] = { ...ready, discoveryId: hostServers[0].discoveryId };
      return hostServers[0];
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [enabled ? command : { ...command, item: null }],
        providers: ["codex"],
        hostServers,
        discoverServer,
      }),
    );
    const path = "/api/v3/environments/env-a";
    harness.cloudResponses.set(
      `PATCH ${path}/mcp-servers/${command.serverId}`,
      () => ({ status: 200, text: "{}" }),
    );
    harness.cloudResponses.set(`DELETE ${path}/items/mcp_server`, () => {
      enabled = false;
      hostServers.length = 0;
      return { status: 204, text: "" };
    });
    harness.cloudResponses.set(`PUT ${path}/items/mcp_server`, () => {
      enabled = true;
      hostServers.push(identified ? { ...cold, discoveryId: "second" } : cold);
      return {
        status: 200,
        text: JSON.stringify({ item: null, replayed: false, revision: 4 }),
      };
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
    await settled(harness);
    await press("docs", "Turn off");
    await screen.findByRole("button", { name: "Turn on docs" });
    await settled(harness);
    await press("docs", "Turn on");
    await waitFor(() => expect(enabled).toBe(true));
    await settled(harness);
    await press("docs", "Tools");
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledTimes(2);
  },
);

it("shows Connecting and disables Retry until a cold command settles", async () => {
  const { pending, ready, hostServers, discoverServer } =
    await openColdCommand("cold");
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Connecting…")).toBeTruthy();
  hostServers[0] = ready;
  act(() => pending.resolve(ready));
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(discoverServer).toHaveBeenCalledOnce();
});

it.each(["command", "arguments"])(
  "confirms replacement %s while its provider list is still mounted",
  async (change) => {
    negotiateMethods(methods);
    const { command, cold, ready } = coldCommand();
    let current = command;
    const hostServers = [cold];
    const reads: string[] = [];
    const requests = handlers({
      servers: () => [current],
      providers: ["codex"],
      hostServers,
      discoverServer: () => {
        hostServers[0] = { ...ready, transport: hostServers[0].transport };
        return hostServers[0];
      },
    });
    const list = requests["providers.list"];
    if (!list) throw new Error("missing list");
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...requests,
      "providers.list": (request) => {
        if (request.native) reads.push(request.native.kind);
        return list(request);
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => expect(reads).toHaveLength(3));
    await settled(harness);
    reads.length = 0;
    current =
      change === "command"
        ? { ...command, command: "docs-replacement" }
        : { ...command, args: ["--new"] };
    hostServers[0] = {
      ...cold,
      transport: { type: "stdio", command: current.command ?? "", env: null },
    };
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
      }),
    );
    await waitFor(() => expect(reads).toContain("mcpDiscover"));
    await settled(harness);
    // Host discovery checks the last listed definition, including arguments
    // that are absent from the reported transport.
    expect(reads).toEqual(["mcp", "mcpDiscover", "mcp"]);
    await press("docs", "Tools");
    expect(await screen.findByText("Fetch")).toBeTruthy();
  },
);

async function watchTimedOutCommand(start: "running" | "cold") {
  const ticks = capturePolls();
  const rig = await openColdCommand(start);
  const { cold, hostServers, harness, pending } = rig;
  const arrival = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(arrival + 30_000);
  hostServers[0] = { ...cold, discoveryPending: true };
  act(() => pending.reject(new Error(remoteTimeout)));
  await settled(harness);
  await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
  async function pollAt(seconds: number) {
    clock.mockReturnValue(arrival + seconds * 1000);
    await pollTools(ticks, harness);
  }
  return { ...rig, ticks, pollAt, clock, arrival };
}

it("observes a queued 35 s discovery after the older command takes 40 s", async () => {
  const { hostServers, cold, ready, pollAt, ticks, discoverServer } =
    await watchTimedOutCommand("running");
  // The older attempt has failed and the host is running the queued force.
  hostServers[0] = {
    ...cold,
    status: "error",
    statusDetail: "Timed out",
    discoveryPending: true,
  };
  await pollAt(40);
  await pollAt(61);
  expect(screen.getByText("Connecting…")).toBeTruthy();
  hostServers[0] = ready;
  await pollAt(75);
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(discoverServer).toHaveBeenCalledOnce();
  expect(ticks.size).toBe(0);
});

it.each(["third tick", "Try again", "provider event", "show"])(
  "resumes the same pending listing after two failed reads and %s",
  async (via) => {
    const {
      hostServers,
      ready,
      recovery,
      harness,
      ticks,
      pollAt,
      clock,
      arrival,
      discoverServer,
    } = await watchTimedOutCommand("cold");
    recovery.failures = 2;
    await pollAt(31);
    await screen.findByRole("button", { name: "Try again" });
    await pollAt(32);
    expect(recovery.reads).toBe(2);
    if (via === "third tick") {
      hostServers[0] = ready;
      await pollAt(33);
      expect(recovery.reads).toBe(3);
      expect(await screen.findByText("Fetch")).toBeTruthy();
      expect(discoverServer).toHaveBeenCalledOnce();
      expect(ticks.size).toBe(0);
      return;
    }
    clock.mockReturnValue(arrival + 35_000);
    if (via === "show") {
      setDesktopWindowOnScreen(false);
      setDesktopWindowOnScreen(true);
    } else if (via === "Try again")
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Try again" }),
      );
    else
      await act(() => rereadMountedQueries(harness.queryClient, codexSnapshot));
    await settled(harness);
    expect(await screen.findByText("Connecting…")).toBeTruthy();
    await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
    hostServers[0] = ready;
    await pollAt(45);
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledOnce();
    expect(ticks.size).toBe(0);
  },
);

it("stops and enables Retry when the host finishes with a failure", async () => {
  const { hostServers, cold, ticks, pollAt } =
    await watchTimedOutCommand("cold");
  await pollAt(31);
  hostServers[0] = { ...cold, status: "error", statusDetail: "Timed out" };
  await pollAt(60);
  await waitFor(() => expect(ticks.size).toBe(0));
  expect(
    (await screen.findByRole("button", { name: "Retry" })).hasAttribute(
      "disabled",
    ),
  ).toBe(false);
});

const codexSnapshot = providersNativeQueryKeys.mcpList(WINDOW_HOST_ID, {
  providerId: "codex",
  scope: "global",
  workspaceRoot: null,
  account: "environment",
});

it("keeps the failed list warning and invalidation when discovery times out", async () => {
  const ticks = capturePolls();
  const { harness, recovery, pending, ready, hostServers } =
    await openColdCommand("cold");
  const { queryClient } = harness;
  recovery.failures = 1;
  await act(() => rereadMountedQueries(queryClient, codexSnapshot));
  const warning = "Couldn't read the tools";
  expect(await screen.findByText(warning)).toBeTruthy();
  const error = queryClient.getQueryState(codexSnapshot)?.error;
  expect(error).toBeInstanceOf(Error);

  act(() => pending.reject(new Error(remoteTimeout)));
  await settled(harness);
  await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
  expect.soft(screen.queryByText(warning)).toBeTruthy();
  expect.soft(queryClient.getQueryState(codexSnapshot)).toMatchObject({
    isInvalidated: true,
    data: { refreshError: error },
  });
  expect(recovery.reads).toBe(1);

  hostServers[0] = ready;
  await pollTools(ticks, harness);
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(screen.queryByText(warning)).toBeNull();
});

it.each(["arguments", "command"])(
  "forces each applied listing once when %s change",
  async (change) => {
    for (const hostFirst of [false, true]) {
      negotiateMethods(methods);
      const { command, cold, ready } = coldCommand();
      let current = command;
      const replacement =
        change === "command"
          ? { ...command, command: "another" }
          : { ...command, args: ["--new"] };
      const hostServers = [{ ...cold, discoveryId: "old" }];
      const calls: string[] = [];
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => [current],
          providers: ["codex"],
          hostServers,
          discoverServer: () => {
            const row = hostServers[0];
            calls.push(row.discoveryId);
            hostServers[0] = {
              ...ready,
              transport: row.transport,
              discoveryId: row.discoveryId,
            };
            return hostServers[0];
          },
        }),
      );
      const page = render(<EnvironmentMcpServersPage />, {
        wrapper: withRouter(harness),
      });
      await waitFor(() => expect(calls).toEqual(["old"]));
      await settled(harness);
      const apply = async () => {
        hostServers[0] = {
          ...cold,
          transport: {
            type: "stdio",
            command: replacement.command ?? "",
            env: null,
          },
          discoveryId: "new",
        };
        await act(() =>
          rereadMountedQueries(harness.queryClient, codexSnapshot),
        );
      };
      const edit = async () => {
        current = replacement;
        const snapshots = () =>
          harness.queryClient.getQueryState(codexSnapshot)?.dataUpdateCount ??
          0;
        const previous = snapshots();
        await act(() =>
          harness.queryClient.invalidateQueries({
            queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
          }),
        );
        if (!hostFirst)
          await waitFor(() => expect(snapshots()).toBeGreaterThan(previous));
        await settled(harness);
      };
      if (hostFirst) {
        await apply();
        await edit();
      } else {
        await edit();
        await apply();
      }
      await waitFor(() => expect(calls).toEqual(["old", "new"]));
      await settled(harness);
      await press("docs", "Tools");
      expect(await screen.findByText("Fetch")).toBeTruthy();
      expect(calls).toEqual(["old", "new"]);
      page.unmount();
    }
  },
);

it("discovers on credential readiness even before a background slot opens", async () => {
  negotiateMethods(methods);
  const waiting = {
    ...hostMcpServer("docs", []),
    status: "config_only" as const,
    configOnly: true,
  };
  const hostServers: ProviderMcpServer[] = [{ ...waiting, discoveryId: null }];
  let available = false;
  const started = vi.fn(() => ({
    ...hostMcpServer("docs", ["fetch"]),
    discoveryId: "ready",
  }));
  const requests = handlers({
    servers,
    providers: ["codex"],
    hostServers,
    discoverServer: () => {
      if (available) hostServers[0] = started();
      return hostServers[0];
    },
  });
  const harness = mountSignedInTeamPage(poolSource("editor"), requests);
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await press("docs", "Tools");
  await screen.findByText("Not checked yet");
  await settled(harness);
  available = true;
  hostServers[0] = { ...waiting, discoveryId: "ready" };
  await act(() => rereadMountedQueries(harness.queryClient, codexSnapshot));
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(started).toHaveBeenCalledOnce();
});

it("pauses late discovery while hidden and reads its result on show", async () => {
  const { hostServers, ready, pending, harness, recovery } =
    await openColdCommand("cold");
  setDesktopWindowOnScreen(false);
  try {
    act(() => pending.reject(new Error(remoteTimeout)));
    await settled(harness);
    hostServers[0] = ready;
    expect(recovery.reads).toBe(0);
  } finally {
    setDesktopWindowOnScreen(true);
  }
  expect(await screen.findByText("Fetch")).toBeTruthy();
  await settled(harness);
  expect(recovery.reads).toBe(1);
});

it("stops pending recovery when the page closes", async () => {
  const { rendered, ticks } = await watchTimedOutCommand("cold");
  rendered.unmount();
  expect(ticks.size).toBe(0);
});

it("continues watching when the first snapshot on show is still pending", async () => {
  const { hostServers, ready, harness, recovery, pollAt } =
    await watchTimedOutCommand("cold");
  await pollAt(31);
  expect(recovery.reads).toBe(1);
  setDesktopWindowOnScreen(false);
  const before = recovery.reads;
  setDesktopWindowOnScreen(true);
  await settled(harness);
  expect(recovery.reads).toBeGreaterThan(before);
  hostServers[0] = ready;
  await pollAt(32);
  expect(await screen.findByText("Fetch")).toBeTruthy();
});

it("uses a new snapshot after a stale-target refusal between list and force", async () => {
  negotiateMethods(methods);
  const { command, cold, ready } = coldCommand();
  const hostServers = [{ ...cold, discoveryId: "first" }];
  const forced: string[] = [];
  const requests = handlers({
    servers: () => [command],
    hostServers,
    providers: ["codex"],
  });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      if (request.native?.kind === "mcpDiscover") {
        forced.push(hostServers[0].discoveryId);
        if (forced.length === 1) {
          hostServers[0] = { ...cold, discoveryId: "new" };
          return {
            providers: [],
            native: {
              ok: false as const,
              code: "unsupported_action" as const,
              detail: "This changed. Open the list again.",
            },
          };
        }
        hostServers[0] = { ...ready, discoveryId: "new" };
      }
      return list(request);
    },
  });
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await press("docs", "Tools");
  expect(await screen.findByText("Fetch")).toBeTruthy();
  await settled(harness);
  expect(forced).toEqual(["first", "new"]);
});
