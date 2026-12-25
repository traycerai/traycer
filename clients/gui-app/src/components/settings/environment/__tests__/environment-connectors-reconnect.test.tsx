import {
  authnWritesSince,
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
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  poolSource,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  mountConnectorReturns,
  wireRefusal,
  WIRE_LAUNCH_NONCE,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  LIST_CHANGED_LINE,
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  choose,
  connectorNamed,
  isTile,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";

const PARTLY_ACTIONS = ["Reconnect", "Disconnect"];
/** A service whose tools are signed in has their switches to read too. */
const TOOLS_PARTLY_ACTIONS = ["Reconnect", "Tools", "Disconnect"];
/** The same for Linear, whose Disconnect names the team. */
const LINEAR_PARTLY_ACTIONS = ["Reconnect", "Disconnect for Acme"];
const LINEAR_TOOLS_PARTLY_ACTIONS = [
  "Reconnect",
  "Tools",
  "Disconnect for Acme",
];
const INSTALL = {
  installKey: SLACK_INSTALL_KEY,
  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
  credentialRevision: 1,
};
const TOOLS_STAMP = {
  serverId: SELECTED_TOOLS_SERVER_ID,
  updatedAt: "2026-12-12T08:30:00.000Z",
};

/** The bots' part, held by one install. */
function installedEvents(
  provider: string,
  status: "connected" | "awaiting_approval",
) {
  return {
    status,
    installs: [
      {
        id: SLACK_INSTALL_KEY,
        environmentId: "env-a",
        provider,
        vendorAccountId: "vendor-1",
        vendorAccountLabel: "Acme account",
        botAddress: null,
        status,
        statusReason: null,
      },
    ],
  };
}

/** Tools signed in, bots' part off: GitLab as a Connect stopped halfway. */
const GITLAB_TOOLS_ONLY: EnvironmentConnectorSummary = {
  catalogueId: "gitlab",
  tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
  events: { status: "disconnected", installs: [] },
  actionSnapshot: { tools: TOOLS_STAMP, install: null },
};

/** Bots connected, the tools' sign-in stopped. */
const LINEAR_BOTS_ONLY: EnvironmentConnectorSummary = {
  catalogueId: "linear",
  tools: { status: "disconnected", serverId: SELECTED_TOOLS_SERVER_ID },
  events: installedEvents("linear", "connected"),
  actionSnapshot: { tools: TOOLS_STAMP, install: INSTALL },
};

class OneLinearBot implements BotConnectorSettingsClient {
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
          provider: "linear",
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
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
    return Promise.resolve({ kind: "ok", answer: { op: "usage.list", usage } });
  }
}

/** One service on the page, with the server its tools sign in on. */
async function mountService(
  service: EnvironmentConnectorSummary,
  server: "signed_in" | "signed_out" | "absent",
  overrides: Partial<ConnectorReturnWireOptions>,
) {
  const entry = catalogueEntryById(service.catalogueId);
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    entry.id,
    entry.url,
    // A signed-in server with no item is switched off.
    { key: entry.id, revision: 1, toolToggles: {}, offFor: [] },
  );
  let listed = server !== "absent";
  const harness = mountEnvPage({
    servers: () => (listed ? [declaration] : []),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: listed
        ? [
            server === "signed_in"
              ? connectedOAuthAuthnServer(declaration)
              : startedOAuthAuthnServer(declaration),
          ]
        : [],
    }),
    services: () => ({
      connectors: [
        listed
          ? service
          : {
              ...service,
              tools: { status: "disconnected", serverId: null },
              actionSnapshot: { ...service.actionSnapshot, tools: null },
            },
      ],
    }),
  });
  harness.cloudResponses.set(`POST ${MCP_SERVERS_PATH}`, () => {
    listed = true;
    return {
      status: 200,
      text: JSON.stringify({
        server: startedOAuthAuthnServer(declaration),
      }),
    };
  });
  const returns = await mountConnectorReturns(harness, overrides);
  render(
    <BotConnectorSettingsClientContext value={new OneLinearBot()}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  return { harness, name: entry.name, ...returns };
}

async function partlyRow(
  name: string,
  actions: readonly string[],
): Promise<HTMLElement> {
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed(name))).toEqual(actions),
  );
  return connectorNamed(name);
}

/** Where the next request of each kind will land. */
function sentSoFar(harness: TeamPageHarness) {
  return {
    cloud: harness.cloudRequests.length,
    host: harness.messenger.calls.length,
  };
}

/** Everything sent since `start`: each cloud write, and each call to the host. */
function sentSince(
  harness: TeamPageHarness,
  start: { readonly cloud: number; readonly host: number },
) {
  return {
    cloud: authnWritesSince(harness, start.cloud).map(
      ({ method, path }) =>
        `${method} ${path.replace(/[0-9a-f-]{36}(?=\/)/u, ":attempt")}`,
    ),
    host: harness.messenger.calls.slice(start.host).map((call) => call.method),
  };
}

const RETURNS = "POST /api/v3/environments/env-a/connector-returns";

describe("Reconnect on a partly connected service", () => {
  it("sends only its own attempt and that attempt's cancel when the bots' Reconnect is cancelled", async () => {
    const { harness, name, runtime } = await mountService(
      GITLAB_TOOLS_ONLY,
      "signed_in",
      {},
    );
    await partlyRow(name, TOOLS_PARTLY_ACTIONS);
    const start = sentSoFar(harness);

    await press(name, "Reconnect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await press(name, "Cancel");

    const row = await partlyRow(name, TOOLS_PARTLY_ACTIONS);
    await settled(harness);
    expect(isTile(row)).toBe(false);
    expect(sentSince(harness, start)).toEqual({
      cloud: [
        `${RETURNS}/gitlab/prepare`,
        `${RETURNS}/gitlab/start`,
        `${RETURNS}/:attempt/cancel`,
      ],
      host: [],
    });
  });

  it("sends only its own attempt and that attempt's cancel when the tools' Reconnect is cancelled, and keeps the account and bot", async () => {
    const { harness, name, runtime, wire } = await mountService(
      LINEAR_BOTS_ONLY,
      "signed_out",
      {},
    );
    const before = await partlyRow(name, LINEAR_TOOLS_PARTLY_ACTIONS);
    await within(before).findByRole("button", { name: "1 bot" });
    const start = sentSoFar(harness);

    await press(name, "Reconnect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      selection: { part: "tools" },
    });
    await press(name, "Cancel");

    const row = await partlyRow(name, LINEAR_TOOLS_PARTLY_ACTIONS);
    await settled(harness);
    expect(isTile(row)).toBe(false);
    expect(within(row).getByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(sentSince(harness, start)).toEqual({
      cloud: [
        `${RETURNS}/mcp/prepare`,
        `${RETURNS}/mcp/start`,
        `${RETURNS}/:attempt/cancel`,
      ],
      host: [],
    });
  });

  it("keeps the tools server it made, and the account and bot, when the first tools sign-in is cancelled", async () => {
    const { harness, name, runtime } = await mountService(
      LINEAR_BOTS_ONLY,
      "absent",
      {},
    );
    const before = await partlyRow(name, LINEAR_PARTLY_ACTIONS);
    await within(before).findByRole("button", { name: "1 bot" });
    await settled(harness);
    const start = sentSoFar(harness);

    await press(name, "Reconnect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    // The list reread after making the server redraws the waiting controls.
    await settled(harness);
    await press(name, "Cancel");

    const row = await partlyRow(name, LINEAR_TOOLS_PARTLY_ACTIONS);
    await settled(harness);
    expect(isTile(row)).toBe(false);
    expect(within(row).getByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(sentSince(harness, start)).toEqual({
      cloud: [
        "POST /api/v3/environments/env-a/mcp-servers",
        `${RETURNS}/mcp/prepare`,
        `${RETURNS}/mcp/start`,
        `${RETURNS}/:attempt/cancel`,
      ],
      host: [],
    });
  });

  it("shows a failed Reconnect as its line, Try again and Dismiss, and the whole row again after Dismiss", async () => {
    let refuse = true;
    const { harness, name, runtime } = await mountService(
      LINEAR_BOTS_ONLY,
      "signed_out",
      {
        prepare: () => {
          if (!refuse) return null;
          refuse = false;
          return wireRefusal(409, "revision_conflict", null);
        },
      },
    );
    await partlyRow(name, LINEAR_TOOLS_PARTLY_ACTIONS);
    await within(connectorNamed(name)).findByRole("button", {
      name: "1 bot",
    });

    await press(name, "Reconnect");

    expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();
    await settled(harness);
    const failed = connectorNamed(name);
    expect(isTile(failed)).toBe(false);
    expect(offeredBy(failed)).toEqual(["Try again", "Dismiss"]);
    expect(within(failed).queryByRole("button", { name: "1 bot" })).toBeNull();

    await press(name, "Dismiss");

    const row = await partlyRow(name, LINEAR_TOOLS_PARTLY_ACTIONS);
    expect(within(row).getByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(screen.queryByText(LIST_CHANGED_LINE)).toBeNull();

    await press(name, "Reconnect");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
  });

  it("sends one prepare for two quick presses", async () => {
    const { harness, name, runtime, wire } = await mountService(
      GITLAB_TOOLS_ONLY,
      "signed_in",
      {},
    );
    const row = await partlyRow(name, TOOLS_PARTLY_ACTIONS);
    await settled(harness);
    const reconnect = within(row).getByRole("button", { name: "Reconnect" });
    expect(reconnect).toHaveProperty("disabled", false);

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(reconnect);
        fireEvent.click(reconnect);
        await Promise.resolve();
      });
    });

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await settled(harness);
    expect(wire.prepares()).toHaveLength(1);
  });

  it("asks for the bots' approval of a service whose tools alone are signed in", async () => {
    const { harness, name, runtime, wire } = await mountService(
      GITLAB_TOOLS_ONLY,
      "signed_in",
      {},
    );
    const row = await partlyRow(name, TOOLS_PARTLY_ACTIONS);
    expect(isTile(row)).toBe(false);

    await press(name, "Reconnect");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await settled(harness);
    expect(wire.prepares().map((call) => call.body)).toMatchObject([
      { selection: { catalogueId: "gitlab", part: "events" } },
    ]);
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });
});

describe("a partly connected row's buttons", () => {
  it("are not offered to a viewer, whose partly connected and waiting rows don't say Not connected", async () => {
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({
        connectors: [
          slackServiceRow(null, true),
          {
            catalogueId: "teams",
            tools: null,
            events: installedEvents("teams", "awaiting_approval"),
            actionSnapshot: { tools: null, install: INSTALL },
          },
        ],
      }),
    });
    render(
      <ConfigurationSourceContext.Provider value={poolSource("viewer")}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => connectorNamed("Microsoft Teams"));
    await settled(harness);

    expect(
      ["Slack", "Microsoft Teams"].map((name) => ({
        actions: offeredBy(connectorNamed(name)),
        notConnected: within(connectorNamed(name)).queryByText("Not connected"),
      })),
    ).toEqual([
      { actions: [], notConnected: null },
      { actions: [], notConnected: null },
    ]);
  });

  it("leaves focus on Connect once Disconnect has ended the service", async () => {
    let ended = false;
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({
        connectors: [
          ended
            ? {
                catalogueId: "slack",
                tools: { status: "disconnected", serverId: null },
                events: { status: "disconnected", installs: [] },
                actionSnapshot: EMPTY_ACTION_SNAPSHOT,
              }
            : slackServiceRow(null, true),
        ],
      }),
    });
    harness.cloudResponses.set(
      `POST ${CONNECTOR_SERVICES_PATH}/slack/disconnect`,
      () => {
        ended = true;
        return {
          status: 200,
          text: JSON.stringify({ status: "disconnected" }),
        };
      },
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await partlyRow("Slack", PARTLY_ACTIONS);
    await settled(harness);

    choose(connectorNamed("Slack"), "Disconnect");
    confirmDisconnect();

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Slack"))).toEqual(["Connect"]),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(connectorNamed("Slack")).getByRole("button"),
      ),
    );
  });
});
