import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentSecretV12 } from "@traycer/protocol/host/environment-schemas";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentTransportRequest } from "@traycer-clients/shared/environment/environment-cloud";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import type { HostRpcRegistry } from "@/lib/host";
import { HOST_METHOD_POLL_TABLE } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  providerState,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  configurationItem,
  mountTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  setTeamEnvironmentCloudOverride,
  windowHostBoundary,
  resetTeamPageHarness,
  windowHostScopeMock,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const openConnectorAuthorization = vi.hoisted(() => vi.fn());
const connectorHandOver = vi.hoisted(() =>
  vi.fn((_environmentId: string) => Promise.resolve()),
);

// The tool-read spinner is decorative (`aria-hidden`), so it gets a test id here.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () => <span data-testid="muted-agent-spinner" />,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
// The ambient host binding is what the viewing-host binding re-provides.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() },
}));
vi.mock("@/lib/links/open-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => openConnectorAuthorization,
}));
vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentHandOver: () => connectorHandOver,
  }),
);
const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => windowHostScopeMock(),
  }),
);

afterEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.restoreAllMocks();
  notifyManager.setScheduler(defaultScheduler);
  openConnectorAuthorization.mockReset();
  connectorHandOver.mockReset();
  connectorHandOver.mockResolvedValue(undefined);
  cleanup();
  vi.useRealTimers();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  redialRemoteSessionsFor.mockReset();
});

/** The MCP-capable providers of the viewing host, in rail order. */
const CAPABLE: readonly ProviderId[] = [
  "codex",
  "claude-code",
  "opencode",
  "traycer",
  "openrouter",
];

const ALL_METHODS = {
  "environment.configuration.mcpServers.list": { major: 1, minor: 0 },
  "environment.configuration.mcpServers.put": { major: 1, minor: 1 },
  "environment.configuration.mcpServers.delete": { major: 1, minor: 0 },
  "environment.configuration.mcpServers.setEnabled": { major: 1, minor: 0 },
  "environment.configuration.items.put": { major: 1, minor: 0 },
  "environment.configuration.items.delete": { major: 1, minor: 0 },
  "environment.configuration.items": { major: 1, minor: 0 },
} as const;

const SWITCH_FAILURE_CASES = [
  {
    item: null,
    message: "Couldn't turn github on. Try again.",
  },
  {
    item: { key: "github", revision: 4, toolToggles: {}, offFor: [] },
    message: "Couldn't turn github off. Try again.",
  },
];

function ownedMcpSecret(): EnvironmentSecretV12 {
  return {
    secretId: "sec-1",
    name: "MCP_SRV1_GitHub token",
    kind: "mcp_credential",
    protocol: "http",
    destinations: [],
    ...RETIRED_SECRET_ROW_FIELDS,
    currentVersionId: "version-1",
    revoked: false,
    updatedAt: 1,
    variables: [],
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
  };
}
const OWNED_MCP_SECRET = ownedMcpSecret();

function externalMcpSecret(): EnvironmentSecretV12 {
  return {
    ...OWNED_MCP_SECRET,
    name: "GitHub token",
    kind: "secret",
  };
}
const EXTERNAL_MCP_SECRET = externalMcpSecret();

function handlers(options: {
  readonly servers: () => EnvironmentMcpServerDeclaration[];
  /** The servers the viewing host lists for any provider. */
  readonly hostServers: readonly ProviderMcpServer[];
  /** Provider-specific native inventories for tools that are not shared. */
  readonly hostServersByProvider?: Partial<
    Record<ProviderId, readonly ProviderMcpServer[]>
  >;
  /** The MCP-capable providers the viewing host lists; `CAPABLE` by default. */
  readonly providers?: readonly ProviderId[];
}): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.configuration.mcpServers.list": () => ({
      servers: options.servers(),
    }),
    "environment.configuration.items.put": () => ({
      outcome: "saved" as const,
      revision: 5,
    }),
    "environment.configuration.items.delete": () => ({
      outcome: "saved" as const,
      revision: null,
    }),
    "environment.configuration.mcpServers.delete": () => ({
      outcome: "saved" as const,
      reason: null,
    }),
    "environment.configuration.mcpServers.setEnabled": () => ({
      outcome: "saved" as const,
      reason: null,
    }),
    "environment.host.list": () => ({ hosts: [reachableHost] }),
    "environment.list": () => teamEnvironments,
    "providers.list": (request) =>
      request.native === null
        ? {
            providers: (options.providers ?? CAPABLE).map((id) =>
              providerState(id, { mcp: true, skills: false }),
            ),
            native: null,
          }
        : {
            providers: [],
            native: {
              ok: true as const,
              kind: "mcp" as const,
              servers: [
                ...(options.hostServersByProvider?.[
                  request.native.providerId
                ] ?? options.hostServers),
              ],
            },
          },
  };
}

function oauthAuthnServer(
  declaration: EnvironmentMcpServerDeclaration,
  status: string,
  relayPatPresent: boolean,
) {
  const server = authnMcpServer(declaration);
  return {
    ...server,
    status,
    authType: "OAUTH" as const,
    updatedAt: 10,
    credentials: {
      ...server.credentials,
      pat: {
        present: relayPatPresent,
        secretId: relayPatPresent ? "relay-key" : null,
      },
    },
  };
}

interface AuthnWrite {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

function authnWritesSince(
  harness: TeamPageHarness,
  start: number,
): AuthnWrite[] {
  return harness.cloudRequests.slice(start).flatMap((request) => {
    if (request.method === "GET") return [];
    return [
      {
        method: request.method,
        path: new URL(request.url).pathname,
        body: request.body,
      },
    ];
  });
}

function refuseNextMcpItemPut(
  status: number,
  code: string,
): EnvironmentTransportRequest[] {
  const cloud = requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
  const requests: EnvironmentTransportRequest[] = [];
  setTeamEnvironmentCloudOverride({
    ...cloud,
    transport: async (request) => {
      if (
        request.method === "PUT" &&
        new URL(request.url).pathname ===
          "/api/v3/environments/env-a/items/mcp_server"
      ) {
        requests.push(request);
        return { status, text: JSON.stringify({ code }) };
      }
      return cloud.transport(request);
    },
  });
  return requests;
}

function offFor(providers: readonly ProviderId[]): string[] {
  return providers.map((id) => providerIdToGuiHarnessId(id));
}

function serverRow(name: string): HTMLElement {
  const row = screen
    .getAllByRole("listitem")
    .find((item) => within(item).queryByText(name) !== null);
  if (row === undefined) throw new Error(`No row for ${name}.`);
  return row;
}

async function openServerCard(name: string): Promise<void> {
  await userEvent.click(
    within(serverRow(name)).getByRole("button", { expanded: false }),
  );
}

function expectAddBesideConnectedServers(): void {
  const add = screen.getByRole("button", { name: "Add custom" });
  expect(screen.getAllByRole("heading", { name: "Connectors" })).toHaveLength(
    1,
  );
  const connectorsSection = screen.getByRole("region", { name: "Connectors" });
  expect(connectorsSection.contains(add)).toBe(true);
  const pageHeader = screen
    .getByRole("heading", { level: 1 })
    .closest("header");
  if (pageHeader === null) throw new Error("page heading has no header");
  expect(pageHeader.contains(add)).toBe(false);
}

function openDetailsLine(
  phrase: string,
  tools: string | null,
  off: readonly ProviderId[],
): string {
  const using = CAPABLE.filter((id) => !off.includes(id));
  const names = using.map((id) => providerDisplayName(id));
  const parts = ["http"];
  if (tools !== null) parts.push(tools);
  parts.push(phrase);
  if (phrase === "all providers" && names.length > 0) {
    parts.push(names.join(", "));
  }
  return parts.join(" · ");
}

async function openRemoveForGithub(): Promise<void> {
  await userEvent.click(
    await screen.findByRole("button", { name: "Remove github" }),
  );
}

describe("The MCP servers page", () => {
  it("keeps Add custom beside Connectors, and Remove on each row", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountTeamPage(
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
      const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(poolSource("editor"), {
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

  it("keeps the server enabled when authn refuses its revision-guarded item DELETE", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountTeamPage(poolSource("editor"), {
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
      const harness = mountTeamPage(poolSource("editor"), {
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
      const harness = mountTeamPage(poolSource("editor"), {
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
      const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(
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
      const harness = mountTeamPage(poolSource("editor"), {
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
      const harness = mountTeamPage(poolSource("editor"), {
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
      const harness = mountTeamPage(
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
      const harness = mountTeamPage(source, {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", credential }),
          ],
          hostServers: [],
        }),
        "environment.secrets.list": () => ({ secrets, removed: [] }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      await openRemoveForGithub();
      const dialog = await screen.findByRole("dialog");

      expect(within(dialog).getByText("Remove github?")).toBeTruthy();
      for (const line of lines) {
        expect(within(dialog).getByText(line)).toBeTruthy();
      }
      expect(within(dialog).queryByText(/Its secret/) === null).toBe(
        credential.kind === "none",
      );
      expect(
        harness.paramsOf("environment.configuration.mcpServers.delete"),
      ).toHaveLength(0);
    },
  );

  it("removes an owned credential with its server id and no separate secret delete", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountTeamPage(personalPoolSource(), {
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
      within(dialog).getByText(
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
    const harness = mountTeamPage(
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
      const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(
      personalPoolSource(),
      handlers({ servers: () => [], hostServers: [] }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await screen.findByRole("heading", { name: "Connectors", level: 1 });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.list"),
    ).toEqual([{ environmentId: "env-personal" }]);
  });

  it("offers the first connector on an empty page", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountTeamPage(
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
      const harness = mountTeamPage(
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
    const harness = mountTeamPage(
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
    const harness = mountTeamPage(poolSource("editor"), {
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
    const harness = mountTeamPage(poolSource("editor"), {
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

  it.each([false, true])(
    "creates a connector and can stop waiting after connection: %s",
    async (stopAfterConnection) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "github",
      );
      if (entry === undefined)
        throw new Error("GitHub is missing from the catalogue.");

      const base = "/api/v3/environments/env-a";
      const declarations: EnvironmentMcpServerDeclaration[] = [];
      const statuses = new Map<string, string>();
      const serverId = "srv-github";
      const authorizationUrl =
        "https://github.example.test/oauth/authorize?state=opaque";
      let relayPatPresent = false;
      let pendingListReads = 0;
      let pollingStarted = false;
      let firstPollResolved = false;
      let secondPollResolved = false;
      let firstPendingListRead: (() => void) | undefined;
      let secondPendingListRead: (() => void) | undefined;
      const firstPollRead = new Promise<void>((resolve) => {
        firstPendingListRead = resolve;
      });
      const secondPollRead = new Promise<void>((resolve) => {
        secondPendingListRead = resolve;
      });
      const authnServer = (declaration: EnvironmentMcpServerDeclaration) =>
        oauthAuthnServer(
          declaration,
          statuses.get(declaration.serverId) ?? "DISCONNECTED",
          relayPatPresent,
        );

      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => declarations,
          hostServers: [],
        }),
      );
      const createBodies: unknown[] = [];
      harness.cloudResponses.set(`POST ${base}/mcp-servers`, (request) => {
        createBodies.push(request.body);
        const declaration = declaredServer({
          serverId,
          name: entry.id,
          url: entry.url,
          item: null,
          credential: {
            kind: "oauth",
            secretId: null,
            secretName: null,
            owned: false,
          },
        });
        declarations.push(declaration);
        statuses.set(serverId, "DISCONNECTED");
        return {
          status: 201,
          text: JSON.stringify({ server: authnServer(declaration) }),
        };
      });
      harness.cloudResponses.set(
        `POST ${base}/mcp-servers/${serverId}/connect`,
        () => {
          statuses.set(serverId, "CONNECTING");
          pendingListReads = 0;
          pollingStarted = false;
          const declaration = declarations.at(0);
          if (declaration === undefined)
            throw new Error("Connector was not created.");
          return {
            status: 200,
            text: JSON.stringify({
              server: authnServer(declaration),
              authorizationUrl,
            }),
          };
        },
      );
      const listConnectors = (): { status: number; text: string } => {
        if (pollingStarted && pendingListReads < 2) {
          pendingListReads += 1;
          if (pendingListReads === 1) {
            statuses.set(serverId, "CONNECTED");
            relayPatPresent = true;
            firstPollResolved = true;
            firstPendingListRead?.();
          } else {
            const declaration = declarations.at(0);
            if (declaration !== undefined) {
              declarations[0] = {
                ...declaration,
                item: {
                  key: entry.id,
                  revision: 4,
                  toolToggles: {},
                  offFor: [],
                },
              };
            }
            secondPollResolved = true;
            secondPendingListRead?.();
          }
        }
        return {
          status: 200,
          text: JSON.stringify({ servers: declarations.map(authnServer) }),
        };
      };
      harness.cloudResponses.set(`GET ${base}/mcp-servers`, listConnectors);

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const catalogueRow = (await screen.findAllByRole("listitem")).find(
        (row) => row.textContent.includes(entry.name),
      );
      if (catalogueRow === undefined)
        throw new Error("GitHub catalogue row was not rendered.");
      const fetchStart = harness.cloudRequests.length;
      vi.useFakeTimers();
      notifyManager.setScheduler((callback) => {
        callback();
      });
      const openedAuthorization = new Promise<void>((resolve) => {
        openConnectorAuthorization.mockImplementation(() => {
          resolve();
          return Promise.resolve(undefined);
        });
      });
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      await act(async () => {
        fireEvent.click(
          within(catalogueRow).getByRole("button", { name: "Connect" }),
        );
        await openedAuthorization;
      });
      expect(openConnectorAuthorization).toHaveBeenCalledWith(
        authorizationUrl,
        "auth",
        null,
      );
      expect(createBodies).toHaveLength(1);
      expect(
        CONNECTOR_CATALOGUE.every((candidate) =>
          /^[a-z][a-z0-9-]{0,63}$/u.test(candidate.id),
        ),
      ).toBe(true);
      expect(createBodies[0]).toMatchObject({
        name: entry.id,
        transport: "http",
        url: entry.url,
        oauth: true,
        catalogueId: entry.id,
      });
      expect(declarations[0]?.item).toBeNull();
      const writes = authnWritesSince(harness, fetchStart);
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        { method: "POST", path: `${base}/mcp-servers` },
        { method: "POST", path: `${base}/mcp-servers/${serverId}/connect` },
      ]);
      expect(writes.at(1)?.body).toEqual({});
      const listQuery = harness.queryClient
        .getQueryCache()
        .findAll({
          predicate: (query) =>
            query.queryKey.includes(
              "environment.configuration.mcpServers.list",
            ),
        })
        .at(0);
      if (listQuery === undefined)
        throw new Error("Connector list query was not cached.");
      const intervalMs =
        HOST_METHOD_POLL_TABLE["environment.configuration.mcpServers.list"].poll
          .intervalMs;
      expect(intervalMs).toBe(5_000);
      expect(listQuery.getObserversCount()).toBeGreaterThan(0);
      pollingStarted = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(intervalMs);
      });
      expect(firstPollResolved).toBe(true);
      await act(async () => {
        await firstPollRead;
      });
      const connectedRow = screen.getByText(entry.name).closest("li");
      if (connectedRow === null)
        throw new Error("Connected GitHub row was not rendered.");
      expect(within(connectedRow).getByText("Connected")).toBeTruthy();
      expect(within(connectedRow).queryByText("Connecting")).toBeNull();
      expect(authnWritesSince(harness, fetchStart)).toEqual(writes);
      const stop = screen.getByRole("button", { name: "Stop waiting" });
      const disconnect = within(connectedRow).getByRole("button", {
        name: "Disconnect",
      });
      expect(disconnect).toHaveProperty("disabled", true);
      if (stopAfterConnection) {
        act(() => {
          fireEvent.click(stop);
        });
        expect(
          screen.queryByRole("button", { name: "Stop waiting" }),
        ).toBeNull();
        expect(disconnect).toHaveProperty("disabled", false);
        expect(connectorHandOver).not.toHaveBeenCalled();
        return;
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(intervalMs);
      });
      expect(secondPollResolved).toBe(true);
      await act(async () => {
        await secondPollRead;
      });
      expect(pendingListReads).toBe(2);
      expect(within(connectedRow).getByText("Connected")).toBeTruthy();
      expect(within(connectedRow).queryByText("Connecting")).toBeNull();
      expect(
        within(connectedRow).getByRole("button", { name: "Disconnect" }),
      ).toBeTruthy();
      expect(listQuery.state.data).toMatchObject([
        {
          serverId,
          oauthConnected: true,
          item: { key: entry.id, revision: 4 },
        },
      ]);
      expect(declarations[0]?.item?.key).toBe(entry.id);
    },
  );

  it("ignores a stale browser-open rejection after Stop waiting", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    let rejectFirstOpen: ((reason: unknown) => void) | undefined;
    let resolveSecondOpen: (() => void) | undefined;
    const firstOpen = new Promise<void>((_resolve, reject) => {
      rejectFirstOpen = reject;
    });
    const secondOpen = new Promise<void>((resolve) => {
      resolveSecondOpen = resolve;
    });
    const firstOpenStarted = new Promise<void>((resolve) => {
      openConnectorAuthorization.mockImplementationOnce(() => {
        resolve();
        return firstOpen;
      });
    });
    const secondOpenStarted = new Promise<void>((resolve) => {
      openConnectorAuthorization.mockImplementationOnce(() => {
        resolve();
        return secondOpen;
      });
    });
    const firstOpenSettled = firstOpen.catch(() => undefined);
    const declaration = declaredServer({
      serverId: "srv-unfinished-github",
      name: entry.id,
      url: entry.url,
      item: null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    let status = "DISCONNECTED";
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, status, false)],
        }),
      }),
    );
    harness.cloudResponses.set(
      `POST /api/v3/environments/env-a/mcp-servers/${declaration.serverId}/connect`,
      () => {
        status = "CONNECTING";
        return {
          status: 200,
          text: JSON.stringify({
            server: oauthAuthnServer(declaration, status, false),
            authorizationUrl: "https://github.example.test/oauth/authorize",
          }),
        };
      },
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove GitHub" });
    const row = serverRow("GitHub");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await firstOpenStarted;
    expect(
      await screen.findByRole("button", { name: "Stop waiting" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));

    expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await secondOpenStarted;
    rejectFirstOpen?.(new Error("stale browser open"));
    await act(async () => {
      await firstOpenSettled;
    });

    expect(
      await screen.findByRole("button", { name: "Stop waiting" }),
    ).toBeTruthy();
    expect(within(row).getByText("Connecting")).toBeTruthy();
    expect(screen.queryByText("Couldn't open sign-in.")).toBeNull();
    expect(
      harness.cloudRequests.some((request) =>
        new URL(request.url).pathname.endsWith("/disconnect"),
      ),
    ).toBe(false);
    expect(openConnectorAuthorization).toHaveBeenCalledTimes(2);
    resolveSecondOpen?.();
    await secondOpen;
  });

  it("keeps a query-bearing custom URL separate and suffixes a colliding native name", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const custom = declaredServer({
      serverId: "srv-custom-query",
      name: entry.id,
      url: `${entry.url}?tenant=custom`,
    });
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [custom], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({ servers: [authnMcpServer(custom)] }),
      }),
    );
    let createBody: unknown;
    const created = declaredServer({
      serverId: "srv-github-catalogue",
      name: `${entry.id}-2`,
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers",
      (request) => {
        createBody = request.body;
        return {
          status: 201,
          text: JSON.stringify({
            server: oauthAuthnServer(created, "DISCONNECTED", false),
          }),
        };
      },
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers/srv-github-catalogue/connect",
      () => ({
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(created, "CONNECTING", false),
          authorizationUrl: "https://github.example.test/oauth/authorize",
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const catalogueRow = (await screen.findAllByRole("listitem")).find(
      (row) =>
        row.textContent.includes(entry.name) &&
        within(row).queryByRole("button", { name: "Connect" }) !== null,
    );
    if (catalogueRow === undefined) {
      throw new Error("GitHub catalogue row was hidden by the custom URL.");
    }
    fireEvent.click(
      within(catalogueRow).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() => expect(createBody).toBeDefined());
    expect(createBody).toMatchObject({
      name: `${entry.id}-2`,
      catalogueId: entry.id,
      url: entry.url,
    });
    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      "https://github.example.test/oauth/authorize",
      "auth",
      null,
    );
  });

  it("matches an existing connector by URL host case and trailing slash", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const parsedUrl = new URL(entry.url);
    const existingUrl = entry.url
      .replace(parsedUrl.hostname, parsedUrl.hostname.toUpperCase())
      .replace(/\/+$/u, "");
    const declaration = declaredServer({
      serverId: "srv-existing-github",
      name: "Work GitHub gateway",
      url: existingUrl,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const suffixedDeclaration = declaredServer({
      serverId: "srv-existing-github-2",
      name: `${entry.id}-2`,
      url: existingUrl,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaration, suffixedDeclaration],
        hostServers: [],
      }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [
            oauthAuthnServer(declaration, "CONNECTED", true),
            oauthAuthnServer(suffixedDeclaration, "CONNECTED", true),
          ],
        }),
      }),
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers/srv-existing-github/disconnect",
      () => ({
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    const rows = await screen.findAllByRole("listitem");
    const customRow = rows.find((row) =>
      row.textContent.includes("Work GitHub gateway"),
    );
    if (customRow === undefined)
      throw new Error("Custom GitHub connector was not rendered.");
    const suffixedRow = rows.find((row) =>
      row.textContent.includes("GitHub 2"),
    );
    if (suffixedRow === undefined)
      throw new Error("Suffixed GitHub connector was not labeled.");
    expect(
      within(customRow).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    expect(
      within(suffixedRow).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    expect(
      rows.filter(
        (row) =>
          row.textContent.includes(entry.name) &&
          within(row).queryByRole("button", { name: "Connect" }) !== null,
      ),
    ).toHaveLength(0);
    fireEvent.click(
      within(customRow).getByRole("button", { name: "Disconnect" }),
    );
    await waitFor(() => {
      expect(
        harness.cloudRequests.some(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname ===
              "/api/v3/environments/env-a/mcp-servers/srv-existing-github/disconnect",
        ),
      ).toBe(true);
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toEqual([]);
    });
  });

  it("offers Connect and Disconnect for a legacy OAuth row without a relay PAT", async () => {
    negotiateMethods(ALL_METHODS);
    const declaration = declaredServer({
      serverId: "srv-legacy-oauth",
      name: "Legacy GitHub",
      url: "https://api.githubcopilot.com/mcp",
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "CONNECTED", false)],
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await screen.findByRole("button", { name: "Remove Legacy GitHub" });
    const row = serverRow("Legacy GitHub");
    expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
  });

  it.each(["pat", "headers", "none"] as const)(
    "allows an itemless legacy OAuth row with %s credential to follow its switch",
    async (kind) => {
      negotiateMethods(ALL_METHODS);
      const declaration = declaredServer({
        serverId: `legacy-${kind}`,
        name: `Legacy ${kind}`,
        item: null,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const base = "/api/v3/environments/env-a";
      const wire = oauthAuthnServer(declaration, "DISCONNECTED", false);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [declaration], hostServers: [] }),
      );
      harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
        status: 200,
        text: JSON.stringify({
          servers: [
            {
              ...wire,
              credentials: {
                oauth: { present: kind !== "none" },
                pat: { present: kind === "pat", secretId: null },
                customHeaders: { present: kind === "headers", secretId: null },
              },
            },
          ],
        }),
      }));
      harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => ({
        status: 200,
        text: "{}",
      }));
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const toggle = await screen.findByRole("switch", {
        name: declaration.name,
      });
      expect(toggle).toHaveProperty("disabled", kind === "none");
      if (kind === "none") return;
      const fetchStart = harness.cloudRequests.length;
      await userEvent.click(toggle);
      await waitFor(() =>
        expect(authnWritesSince(harness, fetchStart)).toEqual([
          {
            method: "PUT",
            path: `${base}/items/mcp_server`,
            body: {
              key: declaration.name,
              os: null,
              value: { mcpServerId: declaration.serverId, toolToggles: {} },
              revision: null,
              upload: null,
            },
          },
        ]),
      );
    },
  );

  it("opens the existing row's token editor when Connect reports an unconfigured client", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "existing-github",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    const wire = oauthAuthnServer(declaration, "DISCONNECTED", false);
    const base = "/api/v3/environments/env-a";
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [wire] }),
    }));
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${declaration.serverId}/connect`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove GitHub" });
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(
      within(serverRow("GitHub")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "POST",
        path: `${base}/mcp-servers/${declaration.serverId}/connect`,
        body: {},
      },
    ]);
  });

  it("adds a token to the row created before a fixed-client Connect refusal", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    let declaration = declaredServer({
      serverId: "created-github",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let created = false;
    let saved = false;
    const base = "/api/v3/environments/env-a";
    const wire = () => {
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
      return saved
        ? {
            ...server,
            authType: "PAT" as const,
            credentials: {
              ...server.credentials,
              pat: { present: true, secretId: null },
            },
          }
        : server;
    };
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => (created ? [declaration] : []),
        hostServers: [],
      }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: created ? [wire()] : [] }),
    }));
    harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => {
      created = true;
      return { status: 201, text: JSON.stringify({ server: wire() }) };
    });
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${declaration.serverId}/connect`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      }),
    );
    harness.cloudResponses.set(
      `PATCH ${base}/mcp-servers/${declaration.serverId}`,
      () => {
        saved = true;
        return { status: 200, text: JSON.stringify({ server: wire() }) };
      },
    );
    harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => {
      declaration = {
        ...declaration,
        item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
      };
      return { status: 200, text: "{}" };
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined)
      throw new Error("GitHub catalogue row was not rendered.");
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "test-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        authnWritesSince(harness, fetchStart).map(({ method, path }) => ({
          method,
          path,
        })),
      ).toEqual([
        { method: "POST", path: `${base}/mcp-servers` },
        {
          method: "POST",
          path: `${base}/mcp-servers/${declaration.serverId}/connect`,
        },
        {
          method: "PATCH",
          path: `${base}/mcp-servers/${declaration.serverId}`,
        },
        { method: "PUT", path: `${base}/items/mcp_server` },
      ]),
    );
  });

  it("opens the credential editor on a header conflict without changing credentials", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "srv-github-with-headers",
      name: "Work GitHub gateway",
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const response = () => ({
      ...oauthAuthnServer(declaration, "DISCONNECTED", false),
      credentials: {
        ...oauthAuthnServer(declaration, "DISCONNECTED", false).credentials,
        customHeaders: { present: true, secretId: "custom-header-secret" },
      },
    });
    const customHeaderSecret = {
      ...OWNED_MCP_SECRET,
      secretId: "custom-header-secret",
      name: "MCP_SRVGITHUBWITHHEADERS_Headers",
      destinations: [new URL(entry.url).host],
    };
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ servers: () => [declaration], hostServers: [] }),
      "environment.secrets.list": () => ({
        secrets: [customHeaderSecret],
        removed: [],
      }),
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [response()] }) }),
    );
    let patchBody: unknown;
    harness.cloudResponses.set(
      `PATCH /api/v3/environments/env-a/mcp-servers/${declaration.serverId}`,
      (request) => {
        patchBody = request.body;
        Object.assign(declaration, { name: "My GitHub gateway" });
        return { status: 200, text: JSON.stringify({ server: response() }) };
      },
    );
    harness.cloudResponses.set(
      `POST /api/v3/environments/env-a/mcp-servers/${declaration.serverId}/connect`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "connector_credential_conflict" }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Work GitHub gateway" });
    const row = serverRow("Work GitHub gateway");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));

    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText<HTMLInputElement>("Name");
    expect(nameInput.value).toBe("Work GitHub gateway");
    expect(nameInput.disabled).toBe(false);
    expect(
      await screen.findByText(
        "Remove the existing credential before connecting.",
      ),
    ).toBeTruthy();
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname ===
            `/api/v3/environments/env-a/mcp-servers/${declaration.serverId}/connect`,
      ),
    ).toBe(true);
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "PUT" ||
          new URL(request.url).pathname.endsWith("/disconnect"),
      ),
    ).toBe(false);
    expect(response().credentials.customHeaders).toEqual({
      present: true,
      secretId: "custom-header-secret",
    });
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "Credential" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "None" }));
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "Credential" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Secret" }),
    );
    expect(
      within(dialog).getByRole("combobox", { name: "Secret" }).textContent,
    ).toContain(customHeaderSecret.name);
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "My GitHub gateway");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(patchBody).toMatchObject({ name: "My GitHub gateway" }),
    );
    expect(patchBody).not.toHaveProperty("pat");
    expect(patchBody).not.toHaveProperty("patSecretId");
    expect(patchBody).not.toHaveProperty("customHeaders");
    expect(response().credentials.customHeaders).toEqual({
      present: true,
      secretId: "custom-header-secret",
    });
    expect(
      await screen.findByRole("button", { name: "Remove My GitHub gateway" }),
    ).toBeTruthy();
  });

  it.each([
    { credential: "pasted PAT", enabled: true },
    { credential: "pasted PAT", enabled: false },
    { credential: "existing PAT secret", enabled: true },
    { credential: "existing PAT secret", enabled: false },
  ])(
    "writes a Square $credential before enabling it; the token remains when enable is refused",
    async ({ credential, enabled }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "square",
      );
      if (entry === undefined)
        throw new Error("Square is missing from the catalogue.");
      const serverId = "srv-square";
      const storedSecretId =
        credential === "pasted PAT"
          ? "square-stored-pat"
          : "square-existing-pat";
      let declaration = declaredServer({
        serverId,
        name: entry.id,
        url: entry.url,
        item: null,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const squareHost = new URL(entry.url).host;
      const eligibleSecret = {
        ...EXTERNAL_MCP_SECRET,
        secretId: "square-existing-pat",
        name: "Square API key",
        destinations: [squareHost],
      };
      const ownedMcpCredential = {
        ...OWNED_MCP_SECRET,
        secretId: "square-owned-mcp-credential",
        name: "MCP_SRV_SQUARE_Token",
        destinations: [squareHost],
      };
      const events: string[] = [];
      const harness = mountTeamPage(poolSource("editor"), {
        ...handlers({ servers: () => [declaration], hostServers: [] }),
        "environment.secrets.list": () => ({
          secrets: [eligibleSecret, ownedMcpCredential],
          removed: [],
        }),
      });
      const currentServer = () =>
        declaration.credential.kind === "oauth"
          ? oauthAuthnServer(declaration, "DISCONNECTED", false)
          : {
              ...authnMcpServer(declaration),
              authType: "PAT" as const,
              updatedAt: 11,
            };
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({ servers: [currentServer()] }),
        }),
      );
      harness.cloudResponses.set(
        "PATCH /api/v3/environments/env-a/mcp-servers/" + serverId,
        () => {
          events.push("credential");
          declaration = {
            ...declaration,
            credential: {
              kind: "secret",
              secretId: storedSecretId,
              secretName:
                credential === "pasted PAT"
                  ? "Square token"
                  : eligibleSecret.name,
              owned: false,
            },
          };
          return {
            status: 200,
            text: JSON.stringify({ server: currentServer() }),
          };
        },
      );
      harness.cloudResponses.set(
        "PUT /api/v3/environments/env-a/items/mcp_server",
        () => {
          events.push("enable");
          if (!enabled)
            return {
              status: 409,
              text: JSON.stringify({ code: "name_taken" }),
            };
          declaration = {
            ...declaration,
            item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
          };
          return { status: 200, text: "{}" };
        },
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("button", { name: "Remove Square" });
      const row = serverRow("Square");
      const fetchStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Add token" }),
      );
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        within(dialog).getByRole("combobox", { name: "Credential" }),
      );
      expect(
        (await screen.findAllByRole("option")).map(
          (option) => option.textContent,
        ),
      ).toEqual(["Secret"]);
      await userEvent.keyboard("{Escape}");
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toHaveProperty("disabled", true);
      await userEvent.click(
        within(dialog).getByRole("combobox", { name: "Secret" }),
      );
      expect(
        (await screen.findAllByRole("option")).map(
          (option) => option.textContent,
        ),
      ).toEqual(["Square API key", "Add a secret"]);
      await userEvent.keyboard("{Escape}");

      if (credential === "pasted PAT") {
        await userEvent.type(
          within(dialog).getByLabelText("Secret value"),
          "square-test-token",
        );
      } else {
        await userEvent.click(
          within(dialog).getByRole("combobox", { name: "Secret" }),
        );
        await userEvent.click(
          await screen.findByRole("option", { name: "Square API key" }),
        );
      }
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toHaveProperty("disabled", false);
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(connectorHandOver).toHaveBeenCalledWith("env-a");

      await waitFor(() => {
        expect(authnWritesSince(harness, fetchStart)).toHaveLength(2);
      });
      expect(events).toEqual(["credential", "enable"]);
      const writes = authnWritesSince(harness, fetchStart);
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        {
          method: "PATCH",
          path: "/api/v3/environments/env-a/mcp-servers/" + serverId,
        },
        { method: "PUT", path: "/api/v3/environments/env-a/items/mcp_server" },
      ]);
      expect(writes[1]?.body).toMatchObject({
        key: entry.id,
        os: null,
        value: {
          mcpServerId: serverId,
          toolToggles: {},
        },
        revision: null,
        upload: null,
      });
      expect(
        harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
      ).toEqual([]);
      const savedRow = serverRow("Square");
      const enabledSwitch = within(savedRow).getByRole("switch", {
        name: "Square",
      });
      if (enabled) {
        expect(enabledSwitch.getAttribute("aria-checked")).toBe("true");
        expect(declaration.item?.key).toBe(entry.id);
      } else {
        expect(enabledSwitch.getAttribute("aria-checked")).toBe("false");
        expect(declaration.item).toBeNull();
        expect(
          await screen.findByText(
            "Token saved. Square is off. Check its token and try turning it on again.",
          ),
        ).toBeTruthy();
      }
      expect(declaration.credential).toMatchObject({
        kind: "secret",
        secretId: storedSecretId,
      });
      expect(
        harness.queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) =>
              query.queryKey.includes(
                "environment.configuration.mcpServers.list",
              ),
          })
          .at(0)?.state.data,
      ).toMatchObject([
        {
          serverId,
          credential: { kind: "secret", secretId: storedSecretId },
          item: enabled ? { key: entry.id } : null,
        },
      ]);
    },
  );

  it("does not enable an existing Square server without a PAT", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "square",
    );
    if (entry === undefined)
      throw new Error("Square is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "srv-square-no-token",
      name: entry.id,
      url: entry.url,
      item: null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "DISCONNECTED", false)],
        }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Square" });
    await userEvent.click(
      within(serverRow("Square")).getByRole("button", { name: "Add token" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    await userEvent.type(within(dialog).getByLabelText("Secret value"), "   ");
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    expect(
      harness.cloudRequests.filter((request) => request.method === "PATCH"),
    ).toHaveLength(0);
  });

  it("opens the custom server form when a fixed OAuth client is unconfigured", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [] }) }),
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const githubRow = (await screen.findAllByRole("listitem")).find((row) =>
      row.textContent.includes(entry.name),
    );
    if (githubRow === undefined)
      throw new Error("GitHub catalogue row was not rendered.");
    fireEvent.click(within(githubRow).getByRole("button", { name: "Connect" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toHaveProperty(
      "value",
      entry.name,
    );
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps Add custom connected to the existing HTTP and command form", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [] }) }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Add custom" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
    expect(within(dialog).getByLabelText("Web address")).toBeTruthy();
    await userEvent.click(within(dialog).getByLabelText("Server type"));
    await userEvent.click(screen.getByRole("option", { name: "Command" }));
    expect(within(dialog).getByLabelText("Command")).toBeTruthy();
    expect(
      within(dialog).getByLabelText("Arguments, one per line"),
    ).toBeTruthy();
  });
});
