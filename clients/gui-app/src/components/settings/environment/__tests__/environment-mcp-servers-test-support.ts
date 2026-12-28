import "../../../../../__tests__/test-browser-apis";
import { createElement } from "react";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, expect, vi } from "vitest";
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
import type { HostRpcRegistry } from "@/lib/host";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  hostMcpServer,
  providerState,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  setTeamEnvironmentCloudOverride,
  resetTeamPageHarness,
  windowHostScopeMock,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const openConnectorAuthorization = vi.hoisted(() => vi.fn());
const connectorHandOver = vi.hoisted(() =>
  vi.fn((_environmentId: string) => Promise.resolve()),
);
// The viewer the team harness signs in as (`TEAM_TEST_VIEWER`).
const connectorViewer = vi.hoisted(() => ({ id: "team-test-user" }));

// The tool-read spinner is decorative (`aria-hidden`), so it gets a test id here.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () =>
    createElement("span", { "data-testid": "muted-agent-spinner" }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useOptionalHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
// The ambient host binding is what the viewing-host binding re-provides.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useOptionalHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => connectorViewer.id,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  }),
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
    useHandOverAwaitingBoth: () => connectorHandOver,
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
  /** The server a forced discovery gives back. */
  readonly discoverServer?: (
    name: string,
  ) => ProviderMcpServer | Promise<ProviderMcpServer>;
  /** A host whose native provider response predates the MCP list. */
  readonly legacyNoNativeMcp?: boolean;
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
    "providers.list": (request) => {
      const native = request.native;
      if (native === null)
        return {
          providers: (options.providers ?? CAPABLE).map((id) =>
            providerState(id, ["global"]),
          ),
          native: null,
        };
      if (native.kind === "mcpDiscover") {
        const discovered =
          options.discoverServer?.(native.serverName) ??
          options.hostServers.find(({ name }) => name === native.serverName) ??
          hostMcpServer(native.serverName, []);
        return Promise.resolve(discovered).then((server) => ({
          providers: [],
          native: {
            ok: true as const,
            kind: "mcpDiscover" as const,
            server,
          },
        }));
      }
      if (options.legacyNoNativeMcp) return { providers: [], native: null };
      return {
        providers: [],
        native: {
          ok: true as const,
          kind: "mcp" as const,
          servers: [
            ...(options.hostServersByProvider?.[native.providerId] ??
              options.hostServers),
          ],
        },
      };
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

export {
  connectorViewer,
  openConnectorAuthorization,
  connectorHandOver,
  redialRemoteSessionsFor,
  CAPABLE,
  ALL_METHODS,
  SWITCH_FAILURE_CASES,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
  refuseNextMcpItemPut,
  offFor,
  serverRow,
  openServerCard,
  expectAddBesideConnectedServers,
  openDetailsLine,
  openRemoveForGithub,
};
