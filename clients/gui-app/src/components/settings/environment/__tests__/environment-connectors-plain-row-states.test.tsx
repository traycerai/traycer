import {
  authnWritesSince,
  oauthAuthnServer,
} from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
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
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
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
  catalogueEntryById,
  connectedOAuthAuthnServer,
  defaultSlackDisconnectedService,
  expectWaitingRow,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
  LIST_CHANGED_LINE,
} from "./environment-connectors-plain-row-support";
import {
  connectorsNamed,
  connectorNamed,
  isTile,
  offeredBy,
  expectTile,
  waitForOffer,
  standingOf,
} from "./connector-list-test-support";
import {
  SLACK_DISCONNECT_PATH,
  disconnectEntry,
  pastedTokenServer,
} from "./environment-connectors-plain-row-fixtures";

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
      await press(label, disconnectEntry(label));
      confirmDisconnect();

      await waitForOffer(() => {
        expectTile(label);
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
    await waitForOffer(() => expectTile("Slack"));

    await press("Slack", "Connect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expectWaitingRow(connectorNamed("Slack"), "Slack");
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

      await waitForOffer(() =>
        expect(offeredBy(connectorNamed("Slack"))).toEqual([
          "Reconnect",
          "Tools",
          "Disconnect for Acme",
        ]),
      );
      const row = connectorNamed("Slack");
      expect(isTile(row)).toBe(false);
      if (botConnected) {
        expect(
          await within(row).findByRole("button", { name: "1 bot" }),
        ).toBeTruthy();
      }

      await press("Slack", "Disconnect for Acme");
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
    "keeps Turn off and Remove on a hand-added PAT entry at Linear's address, and gives the catalogue entry with $kind a Disconnect that asks",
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
      const patRow = await waitFor(() => connectorNamed("Linear PAT"));
      const ownOAuthRow = connectorNamed("Linear");

      await waitForOffer(() =>
        expect(offeredBy(patRow)).toEqual([
          "Edit",
          "Tools",
          "Turn off",
          "Remove",
        ]),
      );
      expect(offeredBy(ownOAuthRow)).toEqual([
        "Reconnect",
        "Tools",
        "Disconnect for Acme",
      ]);
      expect(isTile(ownOAuthRow)).toBe(false);

      await press("Linear", "Disconnect for Acme");
      expect(
        within(await screen.findByRole("dialog")).getByText(
          "Disconnect Linear for Acme?",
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
    await press("Linear", "Connect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    expect(screen.getAllByText(/^Waiting for /u)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    const dupRow = connectorNamed("linear-dup");
    expect(offeredBy(dupRow)).toContain("Connect");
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
      await press("Slack", "Connect");
      expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();

      phase = "second";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      await press("Work Slack", "Connect");
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

      const readsBeforeFirst = serviceReads;
      phase = "first";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      await waitFor(() => {
        expect(serviceReads).toBeGreaterThan(readsBeforeFirst);
        expect(connectorsNamed("Work Slack")).toHaveLength(0);
      });

      const targetRow = connectorNamed("Slack");
      expectWaitingRow(targetRow, "Slack");
      expect(within(targetRow).queryByRole("alert")).toBeNull();
      fireEvent.keyDown(
        within(targetRow).getByRole("button", { name: "Having trouble?" }),
        { key: "Enter" },
      );
      const enterCode = await screen.findByRole("menuitem", {
        name: "Enter return code",
      });
      fireEvent.keyDown(enterCode, { key: "Escape" });

      await press("Slack", "Cancel");
      await waitFor(() =>
        expect(
          wire.attemptCalls().filter((call) => call.operation === "cancel"),
        ).toHaveLength(1),
      );
    },
  );

  it("keeps Connect and Remove, with no Disconnect, on listed Square and Context7 entries that hold no sign-in", async () => {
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
    const squareRow = await waitFor(() => connectorNamed(square.name));
    const context7Row = connectorNamed(context7.name);

    await waitForOffer(() => {
      expect(offeredBy(squareRow)).toEqual([
        "Connect",
        "Edit",
        "Tools",
        "Remove",
      ]);
      expect(offeredBy(context7Row)).toEqual([
        "Connect",
        "Edit",
        "Tools",
        "Remove",
      ]);
    });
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
                ? {
                    ...connectedOAuthAuthnServer(connectedDeclaration),
                    updatedAt: Date.parse(connectedSnapshot.tools.updatedAt),
                  }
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
    await press("Notion", "Connect");
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    await press("Notion", "Cancel");
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitForOffer(() => {
      expectTile("Notion");
    });

    await press("Notion", "Connect");
    await waitFor(() => expect(runtime.opened).toHaveLength(2));

    connected = true;
    act(() => {
      refreshConnectorReturns();
    });
    const connectedRow = await waitFor(() => {
      const row = connectorNamed("Notion");
      expect(standingOf(row)).toBe("Connected");
      return row;
    });
    expect(offeredBy(connectedRow)).toEqual(["Tools", "Disconnect"]);

    await settled(harness);
    await press("Notion", "Disconnect");
    confirmDisconnect();
    await waitForOffer(() => {
      expectTile("Notion");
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
    const row = await waitFor(() => connectorNamed("Notion"));
    await waitForOffer(() =>
      expect(offeredBy(row)).toEqual(["Tools", "Disconnect"]),
    );
    expect(standingOf(row)).toBe("Connected");
  });

  it("shows a tile without waiting actions for a viewer during an active Connect on a folded Slack entry", async () => {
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
    await press("Slack", "Connect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expectWaitingRow(connectorNamed("Slack"), "Slack");

    view.rerender(
      <ConfigurationSourceContext.Provider value={poolSource("viewer")}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>,
    );

    await waitFor(() => expect(isTile(connectorNamed("Slack"))).toBe(true));
    expect(offeredBy(connectorNamed("Slack"))).toEqual([]);
    expect(
      screen.queryByRole("button", { name: "Having trouble?" }),
    ).toBeNull();
    expect(
      within(connectorNamed("Slack")).queryByText(/^Waiting for /u),
    ).toBeNull();
  });

  it.each([
    {
      action: "Connect",
      eventsConnected: false,
    },
    { action: "Reconnect", eventsConnected: true },
  ] as const)(
    "clears an earlier failed attempt filed under a folded entry's ID after Try again and Cancel, leaving $action",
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
      await press("Work Slack", "Connect");
      expect(
        await within(connectorNamed("Work Slack")).findByText(
          LIST_CHANGED_LINE,
        ),
      ).toBeTruthy();

      phase = "first";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      const targetRow = await waitFor(() => {
        expect(connectorsNamed("Work Slack")).toHaveLength(0);
        return connectorNamed("Slack");
      });
      expect(isTile(targetRow)).toBe(false);

      await press("Slack", "Try again");
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expectWaitingRow(connectorNamed("Slack"), "Slack");

      await press("Slack", "Cancel");
      await waitFor(() =>
        expect(
          wire.attemptCalls().filter((call) => call.operation === "cancel"),
        ).toHaveLength(1),
      );
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed("Slack"))).toContain(action),
      );
      const settledRow = connectorNamed("Slack");
      if (!eventsConnected) expectTile("Slack");
      expect(within(settledRow).queryByText(LIST_CHANGED_LINE)).toBeNull();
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
    const workRow = await waitFor(() => connectorNamed("Work Slack"));
    const personalRow = await waitFor(() => connectorNamed("Personal Slack"));
    expect(standingOf(workRow)).toBe(new URL(slack.url).host);
    expect(standingOf(personalRow)).toBe(new URL(slack.url).host);
    expect(connectorsNamed("Work Slack")).toHaveLength(1);
    expect(connectorsNamed("Personal Slack")).toHaveLength(1);
    expect(connectorsNamed("Slack")).toHaveLength(1);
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

    for (const term of ["Workspace Chat", new URL(slack.url).host, "Slack"]) {
      fireEvent.change(search, { target: { value: term } });
      await waitForOffer(() => {
        expect(screen.getAllByRole("listitem")).toHaveLength(1);
        expectTile("Slack");
      });
    }
  });

  it("keeps Turn off and Remove on a renamed connected service, and does not show it twice when searching", async () => {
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

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Team Slack"))).toEqual([
        "Edit",
        "Tools",
        "Turn off",
        "Disconnect for Acme",
        "Remove",
      ]),
    );

    for (const term of ["Slack", "Team Slack", new URL(slack.url).host]) {
      fireEvent.change(search, { target: { value: term } });
      await waitFor(() => {
        expect(screen.getAllByRole("listitem")).toHaveLength(1);
        expect(standingOf(connectorNamed("Team Slack"))).toMatch(/^Connected/u);
      });
    }

    // A search by category finds it too, once.
    fireEvent.change(search, { target: { value: "Productivity" } });
    await waitFor(() => expect(connectorsNamed("Team Slack")).toHaveLength(1));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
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
    const own = await waitFor(() => connectorNamed("work-slack"));
    await waitForOffer(() =>
      expect(offeredBy(own)).toEqual([
        "Reconnect",
        "Edit",
        "Tools",
        "Turn off",
        "Disconnect for Acme",
        "Remove",
      ]),
    );
    expect(connectorsNamed("Slack")).toHaveLength(0);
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
    const row = await waitFor(() => connectorNamed("work-linear"));
    await settled(harness);

    expect(isTile(row)).toBe(false);
    expect(standingOf(row)).toMatch(/^Off/u);
    expect(offeredBy(row)).toEqual([
      "Turn on work-linear",
      "Edit",
      "Tools",
      "Turn on",
      "Remove",
    ]);
  });

  it("holds only the line on GitLab's failed row, and after Dismiss puts the projects button after the bot count", async () => {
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

    expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();
    const failed = connectorNamed("GitLab");
    expect(failed.textContent).toBe(`GitLab${LIST_CHANGED_LINE}Try again`);
    expect(offeredBy(failed)).toEqual(["Try again", "Dismiss"]);

    await press("GitLab", "Dismiss");
    const row = within(connectorNamed("GitLab"));
    const projects = await row.findByRole("button", { name: "3 projects" });
    // A row that isn't finished names no account.
    expect(standingOf(connectorNamed("GitLab"))).toBe("Setup not finished");
    expect(
      row
        .getByRole("button", { name: "1 bot" })
        .compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
