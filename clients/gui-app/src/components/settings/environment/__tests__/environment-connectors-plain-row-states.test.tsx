import { oauthAuthnServer } from "./environment-mcp-servers-test-support";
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
  expectPlainConnectRow,
  expectWaitingRow,
  itemsNamed,
  mountEnvPage,
  requireSingleItem,
  serverDeclaration,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";

class SlackUsageClient implements BotConnectorSettingsClient {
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
          provider: "slack",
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
      const initial = await waitFor(() => requireSingleItem(label));
      fireEvent.click(
        within(initial).getByRole("button", { name: "Disconnect" }),
      );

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
    "keeps today's listed row when $title",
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
      const usageClient = new SlackUsageClient();
      render(
        <BotConnectorSettingsClientContext value={usageClient}>
          <EnvironmentMcpServersPage />
        </BotConnectorSettingsClientContext>,
        { wrapper: harness.Wrapper },
      );

      const row = await waitFor(() => requireSingleItem("Slack"));
      expect(within(row).getByRole("switch")).toBeTruthy();
      expect(
        within(row).getByRole("button", { name: "Remove Slack" }),
      ).toBeTruthy();
      if (botConnected) {
        expect(
          await within(row).findByRole("button", { name: "1 bot" }),
        ).toBeTruthy();
      }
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
    "keeps switch and Remove on a hand-added PAT entry and an OAuth entry with $kind at Linear's address",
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
      expect(within(ownOAuthRow).getByRole("switch")).toBeTruthy();
      expect(
        within(ownOAuthRow).getByRole("button", { name: "Remove Linear" }),
      ).toBeTruthy();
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
      rowKind: "folded catalogue",
      eventsConnected: false,
      expectedItemLabel: "Slack",
      expectedWorkRows: 0,
    },
    {
      rowKind: "listed",
      eventsConnected: true,
      expectedItemLabel: "Work Slack",
      expectedWorkRows: 1,
    },
  ] as const)(
    "keeps a live attempt filed by entry ID visible on a $rowKind row when the service later names that entry, even with a failed service attempt",
    async ({ eventsConnected, expectedItemLabel, expectedWorkRows }) => {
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
        await screen.findByText(
          "This connector changed. Refresh Connectors and try again.",
        ),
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
        expect(itemsNamed("Work Slack")).toHaveLength(expectedWorkRows);
      });

      const targetRow = requireSingleItem(expectedItemLabel);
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

  it("keeps listed disconnected Square and Context7 entries unchanged", async () => {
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
    expect(within(connectedRow).getByRole("switch")).toBeTruthy();
    expect(
      within(connectedRow).getByRole("button", { name: "Remove Notion" }),
    ).toBeTruthy();

    fireEvent.click(
      within(connectedRow).getByRole("button", { name: "Disconnect" }),
    );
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
    expect(
      within(row).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    expect(within(row).getByRole("switch")).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: "Remove Notion" }),
    ).toBeTruthy();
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
      rowKind: "folded plain",
      eventsConnected: false,
      expectedItemLabel: "Slack",
      expectedWorkRows: 0,
    },
    {
      rowKind: "listed",
      eventsConnected: true,
      expectedItemLabel: "Work Slack",
      expectedWorkRows: 1,
    },
  ] as const)(
    "clears an earlier failed attempt filed under a $rowKind entry ID after Connect and Cancel",
    async ({ eventsConnected, expectedItemLabel, expectedWorkRows }) => {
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
          "This connector changed. Refresh Connectors and try again.",
        ),
      ).toBeTruthy();

      phase = "first";
      await act(async () => {
        await harness.queryClient.invalidateQueries();
      });
      const targetRow = await waitFor(() => {
        expect(itemsNamed("Work Slack")).toHaveLength(expectedWorkRows);
        return requireSingleItem(expectedItemLabel);
      });
      if (!eventsConnected) expectPlainConnectRow(targetRow, "Slack");
      else {
        expect(
          within(targetRow).getByRole("button", { name: "Connect" }),
        ).toHaveProperty("disabled", false);
      }

      fireEvent.click(
        within(targetRow).getByRole("button", { name: "Connect" }),
      );
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expectWaitingRow(requireSingleItem(expectedItemLabel), "Slack");

      fireEvent.click(
        within(requireSingleItem(expectedItemLabel)).getByRole("button", {
          name: "Cancel",
        }),
      );
      await waitFor(() =>
        expect(
          wire.attemptCalls().filter((call) => call.operation === "cancel"),
        ).toHaveLength(1),
      );
      const settledRow = await waitFor(() => {
        const row = requireSingleItem(expectedItemLabel);
        expect(
          within(row).getByRole("button", { name: "Connect" }),
        ).toHaveProperty("disabled", false);
        return row;
      });
      if (!eventsConnected) expectPlainConnectRow(settledRow, "Slack");
      expect(
        within(settledRow).queryByText(
          "This connector changed. Refresh Connectors and try again.",
        ),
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

  it("does not show a renamed connected service twice when searching", async () => {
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
      expect(screen.getByText("No matches", { exact: true })).toBeTruthy();
    });
  });
});
