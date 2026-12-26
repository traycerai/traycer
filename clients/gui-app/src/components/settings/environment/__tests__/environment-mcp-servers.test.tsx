import {
  redialRemoteSessionsFor,
  CAPABLE,
  ALL_METHODS,
  SWITCH_FAILURE_CASES,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
  handlers,
  authnWritesSince,
  refuseNextMcpItemPut,
  offFor,
} from "./environment-mcp-servers-test-support";
import { Profiler } from "react";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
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
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { hostMcpServer, reachableHost } from "./mcp-skills-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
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
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { press } from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  connectorsNamed,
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

async function expectStanding(name: string, line: string): Promise<void> {
  await waitFor(() => expect(standingOf(connectorNamed(name))).toBe(line));
}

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
    wrapper: harness.Wrapper,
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
      { wrapper: harness.Wrapper },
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
    await userEvent.click(await screen.findByRole("button", { name: "1 bot" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "1 bot" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "1 bot" }));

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

  it("keeps an open Tools panel's unsaved change while its connector is read again", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [hostMcpServer("github", ["search"])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github search" });
    await userEvent.click(search);
    const listReads = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;

    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list").length,
      ).toBeGreaterThan(listReads),
    );
    expect(
      screen
        .getByRole("switch", { name: "github search" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("forgets the unsaved change of a tool that left the list, when it returns", async () => {
    negotiateMethods(ALL_METHODS);
    const hostServers = [hostMcpServer("github", ["search", "fetch"])];
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("github", "Tools");
    await userEvent.click(
      await screen.findByRole("switch", { name: "github search" }),
    );

    hostServers[0] = hostMcpServer("github", ["fetch"]);
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(
        screen.queryByRole("switch", { name: "github search" }),
      ).toBeNull(),
    );
    hostServers[0] = hostMcpServer("github", ["search", "fetch"]);
    await act(() => harness.queryClient.invalidateQueries());

    const returned = await screen.findByRole("switch", {
      name: "github search",
    });
    expect(returned.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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

  it("lists no tools for a server every provider is off for", async () => {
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");

    expect(await screen.findByText("No tools listed yet")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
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

    expect(await screen.findByText("No tools listed yet")).toBeTruthy();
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    expect(await screen.findByText("1 of 1")).toBeTruthy();
    await press("docs", "Tools");
    expect(await screen.findByText("No tools listed yet")).toBeTruthy();
  });

  it("stops the tools spinner once the enabled reads answer, though Antigravity's read is off, and saves a tool under its own provider", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
        // Antigravity sits between two enabled reads, so a result list that
        // dropped its disabled read would hand OpenCode's tools to it.
        hostServersByProvider: {
          "claude-code": [hostMcpServer("github", ["search"])],
          opencode: [hostMcpServer("github", ["fetch"])],
        },
        providers: ["claude-code", "antigravity", "opencode"],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    // Claude Code's read has answered: its tool is listed.
    expect(await screen.findByText("search")).toBeTruthy();
    expect(screen.queryByTestId("muted-agent-spinner")).toBeNull();
    expect(
      harness
        .paramsOf("providers.list")
        .some((params) => JSON.stringify(params).includes("antigravity")),
    ).toBe(false);

    await userEvent.click(
      await screen.findByRole("switch", { name: "github fetch" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await waitFor(() =>
      expect(standingOf(connectorNamed("local"))).toBe('"npx serve"'),
    );
  });

  it("reads a server with no item as disabled, and Turn on restores its item", async () => {
    negotiateMethods(ALL_METHODS);
    let enabled = false;
    const item = {
      key: "github",
      revision: 5,
      toolToggles: {},
      offFor: [],
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: enabled ? item : null,
          }),
        ],
        hostServers: [],
      }),
      "environment.configuration.items": () => ({
        items: enabled
          ? [
              configurationItem({
                kind: "mcp_server",
                key: item.key,
                value: {
                  mcpServerId: "srv-1",
                  toolToggles: item.toolToggles,
                  offFor: item.offFor,
                },
                revision: item.revision,
              }),
            ]
          : [],
      }),
      "environment.configuration.items.put": () => {
        enabled = true;
        return { outcome: "saved", revision: 5 };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await expectStanding("github", "Off · github.invalid");
    const listReadsBefore = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    const fetchStart = harness.cloudRequests.length;
    await press("github", "Turn on github");

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list").length,
      ).toBeGreaterThan(listReadsBefore + 1);
    });
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "PUT",
        path: "/api/v3/environments/env-a/items/mcp_server",
        body: {
          key: "github",
          os: null,
          value: { mcpServerId: "srv-1", toolToggles: {} },
          revision: null,
          upload: null,
        },
      },
    ]);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    await expectStanding("github", "github.invalid");
  });

  it("turns an enabled server off by preserving its switches and deleting its shown item revision", async () => {
    negotiateMethods(ALL_METHODS);
    let enabled = true;
    const item = { key: "github", revision: 4, toolToggles: {}, offFor: [] };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: enabled ? item : null,
          }),
        ],
        hostServers: [],
      }),
      "environment.configuration.items.delete": () => {
        enabled = false;
        return { outcome: "saved", revision: null };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await expectStanding("github", "github.invalid");
    const listReadsBefore = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    const fetchStart = harness.cloudRequests.length;
    await press("github", "Turn off");

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list").length,
      ).toBeGreaterThan(listReadsBefore);
    });
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "PATCH",
        path: "/api/v3/environments/env-a/mcp-servers/srv-1",
        body: { toolToggles: {} },
      },
      {
        method: "DELETE",
        path: "/api/v3/environments/env-a/items/mcp_server",
        body: { key: "github", os: null, revision: 4, upload: null },
      },
    ]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual([
      {
        environmentId: "env-a",
        kind: "mcp_server",
        key: "github",
        os: null,
        revision: 4,
      },
    ]);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    await expectStanding("github", "Off · github.invalid");
  });

  it("removes a server that was switched off with only the server DELETE, after the switch's PATCH and item DELETE", async () => {
    negotiateMethods(ALL_METHODS);
    let enabled = true;
    let removed = false;
    const item = { key: "github", revision: 4, toolToggles: {}, offFor: [] };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () =>
          removed
            ? []
            : [
                declaredServer({
                  serverId: "srv-1",
                  name: "github",
                  item: enabled ? item : null,
                }),
              ],
        hostServers: [],
      }),
      "environment.configuration.items.delete": () => {
        enabled = false;
        return { outcome: "saved", revision: null };
      },
      "environment.configuration.mcpServers.delete": () => {
        removed = true;
        return { outcome: "saved", reason: null };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await expectStanding("github", "github.invalid");
    const fetchStart = harness.cloudRequests.length;

    await press("github", "Turn off");
    await expectStanding("github", "Off · github.invalid");
    await press("github", "Remove");
    const remove = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Remove server" },
    );
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));
    await userEvent.click(remove);

    await waitFor(() => expect(connectorsNamed("github")).toEqual([]));
    expect(
      authnWritesSince(harness, fetchStart).map(({ method, path }) => [
        method,
        path,
      ]),
    ).toEqual([
      ["PATCH", "/api/v3/environments/env-a/mcp-servers/srv-1"],
      ["DELETE", "/api/v3/environments/env-a/items/mcp_server"],
      ["DELETE", "/api/v3/environments/env-a/mcp-servers/srv-1"],
    ]);
  });

  it("keeps the server enabled when authn refuses its revision-guarded item DELETE", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
      }),
      "environment.configuration.items.delete": () => ({
        outcome: "conflict",
        current: { revision: 5, changedBy: "Teammate", changedAt: 2 },
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    const fetchStart = harness.cloudRequests.length;
    await press("github", "Turn off");

    expect(
      await screen.findByText("Couldn't turn github off. Try again."),
    ).toBeTruthy();
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual([
      expect.objectContaining({ key: "github", revision: 4 }),
    ]);
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "PATCH",
        path: "/api/v3/environments/env-a/mcp-servers/srv-1",
        body: { toolToggles: {} },
      },
      {
        method: "DELETE",
        path: "/api/v3/environments/env-a/items/mcp_server",
        body: { key: "github", os: null, revision: 4, upload: null },
      },
    ]);
    expect(standingOf(connectorNamed("github"))).toBe("github.invalid");
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("github"))).toContain("Turn off"),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(SWITCH_FAILURE_CASES)(
    "shows the inline refusal line when authn answers 5xx: $message",
    async ({ item, message }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", item }),
          ],
          hostServers: [],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      harness.cloudResponses.set(
        `${item === null ? "PUT" : "DELETE"} /api/v3/environments/env-a/items/mcp_server`,
        () => ({ status: 503, text: "{}" }),
      );

      await press("github", item === null ? "Turn on github" : "Turn off");

      expect(await screen.findByText(message)).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it.each(SWITCH_FAILURE_CASES)(
    "toasts $message when the authn transport rejects without an answer",
    async ({ item, message }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", item }),
          ],
          hostServers: [],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await waitForOffer(() =>
        expect(offeredBy(connectorNamed("github"))).toContain("Edit"),
      );
      harness.cloudResponses.set(
        `${item === null ? "PUT" : "DELETE"} /api/v3/environments/env-a/items/mcp_server`,
        () => {
          throw new Error("The transport did not answer.");
        },
      );
      await press("github", item === null ? "Turn on github" : "Turn off");

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledTimes(1);
      });
      expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).toContain(
        message,
      );
      expect(
        harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
      ).toHaveLength(0);
    },
  );

  it.each([
    {
      reason: "name_taken",
      line: "Acme already has a server named github. Pick another name.",
    },
    { reason: "invalid_body", line: "Couldn't turn github on. Try again." },
  ])(
    "shows the switch's refusal line for an authn item-write answer ($reason)",
    async ({ reason, line }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", item: null }),
          ],
          hostServers: [],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      const requests = refuseNextMcpItemPut(400, reason);
      await press("github", "Turn on github");

      expect(await screen.findByText(line)).toBeTruthy();
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
        [],
      );
      expect(
        harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
      ).toEqual([]);
      expect(
        requests.map(({ method, url, body }) => ({
          method,
          path: new URL(url).pathname,
          body,
        })),
      ).toEqual([
        {
          method: "PUT",
          path: "/api/v3/environments/env-a/items/mcp_server",
          body: {
            key: "github",
            os: null,
            value: { mcpServerId: "srv-1", toolToggles: {} },
            revision: null,
            upload: null,
          },
        },
      ]);
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("shows the standing permission refusal when authn forbids the switch item write", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({ serverId: "srv-1", name: "github", item: null }),
        ],
        hostServers: [],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "forbidden" as const,
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Turn on github");

    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a mixed tool off and restores its switches through item writes", async () => {
    negotiateMethods(ALL_METHODS);
    const host = {
      enabled: true,
      toolToggles: { [providerIdToGuiHarnessId("codex")]: { search: false } },
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: host.enabled
              ? {
                  key: "github",
                  revision: 4,
                  toolToggles: host.toolToggles,
                  offFor: [],
                }
              : null,
          }),
        ],
        hostServers: [hostMcpServer("github", ["search", "open"])],
      }),
      "environment.configuration.items.delete": () => {
        host.enabled = false;
        return { outcome: "saved" as const, revision: null };
      },
      "environment.configuration.items.put": () => {
        host.enabled = true;
        return { outcome: "saved" as const, revision: 5 };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Turn off");
    await expectStanding("github", "Off · github.invalid");
    await press("github", "Turn on github");
    await expectStanding("github", "github.invalid");
    await press("github", "Tools");

    const sharedSearch = await screen.findByRole("switch", {
      name: "github search",
    });
    expect(sharedSearch.getAttribute("aria-checked")).toBe("false");
    const searchName = screen.getByText("search");
    expect(searchName.tagName).toBe("SPAN");
    expect(searchName.className).toContain("truncate");
    expect(
      screen.queryByRole("switch", { name: /github .+ search/ }),
    ).toBeNull();
    const ordinaryOpen = screen.getByRole("switch", { name: "github open" });
    expect(ordinaryOpen.getAttribute("aria-checked")).toBe("true");
    expect(screen.getAllByRole("switch", { name: "github open" })).toHaveLength(
      1,
    );
    expect(screen.getByRole("button", { name: "Enable all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disable all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    expect(
      harness.paramsOf("environment.configuration.items.delete"),
    ).toHaveLength(1);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("shows one mixed shared tool switch and saves its state across providers once", async () => {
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
              toolToggles: { claude: { search: false } },
              offFor: [],
            },
          }),
        ],
        hostServers: [hostMcpServer("github", ["search"])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    const sharedSwitch = await screen.findByRole("switch", {
      name: "github search",
    });
    expect(sharedSwitch.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getAllByRole("switch", { name: "github search" }),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("switch", { name: /github .+ search/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);

    await userEvent.click(sharedSwitch);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      false,
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        environmentId: "env-a",
        kind: "mcp_server",
        key: "github",
        value: {
          mcpServerId: "srv-1",
          toolToggles: Object.fromEntries(
            CAPABLE.map((providerId) => [
              providerIdToGuiHarnessId(providerId),
              { search: true },
            ]),
          ),
        },
        revision: 4,
      });
    });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.put"),
    ).toHaveLength(0);
  });

  it("turns a mixed tool off for the provider that had it on when Disable all saves", async () => {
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
              toolToggles: {
                [providerIdToGuiHarnessId("claude-code")]: { search: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search", "open"])],
          "claude-code": [hostMcpServer("github", ["search", "open"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", {
      name: "github search",
    });
    expect(search.getAttribute("aria-checked")).toBe("false");
    expect(
      screen
        .getByRole("switch", { name: "github open" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );

    await userEvent.click(screen.getByRole("button", { name: "Disable all" }));
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("claude-code")]: {
          search: false,
          open: false,
        },
        [providerIdToGuiHarnessId("codex")]: { search: false, open: false },
      });
    });
  });

  it("enables Disable all for a mixed tool that is the only one on anywhere, and saves that provider off", async () => {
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
              toolToggles: {
                [providerIdToGuiHarnessId("claude-code")]: { search: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search"])],
          "claude-code": [hostMcpServer("github", ["search"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", {
      name: "github search",
    });
    expect(search.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("button", { name: "Disable all" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );

    await userEvent.click(screen.getByRole("button", { name: "Disable all" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("claude-code")]: { search: false },
        [providerIdToGuiHarnessId("codex")]: { search: false },
      });
    });
  });

  it("leaves a mixed tool's providers as stored when another tool is the one saved", async () => {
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
              toolToggles: {
                [providerIdToGuiHarnessId("codex")]: { search: true },
                [providerIdToGuiHarnessId("claude-code")]: { search: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search", "open"])],
          "claude-code": [hostMcpServer("github", ["search", "open"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    expect(
      (
        await screen.findByRole("switch", { name: "github search" })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    const open = screen.getByRole("switch", { name: "github open" });
    expect(open.getAttribute("aria-checked")).toBe("true");

    await userEvent.click(open);
    expect(
      screen
        .getByRole("switch", { name: "github search" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("codex")]: { search: true, open: false },
        [providerIdToGuiHarnessId("claude-code")]: {
          search: false,
          open: false,
        },
      });
    });
  });

  it("writes a shared tool setting only to providers that listed it", async () => {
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
              toolToggles: {
                claude: { search: false },
                opencode: { open: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github search" });
    expect(search.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.queryByRole("switch", { name: "github Codex search" }),
    ).toBeNull();
    expect(screen.queryByText("Claude Code · Not listed")).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);

    await userEvent.click(search);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        environmentId: "env-a",
        kind: "mcp_server",
        key: "github",
        revision: 4,
      });
      expect(writes[0]).toHaveProperty("value.mcpServerId", "srv-1");
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        codex: { search: false },
        claude: { search: false },
        opencode: { open: false },
      });
    });
  });

  describe("a server's Tools that cannot be shown", () => {
    /** One server only Claude Code serves, so its Tools section is one provider's. */
    function claudeOnly(): EnvironmentMcpServerDeclaration {
      return declaredServer({
        serverId: "srv-1",
        name: "github",
        item: {
          key: "github",
          revision: 4,
          toolToggles: {},
          offFor: offFor(CAPABLE.filter((id) => id !== "claude-code")),
        },
      });
    }

    it("says the provider's tools could not be read when the read fails, and Retry shows them", async () => {
      negotiateMethods(ALL_METHODS);
      let failing = true;
      const base = handlers({
        servers: () => [claudeOnly()],
        hostServers: [hostMcpServer("github", ["search"])],
      });
      const providersList = base["providers.list"];
      if (providersList === undefined)
        throw new Error("The harness serves providers.list.");
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...base,
        "providers.list": (request) => {
          if (failing && request.native !== null) {
            throw new Error("host unavailable");
          }
          return providersList(request);
        },
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await press("github", "Tools");

      expect(await screen.findByText("Couldn't read the tools")).toBeTruthy();

      failing = false;
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(
        await screen.findByRole("switch", {
          name: "github search",
        }),
      ).toBeTruthy();
    });

    it("redials the computer the tools read went to when that read never reached it", async () => {
      negotiateMethods(ALL_METHODS);
      const base = handlers({
        servers: () => [claudeOnly()],
        hostServers: [hostMcpServer("github", ["search"])],
      });
      const providersList = base["providers.list"];
      if (providersList === undefined)
        throw new Error("The harness serves providers.list.");
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...base,
        "providers.list": (request) => {
          if (request.native !== null) {
            return Promise.reject(
              new RetryableTransportError({
                replaySafetyFromKey: false,
                code: "RPC_ERROR",
                message: "The relay did not answer.",
                requestId: "req-tools",
                method: "providers.list",
                fatalDetails: null,
              }),
            );
          }
          return providersList(request);
        },
      });
      const hostId = mockLocalHostEntry.hostId;
      mountTestSelectionAuthority({
        hosts: [
          { hostId, kind: "local", teamOwned: false, route: "relay" as const },
        ],
        localHostId: hostId,
        readyComputers: [hostId],
        pool: "disabled",
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await press("github", "Tools");
      expect(await screen.findByText("Couldn't read the tools")).toBeTruthy();

      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(redialRemoteSessionsFor.mock.calls).toEqual([
        [mockLocalHostEntry.hostId, "user-retry"],
      ]);
    });

    it("says there are no tools listed yet when the read answers without the server", async () => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => [claudeOnly()],
          hostServers: [hostMcpServer("other", ["search"])],
        }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await press("github", "Tools");

      expect(await screen.findByText("No tools listed yet")).toBeTruthy();
    });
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
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("github", "Remove");
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("Couldn't check this connector's credential.");
    const remove = dialog.getByRole("button", { name: "Remove server" });
    expect(remove).toHaveProperty("disabled", true);
    harness.cloudResponses.delete(key);
    await userEvent.click(dialog.getByRole("button", { name: "Retry" }));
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Remove");
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "Its secret, MCP_SRV1_GitHub token, was added with this server and is deleted with it.",
      ),
    ).toBeTruthy();
    await userEvent.click(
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await press("github", "Remove");
    await userEvent.click(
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
    await userEvent.click(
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
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await press("github", "Remove");
      await userEvent.click(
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

  it("gives a viewer the servers with no Add, Edit, Remove or switch", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("viewer"),
      handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("github"))).toEqual(["Tools"]),
    );
    expect(screen.queryByRole("button", { name: "Add custom" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("reads the Personal environment rather than the team environment", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      personalPoolSource(),
      handlers({ servers: () => [], hostServers: [] }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    const failure = await screen.findByText("Couldn't read Acme's connectors.");
    fail = false;
    await userEvent.click(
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("github")).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.mcpServers.list"),
    ).toEqual([{ environmentId: "env-a" }]);
  });
});
