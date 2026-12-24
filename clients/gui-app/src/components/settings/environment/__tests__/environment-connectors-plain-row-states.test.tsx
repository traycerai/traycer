import { declaredServer } from "./mcp-skills-test-support";
import {
  authnWritesSince,
  oauthAuthnServer,
  openConnectorAuthorization,
} from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { SPINNER } from "./environment-connectors-github-test-support";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  TOOLS_ACTION_SNAPSHOT,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  poolSource,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  CUSTOM_NAME,
  answerWith,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  defaultSlackDisconnectedService,
  expectPlainConnectRow,
  expectWaitingRow,
  headingOver,
  itemsNamed,
  mountEnvPage,
  press,
  requireSingleItem,
  rowActions,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
  MOVED_AT,
  SERVICES_READ,
  rereadServices,
} from "./environment-connectors-plain-row-support";

/** Answers one bot for the named provider's install. */
class OneBotUsageClient implements BotConnectorSettingsClient {
  private readonly provider: "slack" | "gitlab";

  constructor(provider: "slack" | "gitlab") {
    this.provider = provider;
  }

  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list")
      return Promise.resolve({ kind: "not_found" });
    const usage: ConnectorUsageResponse = {
      environmentId: "env-a",
      installs: [
        {
          provider: this.provider,
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
          complete: true,
          total: 1,
          bots: [
            {
              taskId: "slack-task",
              botOwnerKey: "slack-owner",
              botChatId: "slack-chat",
              title: "Slack bot",
            },
          ],
        },
      ],
    };
    return Promise.resolve({ kind: "ok", answer: { op: "usage.list", usage } });
  }
}

const ITEMS_PATH = "/api/v3/environments/env-a/items/mcp_server";
const SLACK_DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/slack/disconnect`;

/** A server signed in with a pasted token: no browser sign-in to end. */
function pastedTokenServer(declaration: EnvironmentMcpServerDeclaration) {
  return {
    ...startedOAuthAuthnServer(declaration),
    status: "CONNECTED",
    authType: "PAT" as const,
    credentials: {
      pat: { present: true, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  };
}

function noSignInServer(declaration: EnvironmentMcpServerDeclaration) {
  return {
    ...startedOAuthAuthnServer(declaration),
    status: "CONNECTED",
    authType: "NO_AUTH" as const,
  };
}

/** A service whose tools server is `serverId`, with its read stamp. */
function connectedToolsService(catalogueId: string, serverId: string) {
  return {
    catalogueId,
    tools: { status: "connected", serverId },
    events: null,
    actionSnapshot: {
      tools: { serverId, updatedAt: "2026-12-12T08:30:00.000Z" },
      install: null,
    },
  };
}

const PAGERDUTY_DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/pagerduty/disconnect`;
const DISCORD_DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/discord/disconnect`;
const EVENTS_INSTALL_KEY = "55555555-5555-4555-8555-555555555555";

/** A service with events connected through one install of its own. */
function connectedEvents(
  provider: "pagerduty" | "discord" | "teams",
): Pick<EnvironmentConnectorSummary, "events" | "actionSnapshot"> {
  return {
    events: {
      status: "connected",
      installs: [
        {
          id: EVENTS_INSTALL_KEY,
          environmentId: "env-a",
          provider,
          vendorAccountId: "vendor-1",
          vendorAccountLabel: null,
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: EVENTS_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        credentialRevision: 1,
      },
    },
  };
}

/** A catalogue service with nothing connected and no server. */
function disconnectedService(catalogueId: string): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools: { status: "disconnected", serverId: null },
    events: null,
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
}

/** A service holding one saved server, until removing that server answers. */
function mountRemovableService(options: {
  readonly id: string;
  readonly server: (declaration: EnvironmentMcpServerDeclaration) => unknown;
  readonly events: unknown;
  readonly answered: Promise<void>;
}) {
  const entry = catalogueEntryById(options.id);
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    options.id,
    entry.url,
    { key: options.id, revision: 1, toolToggles: {}, offFor: [] },
  );
  const service = {
    ...connectedToolsService(options.id, SELECTED_TOOLS_SERVER_ID),
    events: options.events,
  };
  let removed = false;
  const harness = mountEnvPage({
    servers: () => (removed ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: removed ? [] : [options.server(declaration)],
    }),
    services: () => ({
      connectors: [removed ? disconnectedService(options.id) : service],
    }),
  });
  const serverPath = `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`;
  harness.cloudResponses.set(`DELETE ${serverPath}`, async () => {
    await options.answered;
    removed = true;
    return { status: 200, text: JSON.stringify({ deleted: true }) };
  });
  return { harness, service, serverPath };
}

/** PagerDuty with connected events and a pasted token, until the whole service is disconnected. */
function mountPastedPagerDuty(options: {
  readonly serverName: string;
  /** Whether the row names the tools server, or only its action stamp does. */
  readonly toolsNamed: boolean;
  readonly answered: Promise<void>;
}) {
  const entry = catalogueEntryById("pagerduty");
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    options.serverName,
    entry.url,
    { key: options.serverName, revision: 1, toolToggles: {}, offFor: [] },
  );
  const stamped = connectedToolsService("pagerduty", SELECTED_TOOLS_SERVER_ID);
  const { events, actionSnapshot } = connectedEvents("pagerduty");
  const service = {
    catalogueId: "pagerduty",
    tools: options.toolsNamed ? stamped.tools : null,
    events,
    actionSnapshot: {
      tools: stamped.actionSnapshot.tools,
      install: actionSnapshot.install,
    },
  };
  let disconnected = false;
  const harness = mountEnvPage({
    servers: () => (disconnected ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: disconnected ? [] : [pastedTokenServer(declaration)],
    }),
    services: () => ({
      connectors: [disconnected ? disconnectedService("pagerduty") : service],
    }),
  });
  harness.cloudResponses.set(`POST ${PAGERDUTY_DISCONNECT_PATH}`, async () => {
    await options.answered;
    disconnected = true;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  return { harness, service };
}

/** Slack's tools and events, or Notion's tools alone, signed in through the browser. */
function mountBrowserSignIn(id: "slack" | "notion", answered: Promise<void>) {
  const entry = catalogueEntryById(id);
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    id,
    entry.url,
    { key: id, revision: 1, toolToggles: {}, offFor: [] },
  );
  const connectedService =
    id === "slack"
      ? {
          ...slackServiceRow(SELECTED_TOOLS_SERVER_ID, true),
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
        }
      : connectedToolsService(id, SELECTED_TOOLS_SERVER_ID);
  let disconnected = false;
  const harness = mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        disconnected
          ? startedOAuthAuthnServer(declaration)
          : connectedOAuthAuthnServer(declaration),
      ],
    }),
    services: () => ({
      connectors: [
        disconnected
          ? {
              ...connectedService,
              tools: {
                status: "disconnected",
                serverId: SELECTED_TOOLS_SERVER_ID,
              },
              events:
                id === "slack"
                  ? { status: "disconnected", installs: [] }
                  : null,
              actionSnapshot: TOOLS_ACTION_SNAPSHOT,
            }
          : connectedService,
      ],
    }),
  });
  const route =
    id === "slack"
      ? SLACK_DISCONNECT_PATH
      : `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}/disconnect`;
  harness.cloudResponses.set(`POST ${route}`, async () => {
    await answered;
    disconnected = true;
    return {
      status: 200,
      text: JSON.stringify(
        id === "slack"
          ? { status: "disconnected" }
          : { server: startedOAuthAuthnServer(declaration) },
      ),
    };
  });
  return harness;
}

/** Discord, which has events and no tools server. */
function mountDiscord(answered: Promise<void>) {
  let disconnected = false;
  const harness = mountEnvPage({
    servers: () => [],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [] }),
    services: () => ({
      connectors: [
        {
          catalogueId: "discord",
          tools: null,
          ...(disconnected
            ? {
                events: { status: "disconnected", installs: [] },
                actionSnapshot: EMPTY_ACTION_SNAPSHOT,
              }
            : connectedEvents("discord")),
        },
      ],
    }),
  });
  harness.cloudResponses.set(`POST ${DISCORD_DISCONNECT_PATH}`, async () => {
    await answered;
    disconnected = true;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  return harness;
}

/** Presses as a person does, which leaves focus on the button. */
async function clickWhenEnabled(button: HTMLElement): Promise<void> {
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  await userEvent.click(button);
}

function buttonIn(row: string, name: string): HTMLElement {
  return within(requireSingleItem(row)).getByRole("button", { name });
}

const DISCONNECT_PRESSES = [
  {
    disconnect: "a browser-signed-in service",
    row: "Slack",
    mount: (answered: Promise<void>) => mountBrowserSignIn("slack", answered),
  },
  {
    disconnect: "a service's tools alone",
    row: "Notion",
    mount: (answered: Promise<void>) => mountBrowserSignIn("notion", answered),
  },
  {
    disconnect: "an events-only service",
    row: "Discord",
    mount: mountDiscord,
  },
];

/** A signed-in service that is switched off until Turn on answers after `answered`. */
function mountSwitchedOff(options: {
  readonly id: string;
  readonly server: (declaration: EnvironmentMcpServerDeclaration) => unknown;
  readonly events: unknown;
  readonly answered: Promise<void>;
}) {
  const { id } = options;
  const entry = catalogueEntryById(id);
  let declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    id,
    entry.url,
    null,
  );
  const harness = mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [options.server(declaration)] }),
    services: () => ({
      connectors: [
        {
          ...connectedToolsService(id, SELECTED_TOOLS_SERVER_ID),
          events: options.events,
        },
      ],
    }),
  });
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, async () => {
    await options.answered;
    declaration = serverDeclaration(SELECTED_TOOLS_SERVER_ID, id, entry.url, {
      key: id,
      revision: 1,
      toolToggles: {},
      offFor: [],
    });
    return {
      status: 200,
      text: JSON.stringify({ item: null, replayed: false, revision: 1 }),
    };
  });
  return harness;
}

/** A hand-added server with a pasted token, until it is removed. */
function mountHandAdded() {
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    CUSTOM_NAME,
    "https://tools.example.com/mcp",
    null,
  );
  let removed = false;
  const harness = mountEnvPage({
    servers: () => (removed ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: removed ? [] : [pastedTokenServer(declaration)],
    }),
    services: () => ({ connectors: [] }),
  });
  harness.cloudResponses.set(
    `DELETE ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`,
    () => {
      removed = true;
      return { status: 200, text: JSON.stringify({ deleted: true }) };
    },
  );
  return harness;
}

const FOUR_SERVICES = ["Slack", "Notion", "Discord", "Teams"];

/** Slack and Notion signed in through the browser, Discord and Teams on events alone. */
function mountFourServices(answered: Promise<void>) {
  const notionId = "11111111-1111-4111-8111-111111111111";
  const item = (key: string) => ({
    key,
    revision: 1,
    toolToggles: {},
    offFor: [],
  });
  const slack = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "slack",
    catalogueEntryById("slack").url,
    item("slack"),
  );
  const notion = serverDeclaration(
    notionId,
    "notion",
    catalogueEntryById("notion").url,
    item("notion"),
  );
  const harness = mountEnvPage({
    servers: () => [slack, notion],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        connectedOAuthAuthnServer(slack),
        connectedOAuthAuthnServer(notion),
      ],
    }),
    services: () => ({
      connectors: [
        {
          ...slackServiceRow(SELECTED_TOOLS_SERVER_ID, true),
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
        },
        connectedToolsService("notion", notionId),
        { catalogueId: "discord", tools: null, ...connectedEvents("discord") },
        { catalogueId: "teams", tools: null, ...connectedEvents("teams") },
      ],
    }),
  });
  for (const [route, body] of [
    [SLACK_DISCONNECT_PATH, { status: "disconnected" }],
    [DISCORD_DISCONNECT_PATH, { status: "disconnected" }],
    [
      `${MCP_SERVERS_PATH}/${notionId}/disconnect`,
      { server: connectedOAuthAuthnServer(notion) },
    ],
  ] as const)
    harness.cloudResponses.set(`POST ${route}`, async () => {
      await answered;
      return { status: 200, text: JSON.stringify(body) };
    });
  return harness;
}

/** A button's label, whether it takes a press, and whether it shows progress. */
function progressOf(button: HTMLElement) {
  return {
    label: button.textContent,
    disabled: button.hasAttribute("disabled"),
    spinner: button.querySelector(SPINNER) !== null,
  };
}

describe("Plain row for disconnected, lapsed, guard, and lookup states", () => {
  it.each([
    { id: "slack", label: "Slack" },
    { id: "notion", label: "Notion" },
  ] as const)(
    "shows a plain row with Connect enabled after $label is disconnected by a person",
    async ({ id, label }) => {
      const entry = catalogueEntryById(id);
      const item = { key: id, revision: 2, toolToggles: {}, offFor: [] };
      const declaration = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        id,
        entry.url,
        item,
      );
      let connected = true;

      const harness = mountEnvPage({
        servers: () => [declaration],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({
          servers: [
            connected
              ? connectedOAuthAuthnServer(declaration)
              : startedOAuthAuthnServer(declaration),
          ],
        }),
        services: () => ({
          connectors: [
            id === "slack"
              ? {
                  catalogueId: "slack",
                  tools: {
                    status: connected ? "connected" : "disconnected",
                    serverId: SELECTED_TOOLS_SERVER_ID,
                  },
                  events: connected
                    ? slackServiceRow(SELECTED_TOOLS_SERVER_ID, true).events
                    : { status: "disconnected", installs: [] },
                  actionSnapshot: connected
                    ? slackServiceRow(SELECTED_TOOLS_SERVER_ID, true)
                        .actionSnapshot
                    : TOOLS_ACTION_SNAPSHOT,
                }
              : {
                  catalogueId: "notion",
                  tools: {
                    status: connected ? "connected" : "disconnected",
                    serverId: SELECTED_TOOLS_SERVER_ID,
                  },
                  events: null,
                  actionSnapshot: TOOLS_ACTION_SNAPSHOT,
                },
          ],
        }),
      });
      if (id === "slack") {
        harness.cloudResponses.set(
          `POST ${CONNECTOR_SERVICES_PATH}/slack/disconnect`,
          () => {
            connected = false;
            return {
              status: 200,
              text: JSON.stringify({ status: "disconnected" }),
            };
          },
        );
      } else {
        harness.cloudResponses.set(
          `POST ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}/disconnect`,
          () => {
            connected = false;
            return {
              status: 200,
              text: JSON.stringify({
                server: startedOAuthAuthnServer(declaration),
              }),
            };
          },
        );
      }

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const initial = await waitFor(() => requireSingleItem(label));
      fireEvent.click(
        within(initial).getByRole("button", { name: "Disconnect" }),
      );
      confirmDisconnect();

      await waitFor(() => {
        expectPlainConnectRow(requireSingleItem(label), label);
      });
    },
  );

  it("shows a plain row and starts Connect directly after a provider ends sign-in with a saved item and relay secret", async () => {
    const slack = catalogueEntryById("slack");
    const declaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "slack",
      slack.url,
      { key: "slack", revision: 3, toolToggles: {}, offFor: [] },
    );
    const lapsedServer = {
      ...oauthAuthnServer(declaration, "DISCONNECTED", true),
      credentials: {
        pat: { present: true, secretId: "relay-key" },
        customHeaders: { present: false, secretId: null },
        oauth: { present: true },
      },
    };
    const harness = mountEnvPage({
      servers: () => [declaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [lapsedServer] }),
      services: () => ({
        connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)],
      }),
    });
    const { runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Slack", { exact: true });
    const row = requireSingleItem("Slack");
    expectPlainConnectRow(row, "Slack");

    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expectWaitingRow(requireSingleItem("Slack"), "Slack");
  });

  it.each([
    {
      title: "bot side connected and tools disconnected",
      botConnected: true,
      serverConnected: false,
    },
    {
      title: "tools connected and bot side disconnected",
      botConnected: false,
      serverConnected: true,
    },
    {
      title:
        "tools connected while mcp-servers still reads disconnected and bot side disconnected",
      botConnected: false,
      serverConnected: false,
    },
  ] as const)(
    "offers Reconnect and Disconnect on Slack's listed row under Connected when $title, and Disconnect ends the service",
    async ({ botConnected, serverConnected }) => {
      const slack = catalogueEntryById("slack");
      const declaration = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "slack",
        slack.url,
        { key: "slack", revision: 1, toolToggles: {}, offFor: [] },
      );
      const harness = mountEnvPage({
        servers: () => [declaration],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({
          servers: [
            serverConnected
              ? connectedOAuthAuthnServer(declaration)
              : startedOAuthAuthnServer(declaration),
          ],
        }),
        services: () => ({
          connectors: [
            botConnected
              ? slackServiceRow(SELECTED_TOOLS_SERVER_ID, true)
              : {
                  catalogueId: "slack",
                  tools: {
                    status: "connected",
                    serverId: SELECTED_TOOLS_SERVER_ID,
                  },
                  events: { status: "disconnected", installs: [] },
                  actionSnapshot: TOOLS_ACTION_SNAPSHOT,
                },
          ],
        }),
      });
      harness.cloudResponses.set(`POST ${SLACK_DISCONNECT_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      }));
      const usageClient = new OneBotUsageClient("slack");
      render(
        <BotConnectorSettingsClientContext value={usageClient}>
          <EnvironmentMcpServersPage />
        </BotConnectorSettingsClientContext>,
        { wrapper: harness.Wrapper },
      );

      await waitFor(() =>
        expect(rowActions(requireSingleItem("Slack"))).toEqual([
          "Reconnect",
          "Disconnect",
        ]),
      );
      const row = requireSingleItem("Slack");
      expect(headingOver(row).startsWith("Connected")).toBe(true);
      expect(within(row).queryByRole("switch")).toBeNull();
      if (botConnected) {
        expect(
          await within(row).findByRole("button", { name: "1 bot" }),
        ).toBeTruthy();
      }

      await press("Slack", "Disconnect");
      confirmDisconnect();
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([
        {
          method: "POST",
          path: SLACK_DISCONNECT_PATH,
          body: {
            actionSnapshot: botConnected
              ? slackServiceRow(SELECTED_TOOLS_SERVER_ID, true).actionSnapshot
              : TOOLS_ACTION_SNAPSHOT,
          },
        },
      ]);
    },
  );

  it.each([
    {
      kind: "custom headers",
      credentials: {
        pat: { present: false, secretId: null },
        customHeaders: { present: true, secretId: null },
        oauth: { present: false },
      },
    },
    {
      kind: "its own token without OAuth",
      credentials: {
        pat: { present: true, secretId: null },
        customHeaders: { present: false, secretId: null },
        oauth: { present: false },
      },
    },
  ] as const)(
    "keeps the switch, Remove and status line on a hand-added PAT entry at Linear's address, and gives the catalogue entry with $kind a Disconnect that asks",
    async ({ credentials }) => {
      const linear = catalogueEntryById("linear");
      const handAddedPatId = "660e8400-e29b-41d4-a716-446655440010";
      const ownOAuthId = SELECTED_TOOLS_SERVER_ID;
      const handAdded = serverDeclaration(
        handAddedPatId,
        "Linear PAT",
        linear.url,
        { key: "linear-pat", revision: 1, toolToggles: {}, offFor: [] },
      );
      const ownOAuthEntry = serverDeclaration(
        ownOAuthId,
        "linear",
        linear.url,
        {
          key: "linear",
          revision: 1,
          toolToggles: {},
          offFor: [],
        },
      );
      const harness = mountEnvPage({
        servers: () => [handAdded, ownOAuthEntry],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({
          servers: [
            {
              ...oauthAuthnServer(handAdded, "DISCONNECTED", false),
              authType: "PAT" as const,
              credentials: {
                pat: { present: true, secretId: null },
                customHeaders: { present: false, secretId: null },
                oauth: { present: false },
              },
            },
            {
              ...oauthAuthnServer(ownOAuthEntry, "DISCONNECTED", false),
              credentials,
            },
          ],
        }),
        services: () => ({
          connectors: [
            {
              catalogueId: "linear",
              tools: { status: "disconnected", serverId: ownOAuthId },
              events: null,
              actionSnapshot: TOOLS_ACTION_SNAPSHOT,
            },
          ],
        }),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const patRow = await waitFor(() => requireSingleItem("Linear PAT"));
      const ownOAuthRow = requireSingleItem("Linear");

      expect(within(patRow).getByRole("switch")).toBeTruthy();
      expect(
        within(patRow).getByRole("button", { name: "Remove Linear PAT" }),
      ).toBeTruthy();
      expect(
        await within(patRow).findByText("Enabled · http · all providers"),
      ).toBeTruthy();
      expect(rowActions(ownOAuthRow)).toEqual(["Reconnect", "Disconnect"]);
      expect(headingOver(ownOAuthRow).startsWith("Connected")).toBe(true);
      expect(within(ownOAuthRow).queryByRole("switch")).toBeNull();

      await press("Linear", "Disconnect");
      expect(
        within(await screen.findByRole("dialog")).getByText(
          "Disconnect Linear?",
        ),
      ).toBeTruthy();
      expect(authnWritesSince(harness, 0)).toEqual([]);
    },
  );

  it("shows waiting controls only once when two entries share a catalogue address", async () => {
    const linear = catalogueEntryById("linear");
    const primary = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "linear",
      linear.url,
      null,
    );
    const duplicate = serverDeclaration(
      "22222222-2222-4222-8222-222222222222",
      "linear-dup",
      linear.url,
      { key: "linear-dup", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => [primary, duplicate],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [
          startedOAuthAuthnServer(primary),
          startedOAuthAuthnServer(duplicate),
        ],
      }),
      services: () => ({
        connectors: [
          {
            catalogueId: "linear",
            tools: {
              status: "disconnected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: TOOLS_ACTION_SNAPSHOT,
          },
        ],
      }),
    });
    const { runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const linearRow = await waitFor(() => requireSingleItem("Linear"));
    await waitFor(() =>
      expect(
        within(linearRow).getByRole("button", { name: "Connect" }),
      ).toHaveProperty("disabled", false),
    );

    fireEvent.click(within(linearRow).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    expect(screen.getAllByText(/^Waiting for /u)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    const dupRow = requireSingleItem("linear-dup");
    expect(
      within(dupRow).getByRole("button", { name: "Connect" }),
    ).toBeTruthy();
    expect(within(dupRow).queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it.each([
    {
      botState: "not connected",
      eventsConnected: false,
    },
    { botState: "connected", eventsConnected: true },
  ] as const)(
    "keeps a live attempt filed by entry ID visible on Slack's row when the service later names that entry with its bot $botState, even with a failed service attempt",
    async ({ eventsConnected }) => {
      const slack = catalogueEntryById("slack");
      const firstId = "11111111-1111-4111-8111-111111111111";
      const secondId = "22222222-2222-4222-8222-222222222222";
      const workEntry = serverDeclaration(
        firstId,
        "Work Slack",
        slack.url,
        null,
      );
      const backupEntry = serverDeclaration(
        secondId,
        "slack-dup",
        slack.url,
        null,
      );
      let phase: "empty" | "second" | "first" = "empty";
      let failFirstPrepare = true;
      let serviceReads = 0;

      const harness = mountEnvPage({
        servers: () => (phase === "empty" ? [] : [workEntry, backupEntry]),
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({
          servers:
            phase === "empty"
              ? []
              : [
                  startedOAuthAuthnServer(workEntry),
                  startedOAuthAuthnServer(backupEntry),
                ],
        }),
        services: () => {
          serviceReads += 1;
          let namedId: string | null = null;
          if (phase === "second") namedId = secondId;
          else if (phase === "first") namedId = firstId;
          return {
            connectors: [
              namedId === null
                ? defaultSlackDisconnectedService()
                : slackServiceRow(
                    namedId,
                    phase === "first" && eventsConnected,
                  ),
            ],
          };
        },
      });
      const { wire, runtime } = await mountConnectorReturns(harness, {
        prepare: () => {
          if (failFirstPrepare) {
            failFirstPrepare = false;
            return wireRefusal(409, "revision_conflict", null);
          }
          return null;
        },
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      fireEvent.click(
        within(await waitFor(() => requireSingleItem("Slack"))).getByRole(
          "button",
          { name: "Connect" },
        ),
      );
      expect(
        await screen.findByText("This connector changed. Try again."),
      ).toBeTruthy();

      phase = "second";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      const customRow = await waitFor(() => requireSingleItem("Work Slack"));
      await waitFor(() =>
        expect(
          within(customRow).getByRole("button", { name: "Connect" }),
        ).toHaveProperty("disabled", false),
      );
      fireEvent.click(
        within(customRow).getByRole("button", { name: "Connect" }),
      );
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

      const readsBeforeFirst = serviceReads;
      phase = "first";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      await waitFor(() => {
        expect(serviceReads).toBeGreaterThan(readsBeforeFirst);
        expect(itemsNamed("Work Slack")).toHaveLength(0);
      });

      const targetRow = requireSingleItem("Slack");
      expect(within(targetRow).getByText(/^Waiting for /u)).toBeTruthy();
      expect(
        within(targetRow).getByRole("button", { name: "Enter return code" }),
      ).toBeTruthy();
      expect(
        within(targetRow).getByRole("button", { name: "Cancel" }),
      ).toBeTruthy();
      expect(within(targetRow).queryByRole("alert")).toBeNull();

      fireEvent.click(
        within(targetRow).getByRole("button", { name: "Cancel" }),
      );
      await waitFor(() =>
        expect(
          wire.attemptCalls().filter((call) => call.operation === "cancel"),
        ).toHaveLength(1),
      );
    },
  );

  it("keeps the switch and Remove, with no Disconnect, on listed Square and Context7 entries that hold no sign-in", async () => {
    const square = catalogueEntryById("square");
    const context7 = catalogueEntryById("context7");
    const squareId = "33333333-3333-4333-8333-333333333333";
    const context7Id = "44444444-4444-4444-8444-444444444444";
    const squareEntry = serverDeclaration(
      squareId,
      square.id,
      square.url,
      null,
    );
    const context7Entry = serverDeclaration(
      context7Id,
      context7.id,
      context7.url,
      null,
    );
    const harness = mountEnvPage({
      servers: () => [squareEntry, context7Entry],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [
          startedOAuthAuthnServer(squareEntry),
          startedOAuthAuthnServer(context7Entry),
        ],
      }),
      services: () => ({
        connectors: [
          {
            catalogueId: square.id,
            tools: { status: "disconnected", serverId: squareId },
            events: null,
            actionSnapshot: {
              tools: {
                serverId: squareId,
                updatedAt: "2026-12-12T08:30:00.000Z",
              },
              install: null,
            },
          },
          {
            catalogueId: context7.id,
            tools: { status: "disconnected", serverId: context7Id },
            events: null,
            actionSnapshot: {
              tools: {
                serverId: context7Id,
                updatedAt: "2026-12-12T08:30:00.000Z",
              },
              install: null,
            },
          },
        ],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const squareRow = await waitFor(() => requireSingleItem(square.name));
    const context7Row = requireSingleItem(context7.name);

    expect(within(squareRow).getByRole("switch")).toBeTruthy();
    expect(
      within(squareRow).getByRole("button", { name: `Remove ${square.name}` }),
    ).toBeTruthy();
    expect(
      within(squareRow).getByRole("button", { name: "Add token" }),
    ).toBeTruthy();

    expect(within(context7Row).getByRole("switch")).toBeTruthy();
    expect(
      within(context7Row).getByRole("button", {
        name: `Remove ${context7.name}`,
      }),
    ).toBeTruthy();
    for (const row of [squareRow, context7Row]) {
      expect(
        within(row).queryByRole("button", { name: "Disconnect" }),
      ).toBeNull();
    }
  });

  it("shows a plain row for Notion after cancelling a first Connect, connecting, and disconnecting", async () => {
    const notion = catalogueEntryById("notion");
    const connectedSnapshot = {
      tools: {
        serverId: SELECTED_TOOLS_SERVER_ID,
        updatedAt: "2026-12-12T09:05:00.000Z",
      },
      install: null,
    } as const;
    const disconnectedDeclaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "notion",
      notion.url,
      null,
    );
    const connectedDeclaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "notion",
      notion.url,
      { key: "notion", revision: 1, toolToggles: {}, offFor: [] },
    );
    let created = false;
    let connected = false;

    const harness = mountEnvPage({
      servers: () =>
        !created
          ? []
          : [connected ? connectedDeclaration : disconnectedDeclaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: !created
          ? []
          : [
              connected
                ? connectedOAuthAuthnServer(connectedDeclaration)
                : startedOAuthAuthnServer(disconnectedDeclaration),
            ],
      }),
      services: () => {
        const createdSnapshot = connected
          ? connectedSnapshot
          : TOOLS_ACTION_SNAPSHOT;
        return {
          connectors: [
            {
              catalogueId: "notion",
              tools: {
                status: connected ? "connected" : "disconnected",
                serverId: created ? SELECTED_TOOLS_SERVER_ID : null,
              },
              events: null,
              actionSnapshot: created ? createdSnapshot : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        };
      },
    });
    harness.cloudResponses.set(`POST ${MCP_SERVERS_PATH}`, () => {
      created = true;
      return {
        status: 201,
        text: JSON.stringify({
          server: startedOAuthAuthnServer(disconnectedDeclaration),
        }),
      };
    });
    harness.cloudResponses.set(
      `POST ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}/disconnect`,
      () => {
        connected = false;
        return {
          status: 200,
          text: JSON.stringify({
            server: startedOAuthAuthnServer(disconnectedDeclaration),
          }),
        };
      },
    );

    const { wire, runtime } = await mountConnectorReturns(harness, {
      attempt: (call, operation) => {
        if (operation === "status" && connected) {
          return wireEnvelope(
            call,
            {
              kind: "connected",
              actionSnapshot: connectedSnapshot,
              githubLink: null,
            },
            WIRE_PHASE_ID,
          );
        }
        return null;
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    fireEvent.click(
      within(await waitFor(() => requireSingleItem("Notion"))).getByRole(
        "button",
        { name: "Connect" },
      ),
    );
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    fireEvent.click(
      within(requireSingleItem("Notion")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitFor(() => {
      expectPlainConnectRow(requireSingleItem("Notion"), "Notion");
    });

    fireEvent.click(
      within(requireSingleItem("Notion")).getByRole("button", {
        name: "Connect",
      }),
    );
    await waitFor(() => expect(runtime.opened).toHaveLength(2));

    connected = true;
    act(() => {
      refreshConnectorReturns();
    });
    const connectedRow = await waitFor(() => {
      const row = requireSingleItem("Notion");
      expect(within(row).getByText("Connected", { exact: true })).toBeTruthy();
      return row;
    });
    expect(rowActions(connectedRow)).toEqual(["Disconnect"]);
    expect(within(connectedRow).queryByRole("switch")).toBeNull();

    fireEvent.click(
      within(connectedRow).getByRole("button", { name: "Disconnect" }),
    );
    confirmDisconnect();
    await waitFor(() => {
      expectPlainConnectRow(requireSingleItem("Notion"), "Notion");
    });
  });

  it("keeps an entry connected in mcp-servers as an ordinary connected row while the service list is still behind", async () => {
    const notion = catalogueEntryById("notion");
    const connectedDeclaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "notion",
      notion.url,
      { key: "notion", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => [connectedDeclaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [connectedOAuthAuthnServer(connectedDeclaration)],
      }),
      services: () => ({
        connectors: [
          {
            catalogueId: "notion",
            tools: {
              status: "disconnected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: TOOLS_ACTION_SNAPSHOT,
          },
        ],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => requireSingleItem("Notion"));
    expect(within(row).getByText("Connected", { exact: true })).toBeTruthy();
    expect(rowActions(row)).toEqual(["Disconnect"]);
    expect(within(row).queryByRole("switch")).toBeNull();
  });

  it("shows Not connected without waiting actions for a viewer during an active Connect on a folded Slack entry", async () => {
    const slack = catalogueEntryById("slack");
    const slackEntry = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "slack",
      slack.url,
      null,
    );
    const harness = mountEnvPage({
      servers: () => [slackEntry],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [startedOAuthAuthnServer(slackEntry)],
      }),
      services: () => ({
        connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)],
      }),
    });
    const { runtime } = await mountConnectorReturns(harness, {});

    const view = render(
      <ConfigurationSourceContext.Provider value={poolSource("editor")}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    const editorRow = await waitFor(() => requireSingleItem("Slack"));
    fireEvent.click(within(editorRow).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expectWaitingRow(requireSingleItem("Slack"), "Slack");

    view.rerender(
      <ConfigurationSourceContext.Provider value={poolSource("viewer")}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>,
    );

    const viewerRow = await waitFor(() => {
      const row = requireSingleItem("Slack");
      expect(within(row).getByText("Not connected")).toBeTruthy();
      return row;
    });
    expect(
      within(viewerRow).queryByRole("button", { name: "Cancel" }),
    ).toBeNull();
    expect(
      within(viewerRow).queryByRole("button", { name: "Copy link" }),
    ).toBeNull();
    expect(
      within(viewerRow).queryByRole("button", { name: "Enter return code" }),
    ).toBeNull();
    expect(within(viewerRow).queryByText(/^Waiting for /u)).toBeNull();
  });

  it.each([
    {
      action: "Connect",
      eventsConnected: false,
    },
    { action: "Reconnect", eventsConnected: true },
  ] as const)(
    "clears an earlier failed attempt filed under a folded entry's ID after $action and Cancel",
    async ({ action, eventsConnected }) => {
      const slack = catalogueEntryById("slack");
      const firstId = "11111111-1111-4111-8111-111111111111";
      const secondId = "22222222-2222-4222-8222-222222222222";
      const workEntry = serverDeclaration(
        firstId,
        "Work Slack",
        slack.url,
        null,
      );
      const backupEntry = serverDeclaration(
        secondId,
        "slack-dup",
        slack.url,
        null,
      );
      let phase: "second" | "first" = "second";
      let failFirstPrepare = true;

      const harness = mountEnvPage({
        servers: () =>
          phase === "first" ? [workEntry] : [workEntry, backupEntry],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({
          servers:
            phase === "first"
              ? [startedOAuthAuthnServer(workEntry)]
              : [
                  startedOAuthAuthnServer(workEntry),
                  startedOAuthAuthnServer(backupEntry),
                ],
        }),
        services: () => ({
          connectors: [
            slackServiceRow(
              phase === "first" ? firstId : secondId,
              phase === "first" && eventsConnected,
            ),
          ],
        }),
      });
      const { wire, runtime } = await mountConnectorReturns(harness, {
        prepare: () => {
          if (failFirstPrepare) {
            failFirstPrepare = false;
            return wireRefusal(409, "revision_conflict", null);
          }
          return null;
        },
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const customRow = await waitFor(() => requireSingleItem("Work Slack"));
      await waitFor(() =>
        expect(
          within(customRow).getByRole("button", { name: "Connect" }),
        ).toHaveProperty("disabled", false),
      );
      fireEvent.click(
        within(customRow).getByRole("button", { name: "Connect" }),
      );
      expect(
        await within(customRow).findByText(
          "This connector changed. Try again.",
        ),
      ).toBeTruthy();

      phase = "first";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      const targetRow = await waitFor(() => {
        expect(itemsNamed("Work Slack")).toHaveLength(0);
        return requireSingleItem("Slack");
      });
      if (!eventsConnected) expectPlainConnectRow(targetRow, "Slack");
      else {
        expect(
          within(targetRow).getByRole("button", { name: action }),
        ).toHaveProperty("disabled", false);
      }

      fireEvent.click(within(targetRow).getByRole("button", { name: action }));
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expectWaitingRow(requireSingleItem("Slack"), "Slack");

      fireEvent.click(
        within(requireSingleItem("Slack")).getByRole("button", {
          name: "Cancel",
        }),
      );
      await waitFor(() =>
        expect(
          wire.attemptCalls().filter((call) => call.operation === "cancel"),
        ).toHaveLength(1),
      );
      const settledRow = await waitFor(() => {
        const row = requireSingleItem("Slack");
        expect(
          within(row).getByRole("button", { name: action }),
        ).toHaveProperty("disabled", false);
        return row;
      });
      if (!eventsConnected) expectPlainConnectRow(settledRow, "Slack");
      expect(
        within(settledRow).queryByText("This connector changed. Try again."),
      ).toBeNull();
      expect(within(settledRow).queryByRole("alert")).toBeNull();
      expect(within(settledRow).queryByText(/^Waiting for /u)).toBeNull();
    },
  );

  it("keeps two browser sign-in entries at Slack's address as listed rows without folding either when the service names neither", async () => {
    const slack = catalogueEntryById("slack");
    const firstId = "11111111-1111-4111-8111-111111111111";
    const secondId = "22222222-2222-4222-8222-222222222222";
    const workEntry = serverDeclaration(firstId, "Work Slack", slack.url, null);
    const personalEntry = serverDeclaration(
      secondId,
      "Personal Slack",
      slack.url,
      null,
    );
    const harness = mountEnvPage({
      servers: () => [workEntry, personalEntry],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [
          startedOAuthAuthnServer(workEntry),
          startedOAuthAuthnServer(personalEntry),
        ],
      }),
      services: () => ({
        connectors: [defaultSlackDisconnectedService()],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const workRow = await waitFor(() => requireSingleItem("Work Slack"));
    const personalRow = await waitFor(() =>
      requireSingleItem("Personal Slack"),
    );
    fireEvent.click(within(workRow).getByRole("button", { expanded: false }));
    fireEvent.click(
      within(personalRow).getByRole("button", { expanded: false }),
    );
    expect(
      within(workRow).getByRole("textbox", {
        name: "Endpoint URL for Work Slack",
      }),
    ).toBeTruthy();
    expect(
      within(personalRow).getByRole("textbox", {
        name: "Endpoint URL for Personal Slack",
      }),
    ).toBeTruthy();
    expect(itemsNamed("Work Slack")).toHaveLength(1);
    expect(itemsNamed("Personal Slack")).toHaveLength(1);
    expect(itemsNamed("Slack")).toHaveLength(1);
  });

  it("finds a renamed folded entry by its own name, its address, and the service name as one row", async () => {
    const slack = catalogueEntryById("slack");
    const renamed = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "Workspace Chat",
      slack.url,
      null,
    );
    const harness = mountEnvPage({
      servers: () => [renamed],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [startedOAuthAuthnServer(renamed)],
      }),
      services: () => ({
        connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const search = await screen.findByRole("searchbox", {
      name: "Search connectors",
    });

    for (const term of ["Workspace Chat", slack.url, "Slack"]) {
      fireEvent.change(search, { target: { value: term } });
      await waitFor(() => {
        expect(screen.getAllByRole("listitem")).toHaveLength(1);
        expectPlainConnectRow(requireSingleItem("Slack"), "Slack");
      });
    }
  });

  it("keeps the switch, Remove and status line on a renamed connected service, and does not show it twice when searching", async () => {
    const slack = catalogueEntryById("slack");
    const connectedDeclaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "Team Slack",
      slack.url,
      { key: "team-slack", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => [connectedDeclaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [connectedOAuthAuthnServer(connectedDeclaration)],
      }),
      services: () => ({
        connectors: [
          {
            catalogueId: "slack",
            tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            events: null,
            actionSnapshot: TOOLS_ACTION_SNAPSHOT,
          },
        ],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const search = await screen.findByRole("searchbox", {
      name: "Search connectors",
    });

    const renamed = await waitFor(() => requireSingleItem("Team Slack"));
    expect(
      within(renamed).getByRole("switch", { name: "Team Slack" }),
    ).toBeTruthy();
    expect(
      within(renamed).getByRole("button", { name: "Remove Team Slack" }),
    ).toBeTruthy();
    expect(
      await within(renamed).findByText("Enabled · http · all providers"),
    ).toBeTruthy();

    for (const term of ["Slack", "Team Slack", slack.url]) {
      fireEvent.change(search, { target: { value: term } });
      await waitFor(() => {
        expect(screen.getAllByRole("listitem")).toHaveLength(1);
        const row = requireSingleItem("Team Slack");
        expect(
          within(row).getByText("Connected", { exact: true }),
        ).toBeTruthy();
      });
    }

    fireEvent.change(search, { target: { value: "Productivity" } });
    await waitFor(() => {
      expect(screen.queryAllByRole("listitem")).toEqual([]);
      expect(
        screen.getByText("No connectors match “Productivity”"),
      ).toBeTruthy();
    });
  });
});

describe("Connected catalogue rows", () => {
  it.each([
    {
      signIn: "a browser sign-in",
      id: "notion",
      server: connectedOAuthAuthnServer,
    },
    { signIn: "a pasted token", id: "square", server: pastedTokenServer },
  ])(
    "keeps a switched-off service holding $signIn under Connected, and writes nothing until Turn on",
    async ({ id, server }) => {
      const entry = catalogueEntryById(id);
      const off = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        id,
        entry.url,
        null,
      );
      let declaration = off;
      const harness = mountEnvPage({
        servers: () => [declaration],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({ servers: [server(declaration)] }),
        services: () => ({
          connectors: [connectedToolsService(id, SELECTED_TOOLS_SERVER_ID)],
        }),
      });
      harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
        declaration = serverDeclaration(
          SELECTED_TOOLS_SERVER_ID,
          id,
          entry.url,
          { key: id, revision: 1, toolToggles: {}, offFor: [] },
        );
        return {
          status: 200,
          text: JSON.stringify({ item: null, replayed: false, revision: 1 }),
        };
      });
      const { runtime } = await mountConnectorReturns(harness, {});

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() => {
        const row = requireSingleItem(entry.name);
        expect(headingOver(row).startsWith("Connected")).toBe(true);
        expect(rowActions(row)).toEqual([
          `Turn on ${entry.name}`,
          "Disconnect",
        ]);
      });
      expect(
        within(requireSingleItem(entry.name)).queryByRole("switch"),
      ).toBeNull();
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(entry.name, `Turn on ${entry.name}`);
      await waitFor(() =>
        expect(rowActions(requireSingleItem(entry.name))).toEqual([
          "Disconnect",
        ]),
      );
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([
        {
          method: "PUT",
          path: ITEMS_PATH,
          body: {
            key: id,
            os: null,
            value: {
              mcpServerId: SELECTED_TOOLS_SERVER_ID,
              toolToggles: {},
            },
            revision: null,
            upload: null,
          },
        },
      ]);
      expect(runtime.opened).toEqual([]);
      expect(openConnectorAuthorization).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      holding: "a pasted token",
      id: "square",
      server: pastedTokenServer,
      events: null,
      actions: ["Disconnect"],
    },
    {
      holding: "no sign-in to make",
      id: "context7",
      server: noSignInServer,
      events: null,
      actions: ["Disconnect"],
    },
    {
      holding: "a pasted token and unconnected events",
      id: "linear",
      server: pastedTokenServer,
      events: { status: "disconnected", installs: [] },
      actions: ["Reconnect", "Disconnect"],
    },
  ])(
    "asks before disconnecting $id holding $holding, then removes the server with the row's fence",
    async ({ id, server, events, actions }) => {
      const entry = catalogueEntryById(id);
      const { harness, service, serverPath } = mountRemovableService({
        id,
        server,
        events,
        answered: Promise.resolve(),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() =>
        expect(rowActions(requireSingleItem(entry.name))).toEqual(actions),
      );
      expect(
        headingOver(requireSingleItem(entry.name)).startsWith("Connected"),
      ).toBe(true);
      await press(entry.name, "Disconnect");
      const first = within(await screen.findByRole("dialog"));
      expect(first.getByText(`Disconnect ${entry.name}?`)).toBeTruthy();
      fireEvent.click(first.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(entry.name, "Disconnect");
      const confirm = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: "Disconnect" },
      );
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.click(confirm);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([
        {
          method: "DELETE",
          path: serverPath,
          body: {
            catalogueId: id,
            actionSnapshot: service.actionSnapshot,
          },
        },
      ]);
    },
  );

  it.each([
    {
      failure: "is refused",
      answer: () => ({
        status: 409,
        text: JSON.stringify({ error: "refused", code: "in_use" }),
      }),
    },
    {
      failure: "gets no answer",
      answer: () => {
        throw new Error("offline");
      },
    },
  ])(
    "says it couldn't disconnect and keeps Square's row when removing its server $failure",
    async ({ answer }) => {
      const entry = catalogueEntryById("square");
      const declaration = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "square",
        entry.url,
        { key: "square", revision: 1, toolToggles: {}, offFor: [] },
      );
      const harness = mountEnvPage({
        servers: () => [declaration],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({ servers: [pastedTokenServer(declaration)] }),
        services: () => ({
          connectors: [
            connectedToolsService("square", SELECTED_TOOLS_SERVER_ID),
          ],
        }),
      });
      const serverPath = `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`;
      harness.cloudResponses.set(`DELETE ${serverPath}`, answer);

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() =>
        expect(rowActions(requireSingleItem(entry.name))).toEqual([
          "Disconnect",
        ]),
      );
      await press(entry.name, "Disconnect");
      const confirm = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: "Disconnect" },
      );
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.click(confirm);

      expect(
        await screen.findByText("Couldn't disconnect. Try again."),
      ).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(rowActions(requireSingleItem(entry.name))).toEqual(["Disconnect"]);
    },
  );

  it("offers Reconnect and Disconnect under Connected where Slack's events are connected with no tools server, and Disconnect ends the service", async () => {
    const service = slackServiceRow(null, true);
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({ connectors: [service] }),
    });
    const answer = Promise.withResolvers<void>();
    harness.cloudResponses.set(`POST ${SLACK_DISCONNECT_PATH}`, async () => {
      await answer.promise;
      return {
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(rowActions(requireSingleItem("Slack"))).toEqual([
        "Reconnect",
        "Disconnect",
      ]),
    );
    expect(
      headingOver(requireSingleItem("Slack")).startsWith("Connected"),
    ).toBe(true);
    await press("Slack", "Disconnect");
    confirmDisconnect();
    await waitFor(() =>
      expect(progressOf(buttonIn("Slack", "Disconnect"))).toEqual({
        label: "Disconnect",
        disabled: true,
        spinner: true,
      }),
    );
    expect(progressOf(buttonIn("Slack", "Reconnect")).spinner).toBe(false);
    answer.resolve();
    await settled(harness);

    expect(authnWritesSince(harness, 0)).toEqual([
      {
        method: "POST",
        path: SLACK_DISCONNECT_PATH,
        body: { actionSnapshot: service.actionSnapshot },
      },
    ]);
  });

  it("gives a viewer none of the buttons an editor gets on connected, switched-off and partly connected services, and says which is disabled", async () => {
    const notionId = "11111111-1111-4111-8111-111111111111";
    const squareId = "22222222-2222-4222-8222-222222222222";
    const linearId = "33333333-3333-4333-8333-333333333333";
    const item = (key: string) => ({
      key,
      revision: 1,
      toolToggles: {},
      offFor: [],
    });
    const notion = serverDeclaration(
      notionId,
      "notion",
      catalogueEntryById("notion").url,
      item("notion"),
    );
    const square = serverDeclaration(
      squareId,
      "square",
      catalogueEntryById("square").url,
      null,
    );
    const linear = serverDeclaration(
      linearId,
      "linear",
      catalogueEntryById("linear").url,
      item("linear"),
    );
    const harness = mountEnvPage({
      servers: () => [notion, square, linear],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [
          connectedOAuthAuthnServer(notion),
          pastedTokenServer(square),
          connectedOAuthAuthnServer(linear),
        ],
      }),
      services: () => ({
        connectors: [
          connectedToolsService("notion", notionId),
          connectedToolsService("square", squareId),
          {
            ...connectedToolsService("linear", linearId),
            events: { status: "disconnected", installs: [] },
          },
          slackServiceRow(null, true),
        ],
      }),
    });
    const page = (role: "editor" | "viewer") => (
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    );
    const offered = () =>
      ["Notion", "Square", "Linear", "Slack"].map((name) =>
        rowActions(requireSingleItem(name)),
      );

    const view = render(page("editor"), { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(offered()).toEqual([
        ["Disconnect"],
        ["Turn on Square", "Disconnect"],
        ["Reconnect", "Disconnect"],
        ["Reconnect", "Disconnect"],
      ]),
    );
    for (const name of ["Linear", "Slack"])
      expect(headingOver(requireSingleItem(name)).startsWith("Connected")).toBe(
        true,
      );

    view.rerender(page("viewer"));

    await waitFor(() => expect(offered()).toEqual([[], [], [], []]));
    expect(screen.queryByText("Not connected")).toBeNull();
    expect(screen.getAllByText("Disabled")).toEqual([
      within(requireSingleItem("Square")).getByText("Disabled"),
    ]);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it.each([
    {
      shape: "a server with the service's name",
      serverName: "pagerduty",
      toolsNamed: true,
      row: "PagerDuty",
    },
    {
      shape: "its own renamed server",
      serverName: "team-pager",
      toolsNamed: true,
      row: "team-pager",
    },
    {
      shape: "a server only its stamp names",
      serverName: "team-pager",
      toolsNamed: false,
      row: "PagerDuty",
    },
  ])(
    "asks before disconnecting a service with connected events and a pasted token on $shape",
    async ({ serverName, toolsNamed, row }) => {
      const { harness, service } = mountPastedPagerDuty({
        serverName,
        toolsNamed,
        answered: Promise.resolve(),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await press(row, "Disconnect");
      const first = within(await screen.findByRole("dialog"));
      expect(first.getByText("Disconnect PagerDuty?")).toBeTruthy();
      fireEvent.click(first.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(row, "Disconnect");
      const confirm = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: "Disconnect" },
      );
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.click(confirm);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([
        {
          method: "POST",
          path: PAGERDUTY_DISCONNECT_PATH,
          body: { actionSnapshot: service.actionSnapshot },
        },
      ]);
    },
  );

  it.each([
    {
      signIn: "a browser sign-in",
      id: "notion",
      server: connectedOAuthAuthnServer,
    },
    { signIn: "a pasted token", id: "linear", server: pastedTokenServer },
  ])(
    "says Connected in the row of $id, holding $signIn, only once it is switched on",
    async ({ id, server }) => {
      const { name } = catalogueEntryById(id);
      const harness = mountSwitchedOff({
        id,
        server,
        events: null,
        answered: Promise.resolve(),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() =>
        expect(rowActions(requireSingleItem(name))).toEqual([
          `Turn on ${name}`,
          "Disconnect",
        ]),
      );
      await settled(harness);
      expect(
        within(requireSingleItem(name)).queryByText("Connected"),
      ).toBeNull();

      await press(name, `Turn on ${name}`);

      await waitFor(() =>
        expect(
          within(requireSingleItem(name)).getByText("Connected"),
        ).toBeTruthy(),
      );
    },
  );

  it("sends one write when Turn on is pressed twice before the row redraws", async () => {
    const harness = mountSwitchedOff({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: Promise.resolve(),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(buttonIn("Square", "Turn on Square")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await settled(harness);
    const turnOn = buttonIn("Square", "Turn on Square");

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(turnOn);
        fireEvent.click(turnOn);
        await Promise.resolve();
      });
    });
    await waitFor(() =>
      expect(rowActions(requireSingleItem("Square"))).toEqual(["Disconnect"]),
    );
    await settled(harness);

    expect(
      authnWritesSince(harness, 0).map(({ method, path }) => [method, path]),
    ).toEqual([["PUT", ITEMS_PATH]]);
  });

  it("lists a switched-off service under Connected with no Connect while its events are not connected", async () => {
    const harness = mountSwitchedOff({
      id: "linear",
      server: pastedTokenServer,
      events: { status: "disconnected", installs: [] },
      answered: Promise.resolve(),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      const row = requireSingleItem("Linear");
      expect(headingOver(row).startsWith("Connected")).toBe(true);
      expect(rowActions(row)).toEqual(["Turn on Linear", "Disconnect"]);
    });
    await settled(harness);
    expect(headingOver(requireSingleItem("Linear"))).toMatch(/^Connected/u);
    expect(rowActions(requireSingleItem("Linear"))).toEqual([
      "Turn on Linear",
      "Disconnect",
    ]);
  });

  it("shows progress in Turn on, not in Disconnect, until it answers", async () => {
    const answer = Promise.withResolvers<void>();
    const harness = mountSwitchedOff({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: answer.promise,
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("Square", "Turn on Square");
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

    await waitFor(() =>
      expect(progressOf(buttonIn("Square", "Turn on Square"))).toEqual({
        label: "Turn on",
        disabled: true,
        spinner: true,
      }),
    );
    expect(progressOf(buttonIn("Square", "Disconnect"))).toEqual({
      label: "Disconnect",
      disabled: true,
      spinner: false,
    });
    answer.resolve();
    await settled(harness);
  });

  it.each(["Slack", "Notion", "Discord"])(
    "shows progress in %s's Disconnect alone while the other services' are disabled",
    async (pressed) => {
      const answer = Promise.withResolvers<void>();
      const harness = mountFourServices(answer.promise);
      const disconnects = () =>
        FOUR_SERVICES.map((name) => [
          name,
          progressOf(buttonIn(name, "Disconnect")),
        ]);

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() =>
        expect(
          FOUR_SERVICES.map((name) => rowActions(requireSingleItem(name))),
        ).toEqual(FOUR_SERVICES.map(() => ["Disconnect"])),
      );
      await press(pressed, "Disconnect");
      confirmDisconnect();
      await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

      await waitFor(() =>
        expect(disconnects()).toEqual(
          FOUR_SERVICES.map((name) => [
            name,
            { label: "Disconnect", disabled: true, spinner: name === pressed },
          ]),
        ),
      );
      answer.resolve();
      await settled(harness);
      expect(document.querySelector(SPINNER)).toBeNull();
    },
  );

  it("shows progress in Disconnect while the confirmed removal is in flight", async () => {
    const answer = Promise.withResolvers<void>();
    const { harness } = mountRemovableService({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: answer.promise,
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(rowActions(requireSingleItem("Square"))).toEqual(["Disconnect"]),
    );
    // Held by reference: the open confirm hides the row from role queries.
    const disconnect = buttonIn("Square", "Disconnect");
    await clickWhenEnabled(disconnect);
    await clickWhenEnabled(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Disconnect",
      }),
    );
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

    await waitFor(() =>
      expect(progressOf(disconnect)).toEqual({
        label: "Disconnect",
        disabled: true,
        spinner: true,
      }),
    );
    answer.resolve();
    await settled(harness);
  });

  it("refuses Disconnect and rereads the list while it lacks the server only the stamp names, then asks", async () => {
    const { harness } = mountPastedPagerDuty({
      serverName: "team-pager",
      toolsNamed: false,
      answered: Promise.resolve(),
    });
    const listTheServer = answerWith(harness, `GET ${MCP_SERVERS_PATH}`, {
      status: 200,
      text: JSON.stringify({ servers: [] }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(buttonIn("PagerDuty", "Disconnect")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await settled(harness);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
    listTheServer();
    await press("PagerDuty", "Disconnect");

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toEqual([]);

    await press("PagerDuty", "Disconnect");
    expect(
      within(await screen.findByRole("dialog")).getByText(
        "Disconnect PagerDuty?",
      ),
    ).toBeTruthy();
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it.each(DISCONNECT_PRESSES)(
    "sends one request when the question's Disconnect for $disconnect is pressed twice before it redraws",
    async ({ row, mount }) => {
      const harness = mount(Promise.resolve());

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() =>
        expect(buttonIn(row, "Disconnect")).toHaveProperty("disabled", false),
      );
      await settled(harness);
      await press(row, "Disconnect");
      const confirm = within(screen.getByRole("dialog")).getByRole("button", {
        name: "Disconnect",
      });

      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(confirm);
          fireEvent.click(confirm);
          await Promise.resolve();
        });
      });
      await waitFor(() =>
        expect(rowActions(requireSingleItem(row))).toEqual(["Connect"]),
      );
      await settled(harness);

      expect(authnWritesSince(harness, 0).map(({ method }) => method)).toEqual([
        "POST",
      ]);
    },
  );

  it("rereads the services when its stamp names a removed server, then disconnects with the fresh stamp", async () => {
    const stale = connectedEvents("pagerduty");
    const fresh = stale.actionSnapshot;
    let removedElsewhere = false;
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({
        connectors: [
          {
            catalogueId: "pagerduty",
            tools: null,
            events: stale.events,
            actionSnapshot: removedElsewhere
              ? fresh
              : {
                  tools: connectedToolsService(
                    "pagerduty",
                    SELECTED_TOOLS_SERVER_ID,
                  ).actionSnapshot.tools,
                  install: fresh.install,
                },
          },
        ],
      }),
    });
    harness.cloudResponses.set(`POST ${PAGERDUTY_DISCONNECT_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ status: "disconnected" }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(buttonIn("PagerDuty", "Disconnect")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await settled(harness);
    removedElsewhere = true;
    await press("PagerDuty", "Disconnect");

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);

    await press("PagerDuty", "Disconnect");
    confirmDisconnect();
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));
    await settled(harness);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toEqual([
      {
        method: "POST",
        path: PAGERDUTY_DISCONNECT_PATH,
        body: { actionSnapshot: fresh },
      },
    ]);
  });

  it.each([
    {
      confirm: "Disconnect",
      row: "Square",
      opens: "Disconnect",
      mount: () =>
        mountRemovableService({
          id: "square",
          server: pastedTokenServer,
          events: null,
          answered: Promise.resolve(),
        }).harness,
    },
    {
      confirm: "Remove server",
      row: CUSTOM_NAME,
      opens: `Remove ${CUSTOM_NAME}`,
      mount: mountHandAdded,
    },
  ])(
    "sends one DELETE when $confirm on $row's confirm is pressed twice before it redraws",
    async ({ confirm, row, opens, mount }) => {
      const harness = mount();

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await press(row, opens);
      const button = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: confirm },
      );
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      await settled(harness);

      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(button);
          fireEvent.click(button);
          await Promise.resolve();
        });
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);

      expect(
        authnWritesSince(harness, 0).map(({ method, path }) => [method, path]),
      ).toEqual([
        ["DELETE", `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`],
      ]);
    },
  );
});

/** A connector added by hand, signed in through the browser or holding only a leftover sign-in. */
function mountHandAddedOAuth(signIn: "connected" | "leftover") {
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    CUSTOM_NAME,
    "https://tools.example.com/mcp",
    null,
  );
  const signedOut = startedOAuthAuthnServer(declaration);
  let disconnected = false;
  const before =
    signIn === "connected"
      ? connectedOAuthAuthnServer(declaration)
      : {
          ...signedOut,
          credentials: { ...signedOut.credentials, oauth: { present: true } },
        };
  const harness = mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [disconnected ? signedOut : before] }),
    services: () => ({ connectors: [] }),
  });
  harness.cloudResponses.set(
    `POST ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}/disconnect`,
    () => {
      disconnected = true;
      return { status: 200, text: JSON.stringify({ server: signedOut }) };
    },
  );
  return harness;
}

const ASKED_PRESSES = [
  {
    disconnect: "an events-only service",
    row: "Discord",
    named: "Discord",
    mount: () => mountDiscord(Promise.resolve()),
  },
  {
    disconnect: "a browser-signed-in service's server",
    row: "Slack",
    named: "Slack",
    mount: () => mountBrowserSignIn("slack", Promise.resolve()),
  },
  {
    disconnect: "a tools-only service's server",
    row: "Notion",
    named: "Notion",
    mount: () => mountBrowserSignIn("notion", Promise.resolve()),
  },
  {
    disconnect: "a connector added by hand",
    row: CUSTOM_NAME,
    named: CUSTOM_NAME,
    mount: () => mountHandAddedOAuth("connected"),
  },
];

async function renderReady(harness: TeamPageHarness, row: string) {
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
  await waitFor(() =>
    expect(buttonIn(row, "Disconnect")).toHaveProperty("disabled", false),
  );
  await settled(harness);
}

/** The page under a source the case can change while the question is open. */
async function renderAs(harness: TeamPageHarness, row: string) {
  const page = (source: ConfigurationSource) => (
    <ConfigurationSourceContext.Provider value={source}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>
  );
  const view = render(page(poolSource("editor")), {
    wrapper: harness.Wrapper,
  });
  await waitFor(() =>
    expect(buttonIn(row, "Disconnect")).toHaveProperty("disabled", false),
  );
  await settled(harness);
  return {
    becomes: (source: ConfigurationSource) => view.rerender(page(source)),
  };
}

const PASTED_SECRET_ID = "77777777-7777-4777-8777-777777777777";

describe("Disconnect asks before it sends", () => {
  it.each(ASKED_PRESSES)(
    "asks about $disconnect in the environment's words and sends nothing before the answer",
    async ({ row, named, mount }) => {
      const harness = mount();
      await renderReady(harness, row);

      await press(row, "Disconnect");

      const question = within(
        screen.getByRole("dialog", { name: `Disconnect ${named}?` }),
      );
      expect(
        question.getByText(`Bots in Acme stop working with ${named}.`),
      ).toBeTruthy();
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);
    },
  );

  it("opens a service's question with focus on Cancel, not on Disconnect", async () => {
    const harness = mountDiscord(Promise.resolve());
    await renderReady(harness, "Discord");

    await press("Discord", "Disconnect");

    const cancel = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Cancel" },
    );
    await waitFor(() => expect(document.activeElement).toBe(cancel));
  });

  it.each([ASKED_PRESSES[0], ASKED_PRESSES[3]])(
    "speaks of your bots in Personal when asking about $disconnect",
    async ({ row, named, mount }) => {
      const harness = mount();
      const page = await renderAs(harness, row);
      const source = poolSource("owner");
      if (source.kind !== "pool") throw new Error("poolSource reads the pool");
      page.becomes({ ...source, configuration: "personal" });

      await press(row, "Disconnect");

      expect(
        within(
          screen.getByRole("dialog", { name: `Disconnect ${named}?` }),
        ).getByText(`Your bots stop working with ${named}.`),
      ).toBeTruthy();
    },
  );

  it.each(ASKED_PRESSES)(
    "sends nothing for $disconnect on Cancel or Esc, and returns focus to the button",
    async ({ row, mount }) => {
      const harness = mount();
      await renderReady(harness, row);
      const button = buttonIn(row, "Disconnect");

      for (const answer of ["Cancel", "Escape"]) {
        button.blur();
        fireEvent.click(button);
        const question = screen.getByRole("dialog");
        if (answer === "Escape") fireEvent.keyDown(question, { key: "Escape" });
        else
          fireEvent.click(
            within(question).getByRole("button", { name: "Cancel" }),
          );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(button));
        await settled(harness);
        expect(authnWritesSince(harness, 0)).toEqual([]);
      }
    },
  );

  it("sends one request when the question's Disconnect for a connector added by hand is pressed twice before it redraws", async () => {
    const harness = mountHandAddedOAuth("connected");
    await renderReady(harness, CUSTOM_NAME);
    await press(CUSTOM_NAME, "Disconnect");
    const confirm = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await Promise.resolve();
      });
    });
    await settled(harness);

    expect(authnWritesSince(harness, 0).map(({ method }) => method)).toEqual([
      "POST",
    ]);
  });

  it.each([
    { press: "second press of a double press", detail: 2, opens: false },
    { press: "separate press", detail: 1, opens: true },
  ])(
    "lets a $press right after the answer reach the page: $opens",
    async ({ detail, opens }) => {
      const harness = mountDiscord(Promise.resolve());
      await renderReady(harness, "Discord");
      const behind = screen.getByRole("button", { name: "Add custom" });
      await press("Discord", "Disconnect");
      confirmDisconnect();

      fireEvent.click(behind, { detail });

      expect(screen.queryByRole("dialog") !== null).toBe(opens);
      await settled(harness);
    },
  );

  it("does not answer a service's question with the second press of the double press that opened it", async () => {
    const harness = mountDiscord(Promise.resolve());
    await renderReady(harness, "Discord");
    await press("Discord", "Disconnect");
    const confirm = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    });
    expect(confirm).toHaveProperty("disabled", false);

    fireEvent.click(confirm, { detail: 2 });

    await settled(harness);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it("asks once about a service with a pasted token, saying both what stops and what becomes of the secret", async () => {
    const { harness } = mountPastedPagerDuty({
      serverName: "pagerduty",
      toolsNamed: true,
      answered: Promise.resolve(),
    });
    const declaration = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: "pagerduty",
      url: catalogueEntryById("pagerduty").url,
      item: { key: "pagerduty", revision: 1, toolToggles: {}, offFor: [] },
      credential: {
        kind: "secret",
        secretId: PASTED_SECRET_ID,
        secretName: "Pager token",
        owned: false,
      },
    });
    const pasted = pastedTokenServer(declaration);
    answerWith(harness, `GET ${MCP_SERVERS_PATH}`, {
      status: 200,
      text: JSON.stringify({
        servers: [
          {
            ...pasted,
            credentials: {
              ...pasted.credentials,
              pat: { present: true, secretId: PASTED_SECRET_ID },
            },
          },
        ],
      }),
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/secrets",
      () => ({
        status: 200,
        text: JSON.stringify({
          secrets: [
            {
              id: PASTED_SECRET_ID,
              name: "Pager token",
              kind: "secret",
              hosts: [],
            },
          ],
        }),
      }),
    );
    await renderReady(harness, "PagerDuty");

    await press("PagerDuty", "Disconnect");

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const question = within(screen.getByRole("dialog"));
    expect(
      question.getByText("Bots in Acme stop working with PagerDuty."),
    ).toBeTruthy();
    expect(
      await question.findByText("Its secret, Pager token, stays on Secrets."),
    ).toBeTruthy();
    const confirm = question.getByRole("button", { name: "Disconnect" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    // An Enter still held from the row's button must not confirm.
    expect(document.activeElement).toBe(
      question.getByRole("button", { name: "Cancel" }),
    );
    fireEvent.click(confirm);
    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toHaveLength(1);
  });

  it("closes the question without sending when the right to edit is lost, and leaves it closed when it returns", async () => {
    const harness = mountDiscord(Promise.resolve());
    const page = await renderAs(harness, "Discord");
    await press("Discord", "Disconnect");
    expect(screen.getByRole("dialog")).toBeTruthy();

    page.becomes(poolSource("viewer"));
    expect(screen.queryByRole("dialog")).toBeNull();
    page.becomes(poolSource("editor"));

    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it("closes the question without sending when the environment is switched", async () => {
    const harness = mountDiscord(Promise.resolve());
    // Both environments' reads stay cached.
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, gcTime: Infinity },
    });
    const page = await renderAs(harness, "Discord");
    const source = poolSource("editor");
    if (source.kind !== "pool") throw new Error("poolSource reads the pool");
    await press("Discord", "Disconnect");

    page.becomes({ ...source, environmentId: "env-b" });
    expect(screen.queryByRole("dialog")).toBeNull();
    page.becomes(source);
    await waitFor(() => expect(screen.getByText("Discord")).toBeTruthy());

    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it.each([
    { kind: "an events-only service", row: "Discord" },
    { kind: "a service's tools alone", row: "Notion" },
  ])(
    "sends the row as it stood at the press for $kind, though it changed under the question",
    async ({ row }) => {
      const harness =
        row === "Discord"
          ? mountDiscord(Promise.resolve())
          : mountBrowserSignIn("notion", Promise.resolve());
      await renderReady(harness, row);
      const pressed =
        row === "Discord"
          ? connectedEvents("discord").actionSnapshot
          : connectedToolsService("notion", SELECTED_TOOLS_SERVER_ID)
              .actionSnapshot;
      await press(row, "Disconnect");

      const changed =
        row === "Discord"
          ? {
              catalogueId: "discord",
              tools: null,
              events: connectedEvents("discord").events,
              actionSnapshot: {
                tools: null,
                install: {
                  installKey: EVENTS_INSTALL_KEY,
                  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
                  credentialRevision: 2,
                },
              },
            }
          : {
              ...connectedToolsService("notion", SELECTED_TOOLS_SERVER_ID),
              actionSnapshot: {
                tools: {
                  serverId: SELECTED_TOOLS_SERVER_ID,
                  updatedAt: MOVED_AT,
                },
                install: null,
              },
            };
      answerWith(harness, SERVICES_READ, {
        status: 200,
        text: JSON.stringify({ connectors: [changed] }),
      });
      await rereadServices(harness);
      await settled(harness);
      confirmDisconnect();
      await settled(harness);

      expect(authnWritesSince(harness, 0).map(({ body }) => body)).toEqual([
        expect.objectContaining({ actionSnapshot: pressed }),
      ]);
    },
  );

  it("sends at once, with no question, from the Disconnect that only clears a leftover sign-in", async () => {
    const harness = mountHandAddedOAuth("leftover");
    await renderReady(harness, CUSTOM_NAME);

    await press(CUSTOM_NAME, "Disconnect");

    expect(screen.queryByRole("dialog")).toBeNull();
    await settled(harness);
    expect(authnWritesSince(harness, 0).map(({ method }) => method)).toEqual([
      "POST",
    ]);
  });
});

describe("A hand-named server at a service's address", () => {
  it("keeps its own row, not the service's, when it is signed out, has an item and the bot is connected", async () => {
    const workEntry = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "work-slack",
      catalogueEntryById("slack").url,
      { key: "work-slack", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => [workEntry],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [startedOAuthAuthnServer(workEntry)],
      }),
      services: () => ({
        connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, true)],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const own = await waitFor(() => requireSingleItem("work-slack"));
    await waitFor(() =>
      expect(
        within(own).getByRole("button", { name: "Reconnect" }),
      ).toBeTruthy(),
    );

    expect(
      within(own).getByRole("button", { name: "Remove work-slack" }),
    ).toBeTruthy();
    expect(itemsNamed("Slack")).toHaveLength(0);
  });

  it("is not partly connected while switched off with a pasted token and nothing else connected", async () => {
    const declaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "work-linear",
      catalogueEntryById("linear").url,
      null,
    );
    const harness = mountEnvPage({
      servers: () => [declaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [pastedTokenServer(declaration)] }),
      services: () => ({
        connectors: [
          {
            catalogueId: "linear",
            tools: {
              status: "disconnected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: { status: "disconnected", installs: [] },
            actionSnapshot: TOOLS_ACTION_SNAPSHOT,
          },
        ],
      }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => requireSingleItem("work-linear"));
    await waitFor(() =>
      expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy(),
    );
    await settled(harness);

    expect(
      headingOver(requireSingleItem("work-linear")).startsWith("Available"),
    ).toBe(true);
    expect(within(row).queryByRole("button", { name: "Reconnect" })).toBeNull();
    expect(
      within(row).queryByRole("button", { name: "Disconnect" }),
    ).toBeNull();
  });

  it("puts GitLab's projects button after the failure line, and the account and bot count before it", async () => {
    const declaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "gitlab",
      catalogueEntryById("gitlab").url,
      { key: "gitlab", revision: 1, toolToggles: {}, offFor: [] },
    );
    const bots = slackServiceRow(SELECTED_TOOLS_SERVER_ID, true);
    const harness = mountEnvPage({
      servers: () => [declaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [startedOAuthAuthnServer(declaration)],
      }),
      services: () => ({
        connectors: [
          {
            ...bots,
            catalogueId: "gitlab",
            events: {
              status: "connected",
              installs: (bots.events?.installs ?? []).map((install) => ({
                ...install,
                provider: "gitlab",
              })),
            },
          },
        ],
      }),
    });
    harness.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}/gitlab/projects`,
      () => ({
        status: 200,
        text: JSON.stringify({ all: false, count: 3 }),
      }),
    );
    await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "revision_conflict", null),
    });

    render(
      <BotConnectorSettingsClientContext
        value={new OneBotUsageClient("gitlab")}
      >
        <EnvironmentMcpServersPage />
      </BotConnectorSettingsClientContext>,
      { wrapper: harness.Wrapper },
    );
    await screen.findByRole("button", { name: "3 projects" });
    await press("GitLab", "Reconnect");

    const line = await screen.findByText("This connector changed. Try again.");
    const row = within(requireSingleItem("GitLab"));
    const projects = await row.findByRole("button", { name: "3 projects" });
    for (const before of [
      row.getByText("Acme Slack"),
      row.getByRole("button", { name: "1 bot" }),
    ])
      expect(
        before.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    expect(
      line.compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
