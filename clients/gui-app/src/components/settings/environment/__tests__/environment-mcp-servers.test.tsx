import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  CAPABLE,
  ALL_METHODS,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
  handlers,
  authnWritesSince,
  offFor,
} from "./environment-mcp-servers-test-support";
import { Profiler } from "react";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { hostMcpServer, reachableHost } from "./mcp-skills-test-support";
import {
  configurationItem,
  personalPoolSource,
  windowHostBoundary,
} from "./team-configuration-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";

class EnvironmentUsageClient implements BotConnectorSettingsClient {
  readonly requests: string[] = [];
  readonly gate = Promise.withResolvers<void>();
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(_listener: () => void): () => void {
    return () => undefined;
  }

  async send(
    request: BotConnectorSettingsRequest,
    _origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list") return { kind: "not_found" };
    this.requests.push(request.environmentId);
    await this.gate.promise;
    return { kind: "ok", answer: { op: "usage.list", usage: LINEAR_USAGE } };
  }
}

const LINEAR_INSTALL = "963a86c6-6a78-47a2-aa2f-4a724769301a";
const LINEAR_GENERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINEAR_USAGE: ConnectorUsageResponse = {
  environmentId: "env-a",
  installs: [
    {
      provider: "linear",
      installKey: LINEAR_INSTALL,
      ownershipGeneration: LINEAR_GENERATION,
      complete: true,
      total: 1,
      bots: [
        {
          taskId: "linear-task",
          botOwnerKey: "linear-owner",
          botChatId: "linear-chat",
          title: "Linear bot",
        },
      ],
    },
  ],
};

function isForcedDocsDiscovery(params: unknown): boolean {
  if (typeof params !== "object" || params === null || !("native" in params))
    return false;
  const native = params.native;
  return (
    typeof native === "object" &&
    native !== null &&
    "kind" in native &&
    "serverName" in native &&
    "forceRefresh" in native &&
    native.kind === "mcpDiscover" &&
    native.serverName === "docs" &&
    native.forceRefresh === true
  );
}

const LINEAR_SERVICE = {
  catalogueId: "linear",
  tools: null,
  events: {
    status: "connected" as const,
    installs: [
      {
        id: LINEAR_INSTALL,
        environmentId: "env-a",
        provider: "linear",
        vendorAccountId: null,
        vendorAccountLabel: null,
        botAddress: null,
        status: "connected" as const,
        statusReason: null,
      },
    ],
  },
  actionSnapshot: {
    tools: null,
    install: {
      installKey: LINEAR_INSTALL,
      ownershipGeneration: LINEAR_GENERATION,
      credentialRevision: 1,
    },
  },
};

/** Answers each usage read as the test says the bots stand at that moment. */
class ChangingUsageClient extends EnvironmentUsageClient {
  answer: "one bot" | "no bots" | "unreadable" = "one bot";
  /** An environment whose usage read never answers. */
  held: string | null = null;

  override async send(
    request: BotConnectorSettingsRequest,
    _origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list") return { kind: "not_found" };
    this.requests.push(request.environmentId);
    if (request.environmentId === this.held) await this.gate.promise;
    if (this.answer === "unreadable") return { kind: "not_found" };
    const installs = LINEAR_USAGE.installs.map((install) =>
      install.complete && this.answer === "no bots"
        ? { ...install, total: 0, bots: [] }
        : install,
    );
    return {
      kind: "ok",
      answer: {
        op: "usage.list",
        usage: { environmentId: request.environmentId, installs },
      },
    };
  }
}

/** The page over Linear's connected bots, as `client` reports them. */
function mountLinearBots(client: ChangingUsageClient) {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({ servers: () => [], hostServers: [] }),
  );
  for (const environmentId of ["env-a", "env-personal"])
    harness.cloudResponses.set(
      `GET /api/v3/environments/${environmentId}/connector-services`,
      () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              ...LINEAR_SERVICE,
              events: {
                ...LINEAR_SERVICE.events,
                installs: LINEAR_SERVICE.events.installs.map((install) => ({
                  ...install,
                  environmentId,
                })),
              },
            },
          ],
        }),
      }),
    );
  const page = (source: ConfigurationSource) => (
    <BotConnectorSettingsClientContext value={client}>
      <ConfigurationSourceContext.Provider value={source}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    </BotConnectorSettingsClientContext>
  );
  const view = render(page(poolSource("editor")), {
    wrapper: withRouter(harness),
  });
  return {
    harness,
    show: (source: ConfigurationSource) => view.rerender(page(source)),
  };
}

describe("The MCP servers page", () => {
  it("shows no bot count before the first read, keeps it while read again, and never says Unknown", async () => {
    negotiateMethods(ALL_METHODS);
    const usageClient = new EnvironmentUsageClient();
    const servicesGate = Promise.withResolvers<void>();
    let serviceReads = 0;
    const linearService = {
      catalogueId: "linear",
      tools: null,
      events: {
        status: "connected" as const,
        installs: [
          {
            id: LINEAR_INSTALL,
            environmentId: "env-a",
            provider: "linear",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "connected" as const,
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: null,
        install: {
          installKey: LINEAR_INSTALL,
          ownershipGeneration: LINEAR_GENERATION,
          credentialRevision: 1,
        },
      },
    };
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/connector-services",
      async () => {
        serviceReads += 1;
        if (serviceReads > 1) await servicesGate.promise;
        return {
          status: 200,
          text: JSON.stringify({ connectors: [linearService] }),
        };
      },
    );
    const committedRows: string[] = [];
    const recordCommit = (): void => {
      const row = screen.queryByText("Linear", { exact: true })?.closest("li");
      if (row !== null && row !== undefined)
        committedRows.push(row.textContent);
    };
    render(
      <BotConnectorSettingsClientContext value={usageClient}>
        <Profiler id="environment-mcp-servers" onRender={recordCommit}>
          <EnvironmentMcpServersPage />
        </Profiler>
      </BotConnectorSettingsClientContext>,
      { wrapper: withRouter(harness) },
    );

    try {
      await screen.findByText("Linear", { exact: true });
      await waitFor(() => expect(usageClient.requests).toEqual(["env-a"]));
      expect(screen.queryByRole("button", { name: /bots?$/u })).toBeNull();
      usageClient.gate.resolve();
      expect(await screen.findByRole("button", { name: "1 bot" })).toBeTruthy();
      expect(committedRows.some((text) => text.includes("1 bot"))).toBe(true);
      expect(committedRows.every((text) => !text.includes("Unknown"))).toBe(
        true,
      );

      const servicesRefetch = harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
      await waitFor(() => expect(serviceReads).toBe(2));
      expect(screen.getByRole("button", { name: "1 bot" })).toBeTruthy();
      expect(screen.queryByText("Unknown")).toBeNull();
      expect(usageClient.requests).toEqual(["env-a"]);

      servicesGate.resolve();
      await act(async () => servicesRefetch);
      expect(await screen.findByRole("button", { name: "1 bot" })).toBeTruthy();
      expect(usageClient.requests).toEqual(["env-a"]);
    } finally {
      usageClient.gate.resolve();
      servicesGate.resolve();
    }
  });

  it("says Unknown for bots that can't be read", async () => {
    const client = new ChangingUsageClient();
    client.answer = "unreadable";
    mountLinearBots(client);

    expect(await screen.findByText("Unknown")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /bots?$/u })).toBeNull();
  });

  it("closes the open bots list when a read finds none, and leaves it closed when they return", async () => {
    const client = new ChangingUsageClient();
    const { harness } = mountLinearBots(client);
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );
    expect(
      screen.getByRole("button", { name: "Edit Linear bot" }),
    ).toBeTruthy();

    client.answer = "no bots";
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Edit Linear bot" }),
      ).toBeNull(),
    );
    client.answer = "one bot";
    await act(() => harness.queryClient.invalidateQueries());

    const count = await screen.findByRole("button", { name: "1 bot" });
    expect(count.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.queryByRole("button", { name: "Edit Linear bot" }),
    ).toBeNull();
  });

  it("keeps bots, open list and focus through a held re-read, then says a failure", async () => {
    const client = new ChangingUsageClient();
    const { harness } = mountLinearBots(client);
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );
    const edit = screen.getByRole("button", { name: "Edit Linear bot" });
    const list = edit.closest("section");
    if (list === null) throw new Error("the connector list is not drawn");
    await waitFor(() => expect(list.hasAttribute("data-settled")).toBe(true));
    edit.focus();
    const before = client.requests.length;
    client.held = "env-a";
    client.answer = "unreadable";
    const seen: boolean[] = [];
    const watch = new MutationObserver(() =>
      seen.push(list.hasAttribute("data-settled")),
    );
    watch.observe(list, { attributes: true });
    let done: Promise<void> = Promise.resolve();
    try {
      act(() => {
        done = harness.queryClient.invalidateQueries();
      });
      await waitFor(() => expect(client.requests.length).toBe(before + 1));
      await act(() => Promise.resolve());
      expect(
        screen
          .getByRole("button", { name: "1 bot" })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      expect(screen.getByRole("button", { name: "Edit Linear bot" })).toBe(
        edit,
      );
      expect(document.activeElement).toBe(edit);
      expect(screen.queryByText("Unknown")).toBeNull();
      client.gate.resolve();
      await act(() => done);
      expect(await screen.findByText("Unknown")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "1 bot" })).toBeNull();
      await waitFor(() =>
        expect(list.contains(document.activeElement)).toBe(true),
      );
      expect(seen).toContain(false);
      expect(list.hasAttribute("data-settled")).toBe(true);
    } finally {
      client.gate.resolve();
      watch.disconnect();
    }
  });

  it("shows none of one environment's bots after switching to another", async () => {
    const client = new ChangingUsageClient();
    client.held = "env-personal";
    const { show } = mountLinearBots(client);
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );

    show(personalPoolSource());

    try {
      await waitFor(() => expect(client.requests).toContain("env-personal"));
      expect(screen.getByText("Linear", { exact: true })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "1 bot" })).toBeNull();
      expect(screen.queryByText("Linear bot")).toBeNull();
    } finally {
      client.gate.resolve();
    }
  });

  it("shows a newer edit returned by the reread after a tool save", async () => {
    negotiateMethods(ALL_METHODS);
    const response = Promise.withResolvers<{
      outcome: "saved";
      revision: number;
    }>();
    const server = declaredServer({ serverId: "srv-1", name: "github" });
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [server],
        hostServers: [hostMcpServer("github", ["search", "open"])],
      }),
      "environment.configuration.items.put": () => response.promise,
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    const open = screen.getByRole("switch", { name: "github Open" });
    await setupConnectorUser().click(search);
    expect(search.getAttribute("aria-checked")).toBe("false");
    expect(open.getAttribute("aria-checked")).toBe("true");

    server.item = {
      key: "github",
      revision: 6,
      toolToggles: { codex: { open: false } },
      offFor: [],
    };
    response.resolve({ outcome: "saved", revision: 5 });
    await waitFor(() =>
      expect(open.getAttribute("aria-checked")).toBe("false"),
    );
    expect(search.getAttribute("aria-checked")).toBe("true");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("does not write when a provider tool leaves its list and returns", async () => {
    negotiateMethods(ALL_METHODS);
    const hostServers = [hostMcpServer("github", ["search", "fetch"])];
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await press("github", "Tools");
    await screen.findByRole("switch", { name: "github Search" });

    hostServers[0] = hostMcpServer("github", ["fetch"]);
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(
        screen.queryByRole("switch", { name: "github Search" }),
      ).toBeNull(),
    );
    hostServers[0] = hostMcpServer("github", ["search", "fetch"]);
    await act(() => harness.queryClient.invalidateQueries());

    const returned = await screen.findByRole("switch", {
      name: "github Search",
    });
    expect(returned.getAttribute("aria-checked")).toBe("true");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("waits for the services read before showing an empty search result", async () => {
    negotiateMethods(ALL_METHODS);
    let releaseServices = (): void => undefined;
    const servicesGate = new Promise<void>((resolve) => {
      releaseServices = resolve;
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/connector-services",
      async () => {
        await servicesGate;
        return { status: 200, text: JSON.stringify({ connectors: [] }) };
      },
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    try {
      await waitFor(() => {
        expect(
          harness.cloudRequests.some(
            (request) =>
              request.method === "GET" &&
              new URL(request.url).pathname ===
                "/api/v3/environments/env-a/connector-services",
          ),
        ).toBe(true);
      });
      expect(screen.queryByText("No matches", { exact: true })).toBeNull();

      expect(
        screen.queryByRole("searchbox", { name: "Search connectors" }),
      ).toBeNull();
      releaseServices();
      const search = await screen.findByRole("searchbox", {
        name: "Search connectors",
      });
      await userEvent.type(search, "no-such-connector");
      expect(
        await screen.findByText("No matches", { exact: true }),
      ).toBeTruthy();
    } finally {
      releaseServices();
    }
  });

  it("keeps Add custom in the page header, and Remove in each row's menu", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({ serverId: "srv-1", name: "github" }),
          declaredServer({ serverId: "srv-2", name: "docs", item: null }),
        ],
        hostServers: [],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    const add = await screen.findByRole("button", { name: "Add custom" });
    expect(
      screen
        .getByRole("heading", { level: 1 })
        .closest("header")
        ?.contains(add),
    ).toBe(true);
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("github"))).toEqual([
        "Edit",
        "Tools",
        "Turn off",
        "Remove",
      ]),
    );
    expect(offeredBy(connectorNamed("docs"))).toEqual([
      "Turn on docs",
      "Edit",
      "Tools",
      "Turn on",
      "Remove",
    ]);
  });

  it("asks to enable a server every provider is off for", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {},
              offFor: offFor(CAPABLE),
            },
          }),
        ],
        hostServers: [hostMcpServer("github", ["search"])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");

    expect(
      await screen.findByText("Enable this server to discover tools."),
    ).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("does not assume a connection when an older host omits the native MCP response", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [],
        legacyNoNativeMcp: true,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(await screen.findByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
  });

  it.each([
    {
      state: "stopped",
      status: "disconnected" as const,
      statusDetail: "The server is not running.",
      reason: "Stopped",
    },
    {
      state: "404",
      status: "error" as const,
      statusDetail: "The server returned 404.",
      reason: "HTTP 404",
    },
    {
      state: "timeout",
      status: "error" as const,
      statusDetail: "Connection timed out.",
      reason: "Timed out",
    },
    {
      state: "unreachable",
      status: "error" as const,
      statusDetail: "Host is unreachable.",
      reason: "Couldn’t reach this address",
    },
  ])(
    "shows a $state reason and retries tools with a forced discovery",
    async ({ status, statusDetail, reason }) => {
      negotiateMethods(ALL_METHODS);
      const stopped = {
        ...hostMcpServer("docs", []),
        status,
        statusDetail,
      };
      const discovered = hostMcpServer("docs", ["search"]);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
          hostServers: [stopped],
          discoverServer: () => discovered,
        }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      await press("docs", "Tools");
      expect(await screen.findByText(reason)).toBeTruthy();
      const retry = screen.getByRole("button", { name: "Retry" });
      await setupConnectorUser().click(retry);

      await waitFor(() =>
        expect(
          harness.paramsOf("providers.list").some(isForcedDocsDiscovery),
        ).toBe(true),
      );
      expect(await screen.findByText("Search")).toBeTruthy();
      expect(screen.queryByText(reason)).toBeNull();
    },
  );

  it("does not display an error's server-supplied detail", async () => {
    negotiateMethods(ALL_METHODS);
    const secretDetail = "Invalid X-Workspace: demo-value-for-review";
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [
          {
            ...hostMcpServer("docs", []),
            status: "error",
            statusDetail: secretDetail,
          },
        ],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(await screen.findByText("Not connected")).toBeTruthy();
    expect(screen.queryByText(secretDetail)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("uses the connection fallback for a server missing from the current host list", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(await screen.findByText("Not connected")).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
  });

  it("uses approval wording for an unloaded Cursor server", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [
          {
            ...hostMcpServer("docs", []),
            status: "unknown",
            statusDetail: "not loaded (needs approval)",
          },
        ],
        providers: ["cursor"],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(await screen.findByText("Needs approval")).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
  });

  it("asks to enable a disabled server instead of listing no tools", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [{ ...hostMcpServer("docs", []), enabled: false }],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(
      await screen.findByText("Enable this server to discover tools."),
    ).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
  });

  it("keeps the no-tools line for a connected server with an empty current list", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [hostMcpServer("docs", [])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(await screen.findByText("No tools listed yet")).toBeTruthy();
  });

  it("shows discovery checking instead of an earlier failure while Retry's discovery is pending", async () => {
    negotiateMethods(ALL_METHODS);
    const discovery = Promise.withResolvers<ProviderMcpServer>();
    const staleFailure = {
      ...hostMcpServer("docs", []),
      status: "error" as const,
      statusDetail: "HTTP 404",
    };
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [staleFailure],
        discoverServer: () => discovery.promise,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");
    expect(await screen.findByText("HTTP 404")).toBeTruthy();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Retry" }),
    );

    expect(await screen.findByText("Connecting…")).toBeTruthy();
    expect(screen.queryByText("HTTP 404")).toBeNull();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      true,
    );

    await act(async () => {
      discovery.resolve(hostMcpServer("docs", ["search"]));
      await discovery.promise;
    });
    expect(await screen.findByText("Search")).toBeTruthy();
  });

  it("shows that a connected tool read is still checking instead of saying no tools exist", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "docs" })],
        hostServers: [
          {
            ...hostMcpServer("docs", []),
            status: "connecting",
            discoveryPending: true,
          },
        ],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("docs", "Tools");

    expect(await screen.findByText("Connecting…")).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
  });

  it("offers Tools on a custom connector that is switched off, and its panel lists none and writes nothing", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({ serverId: "srv-1", name: "docs", item: null }),
        ],
        hostServers: [],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() =>
      expect(menuOf(connectorNamed("docs"))).toEqual([
        "Edit",
        "Tools",
        "Turn on",
        "Remove",
      ]),
    );
    const fetchStart = harness.cloudRequests.length;

    await press("docs", "Tools");

    expect(
      await screen.findByText("Enable this server to discover tools."),
    ).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(authnWritesSince(harness, fetchStart)).toEqual([]);
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("counts the tools a server lists, and drops the count when the host does not list the server", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({ serverId: "srv-1", name: "github" }),
          declaredServer({ serverId: "srv-2", name: "docs" }),
        ],
        hostServers: [hostMcpServer("github", ["search"])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    expect(await screen.findByText("1 of 1")).toBeTruthy();
    await press("docs", "Tools");
    expect(await screen.findByText("Not connected")).toBeTruthy();
    expect(screen.queryByText("No tools listed yet")).toBeNull();
  });

  it.each([
    { support: "lists tools", expected: "Search" },
    { support: "lists none", expected: "No tools listed yet" },
    { support: "reports an error", expected: "HTTP 503" },
    { support: "requires an account", expected: "Not connected" },
    { support: "predates accounts", expected: "Not connected" },
  ])(
    "reads Antigravity-only tools without offering edits on a host that $support",
    async ({ support, expected }) => {
      negotiateMethods({
        ...ALL_METHODS,
        "providers.list": {
          major: 10,
          minor: support === "predates accounts" ? 7 : 16,
        },
      });
      const hostServers: ProviderMcpServer[] = [
        support === "reports an error"
          ? {
              ...hostMcpServer("github", []),
              status: "error",
              statusDetail: "HTTP 503: private diagnostic",
            }
          : hostMcpServer("github", support === "lists none" ? [] : ["search"]),
      ];
      const responses = handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {},
              offFor: offFor(["codex"]),
            },
          }),
        ],
        providers: ["codex", "antigravity"],
        hostServers,
      });
      const list = responses["providers.list"];
      if (!list) throw new Error("Missing provider listing fixture");
      const requests: unknown[] = [];
      const retry = Promise.withResolvers<void>();
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...responses,
        "providers.list": (request) => {
          if (request.native) requests.push(request.native);
          if (request.native && support === "requires an account")
            return {
              providers: [],
              native: {
                ok: false,
                code: "unsupported_action",
                detail:
                  "Select an Antigravity account to view or edit its settings.",
              },
            };
          if (
            request.native &&
            support === "reports an error" &&
            requests.length > 1
          )
            return retry.promise.then(() => list(request));
          return list(request);
        },
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      if (support === "lists tools")
        await waitFor(() =>
          expect(standingOf(connectorNamed("github"))).toMatch(/^Connected · /),
        );
      await press("github", "Tools");
      const panel = within(screen.getByRole("group", { name: "Tools" }));
      expect(await panel.findByText(expected)).toBeTruthy();
      expect(panel.queryByText(/private diagnostic/)).toBeNull();
      if (support !== "lists none")
        expect(panel.queryByText("No tools listed yet")).toBeNull();
      expect(requests).toEqual(
        support === "predates accounts"
          ? []
          : [
              {
                kind: "mcp",
                providerId: "antigravity",
                scope: "global",
                workspaceRoot: null,
                account: null,
              },
            ],
      );
      expect(screen.queryByText("Couldn't read the tools")).toBeNull();
      expect(panel.queryByRole("switch")).toBeNull();
      expect(panel.queryByRole("button", { name: "Enable all" })).toBeNull();
      expect(panel.queryByRole("button", { name: "Disable all" })).toBeNull();
      if (support === "reports an error") {
        hostServers[0] = hostMcpServer("github", ["search"]);
        await setupConnectorUser().click(
          panel.getByRole("button", { name: "Retry" }),
        );
        expect(await panel.findByText("Connecting…")).toBeTruthy();
        await waitFor(() =>
          expect(standingOf(connectorNamed("github"))).toBe("github.invalid"),
        );
        retry.resolve();
        expect(await panel.findByText("Search")).toBeTruthy();
        expect(panel.queryByRole("switch")).toBeNull();
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual(requests[0]);
      }
    },
  );

  it("uses the shared listing without an extra Antigravity read and saves a tool under its own provider", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
        // Filtering the read but keeping Antigravity in the provider list
        // would give it OpenCode's tools.
        hostServersByProvider: {
          "claude-code": [hostMcpServer("github", ["search"])],
          opencode: [hostMcpServer("github", ["fetch"])],
        },
        providers: ["claude-code", "antigravity", "opencode"],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    // Claude Code's read has answered: its tool is listed.
    expect(await screen.findByText("Search")).toBeTruthy();
    expect(screen.queryByTestId("muted-agent-spinner")).toBeNull();
    expect(
      harness
        .paramsOf("providers.list")
        .some((params) => JSON.stringify(params).includes("antigravity")),
    ).toBe(false);

    await setupConnectorUser().click(
      await screen.findByRole("switch", { name: "github Fetch" }),
    );

    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("opencode")]: { fetch: false },
      });
    });
  });

  it("shows a stdio server's command as its row's line", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "local",
            transport: "stdio",
            command: "npx serve",
            url: null,
          }),
        ],
        hostServers: [],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await waitFor(() =>
      expect(standingOf(connectorNamed("local"))).toBe('"npx serve"'),
    );
  });

  interface OwnServer {
    readonly state: string;
    readonly command: string | null;
    readonly enabled: boolean;
    readonly byAgent: Partial<Record<ProviderId, readonly ProviderMcpServer[]>>;
    readonly line: string;
  }
  const mountOwnServer = (input: OwnServer) => {
    negotiateMethods(ALL_METHODS);
    const { command, byAgent } = input;
    const declared = declaredServer({
      serverId: "srv-1",
      name: "docs",
      ...(command === null
        ? { url: "http://localhost:4321/mcp" }
        : { transport: "stdio" as const, command, url: null }),
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [input.enabled ? declared : { ...declared, item: null }],
        hostServers: [],
        hostServersByProvider: byAgent,
        providers: ["codex", "opencode"],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    return harness;
  };
  const LOCAL = "localhost:4321";
  const answering: ProviderMcpServer = {
    ...hostMcpServer("docs", ["search"]),
    transport: { type: "http", url: "http://localhost:4321/mcp", auth: null },
  };
  const refused: ProviderMcpServer = {
    ...answering,
    tools: [],
    status: "error",
    statusDetail: "connect ECONNREFUSED 127.0.0.1:4321",
  };
  const missing: ProviderMcpServer = {
    ...hostMcpServer("docs", []),
    transport: { type: "stdio", command: "npx-qa-missing", env: null },
    status: "disconnected",
    statusDetail: "spawn npx-qa-missing ENOENT",
  };

  it.each<OwnServer>([
    {
      state: "a server no agent reaches",
      command: null,
      enabled: true,
      byAgent: { codex: [refused], opencode: [refused] },
      line: `Couldn’t reach this address · ${LOCAL}`,
    },
    {
      state: "a command that can't start",
      command: "npx-qa-missing",
      enabled: true,
      byAgent: { codex: [missing], opencode: [] },
      line: "Not connected · npx-qa-missing",
    },
    {
      state: "a login one agent asks for",
      command: null,
      enabled: true,
      byAgent: { codex: [{ ...refused, status: "needs_auth" }] },
      line: `Not connected · ${LOCAL}`,
    },
    {
      state: "a server one agent of two reaches",
      command: null,
      enabled: true,
      byAgent: { codex: [refused], opencode: [answering] },
      line: `Connected · ${LOCAL}`,
    },
    {
      state: "a server one agent still checks",
      command: null,
      enabled: true,
      byAgent: {
        codex: [refused],
        opencode: [{ ...refused, discoveryPending: true }],
      },
      line: LOCAL,
    },
    {
      state: "a server one agent reached and checks again",
      command: null,
      enabled: true,
      byAgent: {
        codex: [refused],
        opencode: [{ ...answering, discoveryPending: true }],
      },
      line: LOCAL,
    },
    {
      state: "a server the agents still hold at its earlier address",
      command: null,
      enabled: true,
      byAgent: {
        codex: [hostMcpServer("docs", ["search"])],
        opencode: [missing],
      },
      line: LOCAL,
    },
    {
      state: "a server the agents can't tell about",
      command: null,
      enabled: true,
      byAgent: { codex: [{ ...answering, configOnly: true }], opencode: [] },
      line: LOCAL,
    },
    {
      state: "a server that is switched off",
      command: null,
      enabled: false,
      byAgent: { codex: [refused], opencode: [refused] },
      line: `Off · ${LOCAL}`,
    },
  ])("says how $state stands in its row", async (input) => {
    const harness = mountOwnServer(input);
    await waitFor(() =>
      expect(standingOf(connectorNamed("docs"))).toBe(input.line),
    );
    await settled(harness);
    expect(standingOf(connectorNamed("docs"))).toBe(input.line);
  });

  it("forgets what an agent said once its list can't be read", async () => {
    negotiateMethods(ALL_METHODS);
    let later = false;
    const base = handlers({
      servers: () => [
        declaredServer({
          serverId: "srv-1",
          name: "docs",
          url: "http://localhost:4321/mcp",
        }),
      ],
      hostServers: [answering],
      providers: ["codex", "opencode"],
    });
    const providersList = base["providers.list"];
    if (providersList === undefined)
      throw new Error("The harness serves providers.list.");
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...base,
      "providers.list": (request) => {
        const { native } = request;
        if (!later || native?.kind !== "mcp") return providersList(request);
        if (native.providerId === "codex") throw new Error("host unavailable");
        return {
          providers: [],
          native: {
            ok: true as const,
            kind: "mcp" as const,
            servers: [refused],
          },
        };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() =>
      expect(standingOf(connectorNamed("docs"))).toBe(`Connected · ${LOCAL}`),
    );

    later = true;
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(standingOf(connectorNamed("docs"))).toBe(
        `Couldn’t reach this address · ${LOCAL}`,
      ),
    );
  });

  it("shows no failure while Retry asks the agent again", async () => {
    negotiateMethods(ALL_METHODS);
    const answer = Promise.withResolvers<ProviderMcpServer>();
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "docs",
            url: "http://localhost:4321/mcp",
          }),
        ],
        hostServers: [refused],
        discoverServer: () => answer.promise,
        providers: ["codex"],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const failed = `Couldn’t reach this address · ${LOCAL}`;
    await waitFor(() =>
      expect(standingOf(connectorNamed("docs"))).toBe(failed),
    );
    await press("docs", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Retry" }),
    );
    await waitFor(() => expect(standingOf(connectorNamed("docs"))).toBe(LOCAL));

    answer.resolve(answering);
    await waitFor(() =>
      expect(standingOf(connectorNamed("docs"))).toBe(`Connected · ${LOCAL}`),
    );
  });

  it("keeps an unread answer forgotten when Retry reads another server", async () => {
    negotiateMethods(ALL_METHODS);
    const answer = Promise.withResolvers<ProviderMcpServer>();
    let later = false;
    const named = (server: ProviderMcpServer) => [
      { ...server, name: "docs" },
      { ...refused, name: "wiki" },
    ];
    const base = handlers({
      servers: () =>
        ["docs", "wiki"].map((name) =>
          declaredServer({
            serverId: `srv-${name}`,
            name,
            url: "http://localhost:4321/mcp",
          }),
        ),
      hostServers: named(answering),
      discoverServer: () => answer.promise,
      providers: ["codex", "opencode"],
    });
    const providersList = base["providers.list"];
    if (providersList === undefined)
      throw new Error("The harness serves providers.list.");
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...base,
      "providers.list": (request) => {
        const { native } = request;
        if (!later || native?.kind !== "mcp") return providersList(request);
        if (native.providerId === "codex") throw new Error("host unavailable");
        return {
          providers: [],
          native: {
            ok: true as const,
            kind: "mcp" as const,
            servers: named(refused),
          },
        };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const line = (name: string) => standingOf(connectorNamed(name));
    await waitFor(() => expect(line("docs")).toBe(`Connected · ${LOCAL}`));
    await press("wiki", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Retry" }),
    );

    later = true;
    await act(() => harness.queryClient.invalidateQueries());
    const failed = `Couldn’t reach this address · ${LOCAL}`;
    await waitFor(() => expect(line("docs")).toBe(failed));

    answer.resolve({ ...answering, name: "wiki" });
    await waitFor(() => expect(line("wiki")).toBe(`Connected · ${LOCAL}`));
    expect(line("docs")).toBe(failed);
  });

  it("asks no agent until it is known which take servers", async () => {
    negotiateMethods(ALL_METHODS);
    const catalogue = Promise.withResolvers<void>();
    const base = handlers({
      servers: () => [
        declaredServer({
          serverId: "srv-1",
          name: "docs",
          url: "http://localhost:4321/mcp",
        }),
      ],
      hostServers: [answering],
      providers: ["codex"],
    });
    const providersList = base["providers.list"];
    if (providersList === undefined)
      throw new Error("The harness serves providers.list.");
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...base,
      "providers.list": async (request) => {
        if (request.native === null) await catalogue.promise;
        return providersList(request);
      },
    });
    const asked = () =>
      new Set(
        harness.messenger.calls.flatMap(({ method, params }) => {
          if (method !== "providers.list") return [];
          const { native } = params as {
            native: { providerId: string } | null;
          };
          return native === null ? [] : [native.providerId];
        }),
      );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => expect(standingOf(connectorNamed("docs"))).toBe(LOCAL));
    expect(asked()).toEqual(new Set());

    catalogue.resolve();
    await waitFor(() =>
      expect(standingOf(connectorNamed("docs"))).toBe(`Connected · ${LOCAL}`),
    );
    expect(asked()).toEqual(new Set(["codex"]));
  });

  it("asks an agent again once for all rows while it checks", async () => {
    const started = vi.spyOn(window, "setInterval");
    const stopped = vi.spyOn(window, "clearInterval");
    onTestFinished(() => {
      started.mockRestore();
      stopped.mockRestore();
    });
    const checking: ProviderMcpServer = {
      ...answering,
      discoveryPending: true,
    };
    const names = ["docs", "wiki", "notes"];
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () =>
          names.map((name) =>
            declaredServer({
              serverId: `srv-${name}`,
              name,
              url: "http://localhost:4321/mcp",
            }),
          ),
        hostServers: [],
        hostServersByProvider: {
          codex: names.map((name) => ({ ...checking, name })),
        },
        providers: ["codex"],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => connectorNamed("notes"));
    const running = () => {
      const ended = new Set<unknown>(
        stopped.mock.calls.map(([handle]) => handle),
      );
      return started.mock.results.filter(
        ({ value }, at) =>
          started.mock.calls[at][1] === 800 && !ended.has(value),
      ).length;
    };
    await waitFor(() => expect(running()).toBe(1));
    await settled(harness);
    expect(running()).toBe(1);
  });

  it.each([
    {
      configuration: "Personal",
      source: personalPoolSource(),
      credential: {
        kind: "secret" as const,
        secretId: "sec-1",
        secretName: "GitHub token",
        owned: true,
      },
      secrets: [OWNED_MCP_SECRET],
      lines: [
        "This removes github from every provider on every computer and sandbox running Personal.",
        "Its secret, MCP_SRV1_GitHub token, was added with this server and is deleted with it.",
      ],
    },
    {
      configuration: "Acme",
      source: poolSource("editor"),
      credential: {
        kind: "secret" as const,
        secretId: "sec-1",
        secretName: "GitHub token",
        owned: false,
      },
      secrets: [EXTERNAL_MCP_SECRET],
      lines: [
        "This removes github from every provider on every host running Acme.",
        "Its secret, GitHub token, stays on Secrets.",
      ],
    },
    {
      configuration: "Acme",
      source: poolSource("editor"),
      credential: {
        kind: "none" as const,
        secretId: null,
        secretName: null,
        owned: false,
      },
      secrets: [],
      lines: [
        "This removes github from every provider on every host running Acme.",
      ],
    },
  ])(
    "asks before removing a server from $configuration, naming its secret only when it has one",
    async ({ source, credential, secrets, lines }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(source, {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", credential }),
          ],
          hostServers: [],
        }),
        "environment.secrets.list": () => ({ secrets, removed: [] }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      const previews = () =>
        harness.cloudRequests
          .map((request) => new URL(request.url))
          .filter((url) => url.pathname.endsWith("/secrets"));
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed("github"))).toContain("Remove"),
      );
      expect(previews()).toHaveLength(0);
      await press("github", "Remove");
      const dialog = await screen.findByRole("dialog");

      expect(within(dialog).getByText("Remove github?")).toBeTruthy();
      for (const line of lines) {
        expect(await within(dialog).findByText(line)).toBeTruthy();
      }
      expect(previews().map((url) => url.searchParams.get("secretId"))).toEqual(
        credential.kind === "none" ? [] : ["sec-1"],
      );
      expect(within(dialog).queryByText(/Its secret/) === null).toBe(
        credential.kind === "none",
      );
      expect(
        harness.paramsOf("environment.configuration.mcpServers.delete"),
      ).toHaveLength(0);
    },
  );

  it("blocks removal until a failed credential preview is retried", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(personalPoolSource(), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            credential: {
              kind: "secret",
              secretId: "sec-1",
              secretName: null,
              owned: false,
            },
          }),
        ],
        hostServers: [],
      }),
      "environment.secrets.list": () => ({
        secrets: [OWNED_MCP_SECRET],
        removed: [],
      }),
    });
    const key = "GET /api/v3/environments/env-personal/secrets";
    harness.cloudResponses.set(key, () => ({ status: 500, text: "{}" }));
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await press("github", "Remove");
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("Couldn't check this connector's credential.");
    const remove = dialog.getByRole("button", { name: "Remove server" });
    expect(remove).toHaveProperty("disabled", true);
    harness.cloudResponses.delete(key);
    await setupConnectorUser().click(
      dialog.getByRole("button", { name: "Retry" }),
    );
    await dialog.findByText(/was added with this server/);
    expect(remove).toHaveProperty("disabled", false);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.delete"),
    ).toHaveLength(0);
  });

  it("removes an owned credential with its server id and no separate secret delete", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(personalPoolSource(), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            credential: {
              kind: "secret",
              secretId: "sec-1",
              secretName: "MCP_SRV1_GitHub token",
              owned: true,
            },
          }),
        ],
        hostServers: [],
      }),
      "environment.secrets.list": () => ({
        secrets: [OWNED_MCP_SECRET],
        removed: [],
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Remove");
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "Its secret, MCP_SRV1_GitHub token, was added with this server and is deleted with it.",
      ),
    ).toBeTruthy();
    await setupConnectorUser().click(
      within(dialog).getByRole("button", { name: "Remove server" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.delete"),
      ).toEqual([{ environmentId: "env-personal", serverId: "srv-1" }]);
    });
    expect(harness.paramsOf("environment.secrets.destroy")).toHaveLength(0);
  });

  it("sends nothing when the removal is cancelled, and one delete by id when it is confirmed", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Remove");
    await setupConnectorUser().click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.delete"),
    ).toHaveLength(0);

    await press("github", "Remove");
    await setupConnectorUser().click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove server",
      }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.delete"),
      ).toEqual([{ environmentId: "env-a", serverId: "srv-1" }]);
    });
  });

  it.each([
    {
      outcome: "forbidden" as const,
      line: "You no longer have access to change these settings.",
    },
    { outcome: "refused" as const, line: "Couldn't remove this server." },
  ])(
    "says $line on the page when the host answers a removal $outcome, keeping the server listed",
    async ({ outcome, line }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github" }),
          ],
          hostServers: [],
        }),
        "environment.configuration.mcpServers.delete": () => ({
          outcome,
          reason: null,
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      await press("github", "Remove");
      await setupConnectorUser().click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Remove server",
        }),
      );

      expect(await screen.findByText(line)).toBeTruthy();
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(screen.getByText("github")).toBeTruthy();
    },
  );

  it("lets a viewer inspect tools with editing disabled", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("viewer"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [hostMcpServer("github", ["search"])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("github"))).toEqual(["Tools"]),
    );
    expect(screen.queryByRole("button", { name: "Add custom" })).toBeNull();
    await press("github", "Tools");
    expect(
      await screen.findByRole("switch", { name: "github Search" }),
    ).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Disable all" })).toBeNull();
  });

  it("reads the Personal environment rather than the team environment", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      personalPoolSource(),
      handlers({ servers: () => [], hostServers: [] }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await screen.findByRole("heading", { name: "Connectors", level: 1 });
    await screen.findByRole("region", { name: "Connectors" });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.list"),
    ).toEqual([{ environmentId: "env-personal" }]);
  });

  it("offers the first connector on an empty page", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await screen.findByRole("heading", { name: "Connectors", level: 1 });
    expect(
      await screen.findByRole("button", { name: "Add custom" }),
    ).toBeTruthy();
  });

  it.each([
    {
      held: [hostMcpServer("github", [])],
      line: "1 server on this computer only, not in Acme",
      link: "See it on Codex ▸ MCP",
    },
    {
      held: [hostMcpServer("github", []), hostMcpServer("linear", [])],
      line: "2 servers on this computer only, not in Acme",
      link: "See them on Codex ▸ MCP",
    },
  ])(
    "says $line on an empty page, linking to the provider's MCP tab",
    async ({ held, line, link }) => {
      negotiateMethods(ALL_METHODS);
      windowHostBoundary.hostId = reachableHost.hostId;
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [], hostServers: held }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      expect(
        await screen.findByText(
          (_content, element) => element?.textContent === `${line} · ${link}`,
          // With nothing to add, the line is all the section says.
          { selector: "p" },
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: link })).toBeTruthy();
    },
  );

  it("says nothing about servers on this computer when the viewing host is another computer", async () => {
    negotiateMethods(ALL_METHODS);
    windowHostBoundary.hostId = "host-elsewhere";
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [],
        hostServers: [hostMcpServer("github", [])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await screen.findByRole("heading", { name: "Connectors", level: 1 });
    await waitFor(() => {
      expect(harness.paramsOf("providers.list").length).toBeGreaterThan(1);
    });
    expect(screen.queryByText(/on this computer only/)).toBeNull();
  });

  it("says the read failed, and Retry reads again", async () => {
    negotiateMethods(ALL_METHODS);
    let fail = true;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({ servers: () => [], hostServers: [] }),
      "environment.configuration.mcpServers.list": () => {
        if (fail) throw new Error("host unavailable");
        return {
          servers: [declaredServer({ serverId: "srv-1", name: "github" })],
        };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    const failure = await screen.findByText("Couldn't read Acme's connectors.");
    fail = false;
    await setupConnectorUser().click(
      failure.closest("p")?.querySelector("button") ?? failure,
    );

    expect(await screen.findByText("github")).toBeTruthy();
  });

  it("reads the cloud declaration list without a negotiated host list method", async () => {
    negotiateMethods({
      "environment.configuration.items": { major: 1, minor: 0 },
    });
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
      }),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "mcp_server",
            key: "legacy",
            value: { mcpServerId: "srv-9", toolToggles: {} },
          }),
        ],
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    expect(await screen.findByText("github")).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.mcpServers.list"),
    ).toEqual([{ environmentId: "env-a" }]);
  });
});
