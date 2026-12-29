import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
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
    const queryKey = providersNativeQueryKeys.mcpList(WINDOW_HOST_ID, {
      providerId: "codex",
      scope: "global",
      workspaceRoot: null,
      account: "environment",
    });
    const pending = Promise.withResolvers<void>();
    const queryFn = () =>
      pending.promise.then(() => ({
        servers: [],
        notices: [],
        coverage: null,
        refreshError: null,
      }));
    const earlier = harness.queryClient
      .fetchQuery({ queryKey, queryFn, retry: false })
      .catch(() => undefined);
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() =>
      expect(
        harness.queryClient
          .getQueryCache()
          .find({ queryKey, exact: true })
          ?.getObserversCount(),
      ).toBeGreaterThan(0),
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
