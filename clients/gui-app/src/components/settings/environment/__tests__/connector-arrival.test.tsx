import { responseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { configurationMcpServersKey } from "@/hooks/environment/team/use-mcp-servers";
import { withRouter } from "@/__tests__/connector-router";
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
  const old = hostMcpServer("docs", ["search"]);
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
        hostServers[0] = hostMcpServer("docs", ["fetch"]);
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
  const hostServers = [hostMcpServer("docs", ["search"])];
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
        hostServers[0] = hostMcpServer("docs", ["fetch"]);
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

it("only looks up the environment and targets the connected OAuth relay on a cold page", async () => {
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
  expect(reads).toEqual([
    { ...target, kind: "mcp" },
    { ...target, kind: "mcpDiscover", serverName: "docs", forceRefresh: true },
    { ...target, kind: "mcp" },
  ]);
});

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

async function openColdCommand(failFirst: boolean) {
  negotiateMethods(methods);
  const { command, cold, ready } = coldCommand();
  const pending = Promise.withResolvers<ProviderMcpServer>();
  const discoverServer = vi.fn(() => pending.promise);
  const hostServers = [cold];
  if (failFirst) {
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
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({
      servers: () => [command],
      providers: ["codex"],
      hostServers,
      discoverServer,
    }),
  );
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
  await press("docs", "Tools");
  return { cold, ready, pending, hostServers, discoverServer, harness };
}

it.each(["arrival", "Retry"])(
  "observes a cold command completing after the %s timeout without another force",
  async (step) => {
    const { cold, ready, pending, hostServers, discoverServer, harness } =
      await openColdCommand(step === "Retry");
    if (step === "Retry") {
      await settled(harness);
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() => expect(discoverServer).toHaveBeenCalledTimes(2));
    }
    hostServers[0] = { ...cold, discoveryPending: true };
    act(() => pending.reject(new Error(responseTimeoutMessage(30_000))));
    await settled(harness);
    hostServers[0] = ready;
    expect(
      await screen.findByText("Fetch", {}, { timeout: 3500 }),
    ).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledTimes(step === "Retry" ? 2 : 1);
  },
);

it("discovers the same command again after turning it off and back on", async () => {
  negotiateMethods(methods);
  const { command, cold, ready } = coldCommand();
  let enabled = true;
  const hostServers = [cold];
  const discoverServer = vi.fn(() => {
    hostServers[0] = ready;
    return ready;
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
    hostServers.push(cold);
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
});

it("shows Connecting and disables Retry until a cold command settles", async () => {
  const { pending, ready, hostServers, discoverServer } =
    await openColdCommand(false);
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
