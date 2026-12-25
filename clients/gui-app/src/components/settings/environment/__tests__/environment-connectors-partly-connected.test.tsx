import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  mountConnectorReturns,
  WIRE_LAUNCH_NONCE,
  type ConnectorReturnWire,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  isTile,
  listedConnectors,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";

/** What a partly connected row offers, with no server of its own in the list. */
const PARTLY_ACTIONS = ["Reconnect", "Disconnect"];
/** And with one, whose tools its "⋯" also holds. */
const PARTLY_SERVER_ACTIONS = ["Reconnect", "Tools", "Disconnect"];
const TOOLS_STAMP = {
  serverId: SELECTED_TOOLS_SERVER_ID,
  updatedAt: "2026-12-12T08:30:00.000Z",
};

/** What the server list holds for the service's tools server. */
type ServerState =
  | "signed_in"
  | "pasted_token"
  | "signed_out"
  | "sign_in_no_longer_valid"
  | "absent";

/** The bots' part: off, or one install in the state the part is in. */
type EventsState =
  | { readonly status: "disconnected"; readonly install: false }
  | {
      readonly status: "connected" | "awaiting_approval" | "disconnected";
      readonly install: true;
      readonly statusReason: string | null;
    };

interface ServiceState {
  readonly catalogueId: string;
  readonly tools: "connected" | "disconnected";
  readonly server: ServerState;
  readonly events: EventsState;
}

const NEVER_APPROVED: EventsState = { status: "disconnected", install: false };
const APPROVED: EventsState = {
  status: "connected",
  install: true,
  statusReason: null,
};
const WAITING: EventsState = {
  status: "awaiting_approval",
  install: true,
  statusReason: null,
};

function providerOf(catalogueId: string): string {
  return catalogueId === "atlassian" ? "jira" : catalogueId;
}

function summaryOf(
  state: ServiceState,
  serverId: string | null,
): EnvironmentConnectorSummary {
  const { events } = state;
  if (state.tools === "connected" && serverId === null)
    throw new Error("Connected tools name their server.");
  return {
    catalogueId: state.catalogueId,
    tools:
      state.tools === "connected" && serverId !== null
        ? { status: "connected", serverId }
        : { status: "disconnected", serverId },
    events: {
      status: events.status,
      installs: events.install
        ? [
            {
              id: SLACK_INSTALL_KEY,
              environmentId: "env-a",
              provider: providerOf(state.catalogueId),
              vendorAccountId: "vendor-1",
              vendorAccountLabel: null,
              botAddress: null,
              status: events.status,
              statusReason: events.statusReason,
            },
          ]
        : [],
    },
    actionSnapshot: {
      tools: serverId === null ? null : TOOLS_STAMP,
      install: events.install
        ? {
            installKey: SLACK_INSTALL_KEY,
            ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
            credentialRevision: 1,
          }
        : null,
    },
  };
}

function listedServer(
  declaration: EnvironmentMcpServerDeclaration,
  server: Exclude<ServerState, "absent">,
) {
  if (server === "signed_in") return connectedOAuthAuthnServer(declaration);
  if (server === "sign_in_no_longer_valid")
    return {
      ...connectedOAuthAuthnServer(declaration),
      status: "DISCONNECTED",
    };
  const started = startedOAuthAuthnServer(declaration);
  if (server === "signed_out") return started;
  return {
    ...started,
    status: "CONNECTED",
    authType: "PAT" as const,
    credentials: {
      ...started.credentials,
      pat: { present: true, secretId: null },
    },
  };
}

interface MountedService {
  /** What its row offers while it is partly connected. */
  readonly offered: readonly string[];
  readonly harness: TeamPageHarness;
  readonly name: string;
  /** What its Disconnect is called. */
  readonly ends: string;
  /** What its question is called. */
  readonly asks: string;
  readonly wire: ConnectorReturnWire;
  readonly runtime: ConnectorRuntimeFixture;
}

/** One service on the page; a tools sign-in with no server makes one first. */
async function mountService(state: ServiceState): Promise<MountedService> {
  const entry = catalogueEntryById(state.catalogueId);
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    entry.id,
    entry.url,
    // A signed-in server with no item is switched off.
    { key: entry.id, revision: 1, toolToggles: {}, offFor: [] },
  );
  let server = state.server;
  const harness = mountEnvPage({
    servers: () => (server === "absent" ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: server === "absent" ? [] : [listedServer(declaration, server)],
    }),
    services: () => ({
      connectors: [
        summaryOf(state, server === "absent" ? null : SELECTED_TOOLS_SERVER_ID),
      ],
    }),
  });
  harness.cloudResponses.set(`POST ${MCP_SERVERS_PATH}`, () => {
    server = "signed_out";
    return {
      status: 200,
      text: JSON.stringify({ server: listedServer(declaration, server) }),
    };
  });
  const returns = await mountConnectorReturns(harness, {});
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
  // A sign-in never finished, beside bots not yet approved, is part of the
  // service's own row, which has no server to list tools of.
  const folded = state.server === "signed_out" && state.events === WAITING;
  const offered =
    state.server === "absent" || folded
      ? PARTLY_ACTIONS
      : PARTLY_SERVER_ACTIONS;
  // Linear's Disconnect names the team, and so does its question.
  const linear = state.catalogueId === "linear";
  const ends = linear ? "Disconnect for Acme" : "Disconnect";
  return {
    harness,
    name: entry.name,
    ends,
    asks: linear ? "Disconnect Linear for Acme?" : `Disconnect ${entry.name}?`,
    offered: offered.map((action) => (action === "Disconnect" ? ends : action)),
    ...returns,
  };
}

async function partlyRow({
  name,
  offered,
}: MountedService): Promise<HTMLElement> {
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed(name))).toEqual(offered),
  );
  return connectorNamed(name);
}

function cloudWrites(harness: TeamPageHarness, start: number): string[] {
  return authnWritesSince(harness, start).map(
    ({ method, path }) =>
      `${method} ${path.replace("/api/v3/environments/env-a/", "")}`,
  );
}

/** Opens the Disconnect question, sees that nothing was sent, and closes it. */
async function expectDisconnectAsks(mounted: MountedService): Promise<void> {
  const { harness, name, ends, asks } = mounted;
  await settled(harness);
  const start = harness.cloudRequests.length;
  await press(name, ends);
  const question = within(await screen.findByRole("dialog", { name: asks }));
  await settled(harness);
  expect(cloudWrites(harness, start)).toEqual([]);
  fireEvent.click(question.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

/** Presses Reconnect and answers what it sent, up to the browser opening. */
async function reconnect(
  mounted: MountedService,
): Promise<{ readonly writes: string[]; readonly part: unknown }> {
  const { harness, name, runtime, wire } = mounted;
  const start = harness.cloudRequests.length;
  await press(name, "Reconnect");
  await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
  await settled(harness);
  return {
    writes: cloudWrites(harness, start),
    part: wire.prepares().at(0)?.body.selection,
  };
}

function signIn(provider: string): string[] {
  return [
    `POST connector-returns/${provider}/prepare`,
    `POST connector-returns/${provider}/start`,
  ];
}

describe("a partly connected service", () => {
  it.each([
    {
      cause: "Connect stopped before the bots' approval",
      catalogueId: "atlassian",
      tools: "connected",
      server: "signed_in",
      events: NEVER_APPROVED,
      part: "events",
      writes: signIn("jira"),
    },
    {
      cause: "the bots' approval is still pending",
      catalogueId: "pagerduty",
      tools: "connected",
      server: "signed_in",
      events: WAITING,
      part: "events",
      writes: signIn("pagerduty"),
    },
    {
      cause: "Sentry's approval is still pending and its tools are signed in",
      catalogueId: "sentry",
      tools: "connected",
      server: "signed_in",
      events: WAITING,
      part: "events",
      writes: signIn("sentry"),
    },
    {
      cause: "Sentry's approval is still pending and its tools are signed out",
      catalogueId: "sentry",
      tools: "disconnected",
      server: "signed_out",
      events: WAITING,
      part: "tools",
      writes: signIn("mcp"),
    },
    {
      cause: "it was connected before the approval covered tools",
      catalogueId: "linear",
      tools: "disconnected",
      server: "absent",
      events: APPROVED,
      part: "tools",
      writes: ["POST mcp-servers", ...signIn("mcp")],
    },
    {
      cause: "the tools' sign-in stopped",
      catalogueId: "gitlab",
      tools: "disconnected",
      server: "signed_out",
      events: APPROVED,
      part: "tools",
      writes: signIn("mcp"),
    },
    {
      cause: "the vendor refused to renew the tools",
      catalogueId: "pagerduty",
      tools: "disconnected",
      server: "sign_in_no_longer_valid",
      events: APPROVED,
      part: "tools",
      writes: signIn("mcp"),
    },
    {
      // Slack approves tools and bots together.
      cause: "only Slack's tools were ended",
      catalogueId: "slack",
      tools: "disconnected",
      server: "signed_out",
      events: APPROVED,
      part: "combined",
      writes: signIn("slack"),
    },
    {
      cause: "a new tools sign-in never finished",
      catalogueId: "atlassian",
      tools: "disconnected",
      server: "signed_out",
      events: APPROVED,
      part: "tools",
      writes: signIn("mcp"),
    },
  ] as const)(
    "asks before Disconnect, and Reconnect signs in what $catalogueId lacks when $cause",
    async (state) => {
      const mounted = await mountService(state);
      const row = await partlyRow(mounted);
      expect(isTile(row)).toBe(false);

      await expectDisconnectAsks(mounted);
      const sent = await reconnect(mounted);

      expect(sent.writes).toEqual(state.writes);
      expect(sent.part).toMatchObject({ part: state.part });
    },
  );

  it("asks the Remove question for tools signed in with a pasted token, and reconnects only the bots", async () => {
    const mounted = await mountService({
      catalogueId: "gitlab",
      tools: "connected",
      server: "pasted_token",
      events: NEVER_APPROVED,
    });
    const { harness, name } = mounted;
    const row = await partlyRow(mounted);
    expect(isTile(row)).toBe(false);
    const sent = await reconnect(mounted);
    expect(sent.writes).toEqual(signIn("gitlab"));
    expect(sent.part).toMatchObject({ part: "events" });
    await press(name, "Cancel");
    await partlyRow(mounted);
    await settled(harness);
    const start = harness.cloudRequests.length;

    await press(name, "Disconnect");
    await screen.findByRole("dialog", { name: `Disconnect ${name}?` });
    expect(cloudWrites(harness, start)).toEqual([]);
    confirmDisconnect();

    // Removing the server is what ends a pasted token; a service's
    // disconnect would leave it.
    await waitFor(() =>
      expect(cloudWrites(harness, start)).toEqual([
        `DELETE mcp-servers/${SELECTED_TOOLS_SERVER_ID}`,
      ]),
    );
  });

  // Cancelling a bots' Reconnect erases the old install's reason on the server.
  it.each([
    { reason: "refresh_refused" },
    { reason: "app_removed" },
    { reason: null },
  ])(
    "reads the same with a stored reason of $reason for its bots being off",
    async ({ reason }) => {
      const mounted = await mountService({
        catalogueId: "sentry",
        tools: "connected",
        server: "signed_in",
        events: {
          status: "disconnected",
          install: true,
          statusReason: reason,
        },
      });
      const row = await partlyRow(mounted);
      await settled(mounted.harness);
      expect({
        rows: listedConnectors().rows,
        text: row.textContent,
        buttons: offeredBy(row),
      }).toEqual({
        rows: ["Sentry"],
        text: "SentrySetup not finishedReconnect",
        buttons: PARTLY_SERVER_ACTIONS,
      });

      await expectDisconnectAsks(mounted);
      const sent = await reconnect(mounted);

      expect(sent.writes).toEqual(signIn("sentry"));
      expect(sent.part).toMatchObject({ part: "events" });
    },
  );

  // GitLab's and a team's Linear tools sign in with the connector's own token,
  // so a refused renewal takes both parts.
  it.each(["gitlab", "linear"])(
    "is not one once %s's refused renewal has taken both parts",
    async (catalogueId) => {
      const { harness, name } = await mountService({
        catalogueId,
        tools: "disconnected",
        server: "signed_out",
        events: {
          status: "disconnected",
          install: true,
          statusReason: "refresh_refused",
        },
      });

      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(name))).toEqual(["Connect"]),
      );
      await settled(harness);
      expect(isTile(connectorNamed(name))).toBe(true);
    },
  );
});
