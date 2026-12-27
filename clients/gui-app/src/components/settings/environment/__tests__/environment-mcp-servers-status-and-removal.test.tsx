import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  ALL_METHODS,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
  handlers,
} from "./environment-mcp-servers-test-support";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { hostMcpServer, reachableHost } from "./mcp-skills-test-support";
import {
  configurationItem,
  personalPoolSource,
  windowHostBoundary,
} from "./team-configuration-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";

describe("The MCP servers page", () => {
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
