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
  serverRow,
  openServerCard,
  expectAddBesideConnectedServers,
  openDetailsLine,
  openRemoveForGithub,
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
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";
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

describe("The MCP servers page", () => {
  it("shows usage loading for each committed row render and services-only refetch", async () => {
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
      expect(
        await screen.findByText("Loading bots…", { exact: true }),
      ).toBeTruthy();
      expect(usageClient.requests).toEqual(["env-a"]);
      usageClient.gate.resolve();
      expect(await screen.findByRole("button", { name: "1 bot" })).toBeTruthy();
      expect(committedRows.some((text) => text.includes("Loading bots…"))).toBe(
        true,
      );
      expect(committedRows.some((text) => text.includes("1 bot"))).toBe(true);
      expect(committedRows.every((text) => !text.includes("Unknown"))).toBe(
        true,
      );

      const servicesRefetch = harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
      expect(
        await screen.findByText("Loading bots…", { exact: true }),
      ).toBeTruthy();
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

  it("keeps Add custom beside Connectors, and Remove on each row", async () => {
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

    expect(
      await screen.findByRole("button", { name: "Add custom" }),
    ).toBeTruthy();
    expectAddBesideConnectedServers();
    const rows = [serverRow("github"), serverRow("docs")];
    for (const row of rows) {
      expect(within(row).queryByRole("button", { name: "Edit" })).toBeNull();
      expect(within(row).queryByRole("button", { name: "Tools" })).toBeNull();
      expect(within(row).getByRole("button", { expanded: false })).toBeTruthy();
      expect(
        within(row).queryByRole("button", { name: /^More for / }),
      ).toBeNull();
    }
    expect(
      within(serverRow("github")).getByRole("button", {
        name: "Remove github",
      }),
    ).toBeTruthy();
    expect(
      within(serverRow("docs")).getByRole("button", { name: "Remove docs" }),
    ).toBeTruthy();
  });

  it.each([
    { off: [], phrase: "all providers" },
    { off: CAPABLE.slice(1), phrase: "Codex only" },
    { off: CAPABLE.slice(2), phrase: "Codex, Claude Code" },
    { off: CAPABLE.slice(3), phrase: "Codex, Claude Code and OpenCode" },
    { off: CAPABLE.slice(4), phrase: "Codex, Claude Code and 2 more" },
  ])(
    "reads a server's transport, tool count and providers as one line: $phrase",
    async ({ off, phrase }) => {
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
                offFor: offFor(off),
              },
            }),
          ],
          hostServers: [hostMcpServer("github", ["search", "open"])],
        }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      expect(
        await screen.findByText(`Enabled · http · ${phrase}`),
      ).toBeTruthy();
      await openServerCard("github");
      expect(
        await screen.findByText(openDetailsLine(phrase, "2 tools", off)),
      ).toBeTruthy();
      expect(screen.getByLabelText("Endpoint URL for github")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Save changes" }),
      ).toHaveProperty("disabled", true);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list"),
      ).toEqual([{ environmentId: "env-a" }]);
    },
  );

  it("says no provider uses a server every provider is off for, with no tool count", async () => {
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

    expect(
      await screen.findByText("Enabled · http · no provider uses it"),
    ).toBeTruthy();
    await openServerCard("github");
    expect(await screen.findByText("http · no provider uses it")).toBeTruthy();
    expect(screen.queryByText(/\d+ tools?/)).toBeNull();
  });

  it("counts a single tool in the singular, and drops the count when the host does not list the server", async () => {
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

    expect(
      await screen.findAllByText("Enabled · http · all providers"),
    ).toHaveLength(2);
    await openServerCard("github");
    expect(
      await screen.findByText(openDetailsLine("all providers", "1 tool", [])),
    ).toBeTruthy();
    await openServerCard("docs");
    expect(
      await screen.findByText(openDetailsLine("all providers", null, [])),
    ).toBeTruthy();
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

    await screen.findByText("github");
    await openServerCard("github");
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

  it("labels a stdio server's command when its card is open", async () => {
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

    expect(
      await screen.findByText("Enabled · stdio · all providers"),
    ).toBeTruthy();
    await openServerCard("local");
    expect(screen.getByText("Command")).toBeTruthy();
    expect(screen.getByLabelText("Command for local")).toHaveProperty(
      "value",
      "npx serve",
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("reads a server with no item as disabled, and its switch restores its item", async () => {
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

    expect(
      await screen.findByText("http · disabled · no provider uses it"),
    ).toBeTruthy();
    expect(screen.queryByText("Disabled")).toBeNull();
    const listReadsBefore = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(screen.getByRole("switch", { name: "github" }));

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
    expect(
      await screen.findByText("Enabled · http · all providers"),
    ).toBeTruthy();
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

    expect(
      await screen.findByText("Enabled · http · all providers"),
    ).toBeTruthy();
    const listReadsBefore = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(screen.getByRole("switch", { name: "github" }));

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
    expect(
      await screen.findByText("http · disabled · no provider uses it"),
    ).toBeTruthy();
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
    await screen.findByText("Enabled · http · all providers");
    const fetchStart = harness.cloudRequests.length;

    await userEvent.click(screen.getByRole("switch", { name: "github" }));
    expect(
      await screen.findByText("http · disabled · no provider uses it"),
    ).toBeTruthy();
    await openRemoveForGithub();
    const remove = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Remove server" },
    );
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));
    await userEvent.click(remove);

    await waitFor(() =>
      expect(screen.queryByRole("switch", { name: "github" })).toBeNull(),
    );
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
    await userEvent.click(
      await screen.findByRole("switch", { name: "github" }),
    );

    expect((await screen.findByRole("status")).textContent).toBe(
      "Couldn't turn github off. Try again.",
    );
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
    expect(
      screen
        .getByRole("switch", { name: "github" })
        .getAttribute("aria-checked"),
    ).toBe("true");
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

      await userEvent.click(
        await screen.findByRole("switch", { name: "github" }),
      );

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

      const toggle = await screen.findByRole("switch", { name: "github" });
      harness.cloudResponses.set(
        `${item === null ? "PUT" : "DELETE"} /api/v3/environments/env-a/items/mcp_server`,
        () => {
          throw new Error("The transport did not answer.");
        },
      );
      await userEvent.click(toggle);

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
      await userEvent.click(
        await screen.findByRole("switch", { name: "github" }),
      );

      expect((await screen.findByRole("status")).textContent).toBe(line);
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

    await userEvent.click(
      await screen.findByRole("switch", { name: "github" }),
    );

    expect((await screen.findByRole("status")).textContent).toBe(
      "You no longer have access to change these settings.",
    );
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

    await userEvent.click(
      await screen.findByRole("switch", { name: "github" }),
    );
    expect(
      await screen.findByText("http · disabled · no provider uses it"),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("switch", { name: "github" }));
    expect(
      await screen.findByText("Enabled · http · all providers"),
    ).toBeTruthy();
    await openServerCard("github");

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

    await screen.findByText("github");
    await openServerCard("github");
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

    await screen.findByText("github");
    await openServerCard("github");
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

    await screen.findByText("github");
    await openServerCard("github");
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

    await screen.findByText("github");
    await openServerCard("github");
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

  it("saves an endpoint and its tool switches in one authn server write", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {},
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search"])],
        },
      }),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "mcp_server",
            key: "github",
            value: {
              mcpServerId: "srv-1",
              toolToggles: {},
              offFor: [],
            },
            revision: 4,
          }),
        ],
      }),
    });
    harness.cloudResponses.set(
      "PATCH /api/v3/environments/env-a/mcp-servers/srv-1",
      () => ({
        status: 200,
        text: JSON.stringify({
          server: authnMcpServer(
            declaredServer({
              serverId: "srv-1",
              name: "github",
              url: "https://github.invalid/mcpx",
              item: {
                key: "github",
                revision: 4,
                toolToggles: { codex: { search: false } },
                offFor: [],
              },
            }),
          ),
        }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await screen.findByText("github");
    await openServerCard("github");
    const endpoint = await screen.findByLabelText("Endpoint URL for github");
    expect(endpoint).toHaveProperty("value", "https://github.invalid/mcp");
    const fetchStart = harness.cloudRequests.length;
    await userEvent.type(endpoint, "x");
    await userEvent.click(
      await screen.findByRole("switch", { name: "github search" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(authnWritesSince(harness, fetchStart)).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toHaveLength(0);
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(0);
    });
    const writes = authnWritesSince(harness, fetchStart);
    expect(writes).toHaveLength(1);
    const [write] = writes;
    expect(write.method).toBe("PATCH");
    expect(write.path).toBe("/api/v3/environments/env-a/mcp-servers/srv-1");
    expect(write.body).toMatchObject({
      url: "https://github.invalid/mcpx",
      item: {
        key: "github",
        value: {
          mcpServerId: "srv-1",
          toolToggles: { codex: { search: false } },
        },
        revision: 4,
        retire: null,
      },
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

    await screen.findByText("github");
    await openServerCard("github");
    const search = await screen.findByRole("switch", { name: "github search" });
    expect(search.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.queryByRole("switch", { name: "github Codex search" }),
    ).toBeNull();
    expect(screen.queryByText("Claude Code · Not listed")).toBeNull();
    expect(
      await screen.findByText(
        "Claude Code hasn't listed this server's tools yet.",
      ),
    ).toBeTruthy();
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

      await screen.findByText("github");
      await openServerCard("github");

      expect((await screen.findByRole("status")).textContent).toBe(
        "Couldn't read Claude Code's tools for this server.Retry",
      );

      failing = false;
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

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

      await screen.findByText("github");
      await openServerCard("github");
      expect((await screen.findByRole("status")).textContent).toBe(
        "Couldn't read Claude Code's tools for this server.Retry",
      );

      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(redialRemoteSessionsFor.mock.calls).toEqual([
        [mockLocalHostEntry.hostId, "user-retry"],
      ]);
    });

    it("says the provider has not listed the server's tools yet when the read answers without it", async () => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => [claudeOnly()],
          hostServers: [hostMcpServer("other", ["search"])],
        }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await screen.findByText("github");
      await openServerCard("github");

      expect((await screen.findByRole("status")).textContent).toContain(
        "Claude Code hasn't listed this server's tools yet.",
      );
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
      await screen.findByRole("button", { name: "Remove github" });
      expect(previews()).toHaveLength(0);
      await openRemoveForGithub();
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
    await openRemoveForGithub();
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

    await openRemoveForGithub();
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

    await openRemoveForGithub();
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

    await openRemoveForGithub();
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

      await openRemoveForGithub();
      await userEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Remove server",
        }),
      );

      expect((await screen.findByRole("status")).textContent).toBe(line);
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

    expect(await screen.findByText("github")).toBeTruthy();
    for (const verb of ["Add custom", "Edit", "Remove github"]) {
      expect(screen.queryByRole("button", { name: verb })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /^More for / })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(
      within(serverRow("github")).getByRole("button", {
        expanded: false,
      }),
    ).toBeTruthy();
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
    await screen.findByRole("button", { name: "Add custom" });
    expectAddBesideConnectedServers();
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

    const failure = await screen.findByText(
      "Couldn't read Acme's MCP servers.",
    );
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
