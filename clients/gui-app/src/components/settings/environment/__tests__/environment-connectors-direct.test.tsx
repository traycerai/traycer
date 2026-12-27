import { withRouter } from "@/__tests__/connector-router";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  BASE,
  revisionConflictLine,
  UNAVAILABLE_LINE,
  verifierShape,
  toolsSnapshotFor,
  toolsSnapshotAt,
  preparedSelections,
  legacyStartRequests,
  connectedServer,
  rowFor,
  waitForReturnIdle,
} from "./environment-connectors-direct-support";
import {
  ALL_METHODS,
  connectorHandOver,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
  serverRow,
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
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { ThemeProvider } from "@/providers/theme-provider";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  connectorKey,
  refreshConnectorReturns,
  returnView,
} from "../connector-return-broker";
import {
  declaredServer,
  negotiateMethods,
  reachableHost,
} from "./mcp-skills-test-support";
import { press } from "./environment-connectors-plain-row-support";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  SELECTED_TOOLS_SERVER_ID,
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_PATHS,
  MCP_SERVERS_PATH,
  chooseDisconnect,
  githubAccount,
  githubRow,
  releasedGithubRow,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  wireJson,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

const botConnectorReadCount = { value: 0 };

const botConnectorReadOptions = queryOptions({
  queryKey: ["bot-connector-settings", "bot-1"],
  queryFn: () => {
    botConnectorReadCount.value += 1;
    return Promise.resolve(botConnectorReadCount.value);
  },
});

function BotConnectorProbe(): null {
  useQuery(botConnectorReadOptions);
  return null;
}

interface BotConnectorReads {
  readonly Probe: () => null;
  readonly reads: () => number;
}

/** The bot-connector-settings reads a Channels or Triggers page holds, counted by their own queryFn. */
function mountBotConnectorReads(): BotConnectorReads {
  botConnectorReadCount.value = 0;
  return { Probe: BotConnectorProbe, reads: () => botConnectorReadCount.value };
}

const DIRECT_SERVICE_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T09:10:00.000Z",
  },
  install: null,
} as const;

const directRowCases = [
  { catalogueId: "atlassian", provider: "jira" },
  { catalogueId: "linear", provider: "linear" },
] as const;

/** A page whose one catalogue row has its tools connected and its events open. */
function mountDirectRow(catalogueId: string): {
  readonly harness: TeamPageHarness;
  readonly name: string;
} {
  negotiateMethods(ALL_METHODS);
  const entry = CONNECTOR_CATALOGUE.find(
    (candidate) => candidate.id === catalogueId,
  );
  if (entry === undefined)
    throw new Error(`${catalogueId} is missing from the catalogue.`);
  const declaration = declaredServer({
    serverId: SELECTED_TOOLS_SERVER_ID,
    name: entry.id,
    url: entry.url,
    credential: {
      kind: "oauth",
      secretId: null,
      secretName: null,
      owned: false,
    },
  });
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({ servers: () => [declaration], hostServers: [] }),
  );
  harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
    status: 200,
    text: JSON.stringify({
      servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
    }),
  }));
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      connectors: [
        {
          catalogueId,
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
          events: { status: "disconnected", installs: [] },
          actionSnapshot: DIRECT_SERVICE_SNAPSHOT,
        },
      ],
    }),
  }));
  return { harness, name: entry.name };
}

describe("mapped direct connector starts from an environment row", () => {
  it.each(directRowCases)(
    "maps $catalogueId to $provider and prepares the rendered action snapshot",
    async ({ catalogueId, provider }) => {
      const { harness, name } = mountDirectRow(catalogueId);
      const { wire, runtime } = await mountConnectorReturns(harness, {});

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const row = await rowFor(name);
      const requestStart = harness.cloudRequests.length;
      choose(row, "Reconnect");

      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expect(connectorReturnSteps(harness, requestStart)).toEqual([
        "GET capabilities",
        `POST ${provider}/prepare`,
        `POST ${provider}/start`,
      ]);
      expect(wire.prepares().at(0)?.body).toMatchObject({
        purpose: "install",
        selection: {
          catalogueId,
          part: "events",
          serverId: null,
          offer: { tools: "connected", events: "disconnected" },
          actionSnapshot: DIRECT_SERVICE_SNAPSHOT,
        },
      });
      expect(wire.starts().at(0)?.body).toEqual({
        attemptId: wire.prepares().at(0)?.attemptId,
        verifier: verifierShape,
      });
      expect(
        authnWritesSince(harness, requestStart).map(
          ({ method, path }) =>
            `${method} ${path.split("/").slice(-2).join("/")}`,
        ),
      ).toEqual([`POST ${provider}/prepare`, `POST ${provider}/start`]);
      expect(legacyStartRequests(harness)).toEqual([]);
    },
  );

  it("does not start when the capability read refuses, and shows the temporary-unavailable line", async () => {
    const { harness, name } = mountDirectRow("linear");
    const { wire, runtime } = await mountConnectorReturns(harness, {
      capabilities: () => ({ status: 503, text: "{}" }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await rowFor(name);
    choose(row, "Reconnect");

    expect(await screen.findByText(UNAVAILABLE_LINE)).toBeTruthy();
    expect(wire.capabilityReads()).toBe(1);
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
    expect(legacyStartRequests(harness)).toEqual([]);
  });

  it.each([
    {
      provider: "linear",
      code: "revision_conflict",
      status: 409,
      message: revisionConflictLine("Linear"),
      stage: "prepare",
    },
    {
      provider: "linear",
      code: "broker_unavailable",
      status: 503,
      message: UNAVAILABLE_LINE,
      stage: "prepare",
    },
    {
      provider: "linear",
      code: "connector_account_taken",
      status: 409,
      message: "This Linear workspace is connected in another environment",
      stage: "start",
    },
    {
      provider: "slack",
      code: "name_taken",
      status: 409,
      message: "Slack is already connected",
      stage: "prepare",
    },
    {
      provider: "linear",
      code: "environment_action_forbidden",
      status: 403,
      message: "You can't change connectors in Acme",
      stage: "prepare",
    },
  ] as const)(
    "shows safe guidance when $provider $code refuses its $stage ($status)",
    async ({ provider, code, status, message, stage }) => {
      const { harness, name } = mountDirectRow(provider);
      const refusal = wireJson(status, {
        statusCode: status,
        error: "synthetic refusal detail",
        code,
      });
      const { runtime } = await mountConnectorReturns(
        harness,
        stage === "prepare"
          ? { prepare: () => refusal }
          : { start: () => refusal },
      );

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const row = await rowFor(name);
      const requestStart = harness.cloudRequests.length;
      choose(row, "Reconnect");

      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText("synthetic refusal detail")).toBeNull();
      expect(connectorReturnSteps(harness, requestStart)).toEqual([
        "GET capabilities",
        `POST ${provider}/prepare`,
        ...(stage === "start" ? [`POST ${provider}/start`] : []),
      ]);
      expect(runtime.opened).toEqual([]);
      expect(legacyStartRequests(harness)).toEqual([]);
    },
  );

  it("never opens a Jira authorization URL returned on GitLab's origin, and cancels the attempt without a second start", async () => {
    const { harness, name } = mountDirectRow("atlassian");
    const { wire, runtime } = await mountConnectorReturns(harness, {
      start: (call) =>
        wireEnvelope(
          call,
          {
            kind: "authorize",
            url: "https://gitlab.com/oauth/authorize?state=wrong-provider",
            launchNonce: WIRE_LAUNCH_NONCE,
          },
          WIRE_PHASE_ID,
        ),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await rowFor(name);
    const requestStart = harness.cloudRequests.length;
    choose(row, "Reconnect");

    await waitFor(() =>
      expect(connectorReturnSteps(harness, requestStart)).toEqual([
        "GET capabilities",
        "POST jira/prepare",
        "POST jira/start",
        "POST status",
        "POST cancel",
      ]),
    );
    await waitForOffer(() =>
      expect(offeredBy(row)).toEqual(["Try again", "Dismiss"]),
    );
    expect(runtime.opened).toEqual([]);
    expect(wire.starts()).toHaveLength(1);
    expect(runtime.saved()).toEqual([]);
  });
});

describe("Slack consent for incomplete direct service rows", () => {
  it("prepares combined Slack consent when events are already connected but tools are absent", async () => {
    negotiateMethods(ALL_METHODS);
    const installKey = "99999999-9999-4999-8999-999999999999";
    const snapshot = {
      tools: null,
      install: {
        installKey,
        ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        credentialRevision: 4,
      },
    } as const;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "slack",
            tools: { status: "disconnected", serverId: null },
            events: {
              status: "connected",
              installs: [
                {
                  id: installKey,
                  environmentId: "env-a",
                  provider: "slack",
                  vendorAccountId: null,
                  vendorAccountLabel: null,
                  botAddress: null,
                  status: "connected",
                  statusReason: null,
                },
              ],
            },
            actionSnapshot: snapshot,
          },
        ],
      }),
    }));
    const { wire, runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await rowFor("Slack");
    expect(within(row).getByRole("button", { name: "Reconnect" })).toBeTruthy();
    choose(row, "Reconnect");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.prepares().at(0)).toMatchObject({
      provider: "slack",
      body: {
        purpose: "install",
        selection: {
          catalogueId: "slack",
          part: "combined",
          serverId: null,
          offer: { tools: "disconnected", events: "connected" },
          actionSnapshot: snapshot,
        },
      },
    });
    expect(
      authnWritesSince(harness, 0).some((write) =>
        write.path.endsWith("/mcp-servers"),
      ),
    ).toBe(false);
    expect(legacyStartRequests(harness)).toEqual([]);
  });
});

describe("Slack return refreshes", () => {
  const SLACK_INSTALL_KEY = "99999999-9999-4999-8999-999999999999";
  const CONNECTED_SNAPSHOT = {
    tools: null,
    install: {
      installKey: SLACK_INSTALL_KEY,
      ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      credentialRevision: 1,
    },
  } as const;

  /** An empty team with Slack's own events disconnected; `connect` flips the combined read. */
  async function mountSlack() {
    negotiateMethods(ALL_METHODS);
    let connected = false;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          connected
            ? {
                catalogueId: "slack",
                tools: null,
                events: {
                  status: "connected",
                  installs: [
                    {
                      id: SLACK_INSTALL_KEY,
                      environmentId: "env-a",
                      provider: "slack",
                      vendorAccountId: null,
                      vendorAccountLabel: null,
                      botAddress: null,
                      status: "connected",
                      statusReason: null,
                    },
                  ],
                },
                actionSnapshot: CONNECTED_SNAPSHOT,
              }
            : {
                catalogueId: "slack",
                tools: null,
                events: { status: "disconnected", installs: [] },
                actionSnapshot: EMPTY_ACTION_SNAPSHOT,
              },
        ],
      }),
    }));
    const returns = await mountConnectorReturns(harness, {
      attempt: (call, operation) =>
        operation === "status" && connected
          ? wireEnvelope(
              call,
              {
                kind: "connected",
                actionSnapshot: CONNECTED_SNAPSHOT,
                githubLink: null,
              },
              WIRE_PHASE_ID,
            )
          : null,
    });
    const statusReads = () =>
      returns.wire.attemptCalls().filter((call) => call.operation === "status")
        .length;
    return {
      harness,
      ...returns,
      bot: mountBotConnectorReads(),
      statusReads,
      connect: () => {
        connected = true;
      },
    };
  }

  async function pressSlackConnect(
    runtimeOpened: readonly string[],
  ): Promise<void> {
    const row = await rowFor("Slack");
    const opened = runtimeOpened.length;
    choose(row, "Connect");
    await waitFor(() => expect(runtimeOpened).toHaveLength(opened + 1));
    await waitForReturnIdle(connectorNamed("Slack"));
  }

  function returnToWindow(): void {
    act(() => {
      refreshConnectorReturns();
    });
  }

  it("refreshes bot connector settings exactly once, on the status read that reports Slack connected", async () => {
    const { harness, bot, connect, runtime, wire, statusReads } =
      await mountSlack();
    render(
      <>
        <EnvironmentMcpServersPage />
        <bot.Probe />
      </>,
      { wrapper: withRouter(harness) },
    );
    await waitFor(() => expect(bot.reads()).toBe(1));
    await pressSlackConnect(runtime.opened);
    expect(wire.prepares()).toHaveLength(1);
    expect(bot.reads()).toBe(1);

    // An early return to the window reads the attempt, still waiting: the
    // wait stays and the bot's reads are untouched.
    returnToWindow();
    await waitFor(() => expect(statusReads()).toBe(1));
    expect(bot.reads()).toBe(1);
    expect(
      within(await rowFor("Slack")).getByText(
        /^Finish connecting in your browser/u,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/admin\?/u)).toBeNull();
    expect(wire.starts()).toHaveLength(1);

    // The completing return, once the status read says connected, is the one
    // that refreshes the bot's connector settings -- exactly once.
    connect();
    returnToWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Slack"))).toContain(
        "Disconnect for Acme",
      ),
    );
    // The attempt is gone: a further return reads nothing and refreshes nothing.
    // No owner is left to read: a return to the window has nothing to send.
    expect(returnView(connectorKey("env-a", "slack", null))).toBeNull();
    const reads = statusReads();
    returnToWindow();
    expect(statusReads()).toBe(reads);
    expect(bot.reads()).toBe(2);
    expect(runtime.saved()).toEqual([]);
  });
});

describe("Slack with tools only", () => {
  it("disconnects tools through MCP when direct events are hidden", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "slack",
    );
    if (entry === undefined)
      throw new Error("Slack is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: entry.id,
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const actionSnapshot = {
      tools: {
        serverId: SELECTED_TOOLS_SERVER_ID,
        updatedAt: "2026-12-12T09:21:00.000Z",
      },
      install: null,
    } as const;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "slack",
            tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            events: null,
            actionSnapshot,
          },
        ],
      }),
    }));
    const disconnectPath = `${BASE}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/disconnect`;
    harness.cloudResponses.set(`POST ${disconnectPath}`, () => ({
      status: 200,
      text: JSON.stringify({
        server: oauthAuthnServer(declaration, "DISCONNECTED", false),
      }),
    }));
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() =>
      expect(offeredBy(serverRow("Slack"))).toEqual([
        "Tools",
        "Disconnect for Acme",
      ]),
    );
    choose(serverRow("Slack"), "Disconnect for Acme");
    confirmDisconnect();
    await waitFor(() =>
      expect(
        harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname === disconnectPath,
        ),
      ).toHaveLength(1),
    );
    expect(
      harness.cloudRequests.find(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname === disconnectPath,
      )?.body,
    ).toEqual({ catalogueId: "slack", actionSnapshot });
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname.endsWith(
            "/connector-services/slack/disconnect",
          ),
      ),
    ).toBe(false);
  });
});

describe("direct provider write conflicts", () => {
  it("refreshes after a Jira prepare conflict and never resends without another press", async () => {
    negotiateMethods(ALL_METHODS);
    const firstSnapshot = { tools: null, install: null } as const;
    const freshSnapshot = {
      tools: null,
      install: {
        installKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        ownershipGeneration: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        credentialRevision: 12,
      },
    } as const;
    let refreshed = false;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "atlassian",
            tools: null,
            events: refreshed
              ? {
                  status: "awaiting_approval",
                  installs: [
                    {
                      id: freshSnapshot.install.installKey,
                      environmentId: "env-a",
                      provider: "jira",
                      vendorAccountId: null,
                      vendorAccountLabel: null,
                      botAddress: null,
                      status: "awaiting_approval",
                      statusReason: "approval pending",
                    },
                  ],
                }
              : { status: "disconnected", installs: [] },
            actionSnapshot: refreshed ? freshSnapshot : firstSnapshot,
          },
        ],
      }),
    }));
    let prepares = 0;
    const { wire, runtime } = await mountConnectorReturns(harness, {
      prepare: () => {
        prepares += 1;
        if (prepares > 1) return null;
        refreshed = true;
        return wireRefusal(409, "revision_conflict", null);
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await rowFor("Atlassian (Jira, Confluence)");
    choose(row, "Connect");
    await screen.findByText(revisionConflictLine("Jira"));
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);

    await press("Atlassian (Jira, Confluence)", "Try again");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await waitFor(() =>
      expect(screen.queryByText(revisionConflictLine("Jira"))).toBeNull(),
    );
    expect(preparedSelections(wire)).toMatchObject([
      { offer: { events: "disconnected" }, actionSnapshot: firstSnapshot },
      { offer: { events: "awaiting_approval" }, actionSnapshot: freshSnapshot },
    ]);
    expect(wire.starts()).toHaveLength(1);
  });
});

describe("direct provider continuation after tools OAuth", () => {
  it.each([
    {
      label: "matching",
      selectedServerId: SELECTED_TOOLS_SERVER_ID,
      expected: true,
    },
    {
      label: "mismatched",
      selectedServerId: "550e8400-e29b-41d4-a716-446655440001",
      expected: false,
    },
  ])(
    "starts the Jira events part from the fresh row only when the returned tools server still matches ($label)",
    async ({ selectedServerId, expected }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "atlassian",
      );
      if (entry === undefined)
        throw new Error("Atlassian is missing from the catalogue.");
      const declaration = declaredServer({
        serverId: SELECTED_TOOLS_SERVER_ID,
        name: entry.id,
        url: entry.url,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const firstSnapshot = toolsSnapshotAt("2026-12-12T09:30:00.000Z");
      const returnedSnapshot = toolsSnapshotFor(
        selectedServerId,
        "2026-12-12T09:31:00.000Z",
      );
      let toolsConnected = false;
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [declaration], hostServers: [] }),
      );
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
        status: 200,
        text: JSON.stringify({
          servers: [
            toolsConnected
              ? connectedServer(declaration, returnedSnapshot.tools.updatedAt)
              : oauthAuthnServer(declaration, "DISCONNECTED", false),
          ],
        }),
      }));
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "atlassian",
              tools: {
                status: toolsConnected ? "connected" : "disconnected",
                serverId: toolsConnected
                  ? selectedServerId
                  : SELECTED_TOOLS_SERVER_ID,
              },
              events: { status: "disconnected", installs: [] },
              actionSnapshot: toolsConnected ? returnedSnapshot : firstSnapshot,
            },
          ],
        }),
      }));
      const { wire, runtime } = await mountConnectorReturns(harness, {
        attempt: (call, operation) =>
          operation === "status" && toolsConnected
            ? wireEnvelope(
                call,
                {
                  kind: "connected",
                  actionSnapshot: returnedSnapshot,
                  githubLink: null,
                },
                WIRE_PHASE_ID,
              )
            : null,
      });

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const row = await rowFor("Atlassian (Jira, Confluence)");
      choose(row, "Connect");
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expect(wire.prepares().at(0)).toMatchObject({
        provider: "mcp",
        body: {
          purpose: "tools",
          selection: {
            catalogueId: "atlassian",
            part: "tools",
            serverId: SELECTED_TOOLS_SERVER_ID,
            actionSnapshot: firstSnapshot,
          },
        },
      });

      await waitForReturnIdle(connectorNamed("Atlassian (Jira, Confluence)"));
      toolsConnected = true;
      act(() => {
        refreshConnectorReturns();
      });

      if (expected) {
        await waitFor(() => expect(wire.prepares()).toHaveLength(2));
        expect(connectorHandOver).toHaveBeenCalledWith("env-a");
        expect(wire.prepares()[1]).toMatchObject({
          provider: "jira",
          body: {
            purpose: "install",
            selection: {
              catalogueId: "atlassian",
              part: "events",
              serverId: null,
              offer: { tools: "connected", events: "disconnected" },
              actionSnapshot: returnedSnapshot,
            },
          },
        });
        await waitFor(() => expect(runtime.opened).toHaveLength(2));
      } else {
        expect(
          await screen.findByText(revisionConflictLine("Jira")),
        ).toBeTruthy();
        expect(wire.prepares()).toHaveLength(1);
        expect(connectorHandOver).not.toHaveBeenCalled();
        expect(runtime.opened).toHaveLength(1);
      }
      expect(legacyStartRequests(harness)).toEqual([]);
    },
  );
});

describe("GitHub beside the generic direct connectors", () => {
  /** The page over one GitHub row of the combined read, with the connect-return wire served. */
  async function mountGithubRead(connector: unknown) {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [],
        hostServers: [],
        providers: ["codex"],
      }),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ connectors: [connector] }),
    }));
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [] }),
    }));
    const { wire } = await mountConnectorReturns(harness, {});
    return { harness, wire };
  }

  /** The GitHub list item, found as the GitHub test finds it. */
  async function githubItem(): Promise<HTMLElement> {
    return waitFor(() => {
      const item = screen.getByText("GitHub", { exact: true }).closest("li");
      if (!item) throw new Error("Waiting for the GitHub list item.");
      return item;
    });
  }

  function servicesReads(harness: TeamPageHarness): number {
    return harness.cloudRequests.filter(
      (request) =>
        request.method === "GET" &&
        new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
    ).length;
  }

  it("offers the released GitHub row no generic Connect and sends nothing to the connect-return wire", async () => {
    const { harness, wire } = await mountGithubRead(releasedGithubRow());

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const github = await githubItem();

    // The row rendered as unavailable, so the absent buttons are not vacuous.
    expect(
      await within(github).findByText(GITHUB_ACCOUNT_COPY.unavailable),
    ).toBeTruthy();
    for (const name of [GITHUB_ACCOUNT_COPY.connect, GITHUB_ACCOUNT_COPY.add]) {
      expect(within(github).queryByRole("button", { name })).toBeNull();
    }
    // Nor in its "⋯", which it doesn't have.
    expect(offeredBy(github)).toEqual([]);
    expect(servicesReads(harness)).toBeGreaterThan(0);
    expect(wire.capabilityReads()).toBe(0);
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(connectorReturnSteps(harness, 0)).toEqual([]);
    expect(legacyStartRequests(harness)).toEqual([]);
  });

  it("disconnects a GitHub account through its own link route and never through the generic service route", async () => {
    const account = githubAccount(1, {});
    const { harness, wire } = await mountGithubRead(
      githubRow([account], false),
    );
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(account.linkId)}`,
      () => ({ status: 200, text: JSON.stringify({ status: "disconnected" }) }),
    );

    // The Disconnect question is one of GitHub's windows, which take the theme.
    render(
      <ThemeProvider>
        <EnvironmentMcpServersPage />
      </ThemeProvider>,
      { wrapper: withRouter(harness) },
    );
    const github = await githubItem();
    const line = within(github)
      .getByRole("button", { name: "More for octo-1" })
      .closest("li");
    if (line === null) throw new Error("octo-1 has no line.");
    chooseDisconnect(line);
    confirmDisconnect();

    const posts = () =>
      harness.cloudRequests.filter((request) => request.method === "POST");
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [disconnect] = posts();
    expect(new URL(disconnect.url).pathname).toBe(
      GITHUB_PATHS.disconnect(account.linkId),
    );
    expect(disconnect.body).toEqual({
      ownershipGeneration: account.ownershipGeneration,
      revision: account.revision,
    });
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
  });
});

describe("Settings gate while a connection attempt is active", () => {
  const LIST_PATH = `${BASE}/mcp-servers`;
  const FAILED_READ = /Couldn't read .*connectors\./u;
  const SIGN_IN_CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/u;

  function SettingsAs(props: { readonly source: ConfigurationSource }) {
    return (
      <ConfigurationSourceContext.Provider value={props.source}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    );
  }

  /** The list answers as the page's first read did until a test fails it. */
  interface ListRead {
    failing: { readonly status: number; readonly body: unknown } | null;
    /** The reads the failing answer served. */
    failed: number;
  }

  /** A Linear row whose press is waiting, over a list read the test can fail. */
  async function pressedLinear(overrides: Partial<ConnectorReturnWireOptions>) {
    const { harness, name } = mountDirectRow("linear");
    const served = harness.cloudResponses.get(`GET ${LIST_PATH}`);
    if (served === undefined)
      throw new Error("The list answer was not served.");
    const read: ListRead = { failing: null, failed: 0 };
    harness.cloudResponses.set(`GET ${LIST_PATH}`, (request) => {
      if (read.failing === null) return served(request);
      read.failed += 1;
      return {
        status: read.failing.status,
        text: JSON.stringify(read.failing.body),
      };
    });
    const { wire, runtime } = await mountConnectorReturns(harness, overrides);
    const view = render(<SettingsAs source={poolSource("editor")} />, {
      wrapper: withRouter(harness),
    });
    const row = await rowFor(name);
    choose(row, "Reconnect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(
      await within(row).findByText(/^Finish connecting in your browser/u),
    ).toBeTruthy();
    await waitForReturnIdle(row);
    return { harness, wire, read, view, name };
  }

  async function failList(
    harness: TeamPageHarness,
    read: ListRead,
    failing: NonNullable<ListRead["failing"]>,
  ): Promise<void> {
    read.failing = failing;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.mcpServers.list"),
      });
    });
    await waitFor(() => expect(read.failed).toBeGreaterThan(0));
  }

  const SERVER_ERROR = { status: 500, body: { code: "RPC_ERROR" } } as const;

  function cancelPosts(harness: TeamPageHarness): string[] {
    return harness.cloudRequests.flatMap((request) => {
      const path = new URL(request.url).pathname;
      return request.method === "POST" &&
        /\/connector-returns\/[^/]+\/cancel$/u.test(path)
        ? [path]
        : [];
    });
  }

  function expectGateWithoutAttemptDetails(): void {
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Having trouble?" }),
    ).toBeNull();
    expect(document.body.textContent).not.toMatch(SIGN_IN_CODE);
    expect(screen.queryByText("Linear", { exact: true })).toBeNull();
  }

  it("keeps one Cancel for the active owner when the list read fails, and cancels once", async () => {
    const { harness, wire, read } = await pressedLinear({});

    await failList(harness, read, SERVER_ERROR);

    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    expectGateWithoutAttemptDetails();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    fireEvent.click(cancel);
    await waitFor(() => expect(cancelPosts(harness)).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    // The pressed button is gone from the page; pressing it again sends nothing.
    fireEvent.click(cancel);
    expect(
      wire.attemptCalls().filter((call) => call.operation === "cancel"),
    ).toHaveLength(1);
    expect(cancelPosts(harness)).toHaveLength(1);
    expect(screen.getByText(FAILED_READ)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows the normal waiting controls once Retry recovers the list", async () => {
    const { harness, wire, read, name } = await pressedLinear({});
    await failList(harness, read, SERVER_ERROR);
    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);

    read.failing = null;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    const row = await rowFor(name);
    expect(
      await within(row).findByText(/^Finish connecting in your browser/u),
    ).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByText(FAILED_READ)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(
      wire.attemptCalls().filter((call) => call.operation === "cancel"),
    ).toEqual([]);
  });

  it("offers no Cancel once the editor loses the role, and sends no cancel", async () => {
    const { harness, wire, read, view } = await pressedLinear({});
    await failList(harness, read, SERVER_ERROR);
    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);

    view.rerender(<SettingsAs source={poolSource("viewer")} />);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    expectGateWithoutAttemptDetails();
    expect(
      wire.attemptCalls().filter((call) => call.operation === "cancel"),
    ).toEqual([]);
    expect(cancelPosts(harness)).toEqual([]);
  });

  it("offers no Cancel for another environment's failed list, and sends no cancel", async () => {
    const { harness, wire, read, view } = await pressedLinear({});
    await failList(harness, read, SERVER_ERROR);
    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    const other = { reads: 0 };
    const otherBase = "/api/v3/environments/env-b";
    for (const path of ["mcp-servers", "connector-services"]) {
      harness.cloudResponses.set(`GET ${otherBase}/${path}`, () => {
        other.reads += 1;
        return { status: 500, text: JSON.stringify(SERVER_ERROR.body) };
      });
    }

    const team = poolSource("editor");
    if (team.kind !== "pool")
      throw new Error("The team configuration is a pool source.");
    const otherEnvironment: ConfigurationSource = {
      ...team,
      environmentId: "env-b",
      roomId: "room-b",
    };
    view.rerender(<SettingsAs source={otherEnvironment} />);

    await waitFor(() => expect(other.reads).toBeGreaterThan(0));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    expectGateWithoutAttemptDetails();
    expect(
      wire.attemptCalls().filter((call) => call.operation === "cancel"),
    ).toEqual([]);
    expect(cancelPosts(harness)).toEqual([]);
  });

  it.each([
    { status: 403, code: "E_ROLE_FORBIDDEN" },
    { status: 403, code: "E_ENVIRONMENT_NOT_A_MEMBER" },
    { status: 401, code: "UNAUTHORIZED" },
  ] as const)(
    "offers no Cancel when the list read is refused with $code, and sends no cancel",
    async ({ status, code }) => {
      const { harness, wire, read } = await pressedLinear({});
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();

      await failList(harness, read, { status, body: { code } });

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
      );
      expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
      expect(
        screen.queryByText("Finish connecting in your browser"),
      ).toBeNull();
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toEqual([]);
      expect(cancelPosts(harness)).toEqual([]);
    },
  );

  it("drops the Cancel when its request fails during the outage, and restores the controls once the list recovers", async () => {
    const outage = { on: false };
    const { harness, wire, read, name } = await pressedLinear({
      attempt: () =>
        outage.on ? wireRefusal(503, "broker_unavailable", null) : null,
    });
    await failList(harness, read, SERVER_ERROR);
    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    const cancel = screen.getByRole("button", { name: "Cancel" });

    const statusReads = () =>
      wire.attemptCalls().filter((call) => call.operation === "status").length;
    const statusBefore = statusReads();
    outage.on = true;
    fireEvent.click(cancel);
    await waitFor(() => expect(cancelPosts(harness)).toHaveLength(1));
    // The cancel and its reconcile run in one mutation; settle on its idle edge.
    await waitFor(() =>
      expect(
        harness.queryClient.isMutating({
          mutationKey: environmentMutationKeys.connectorReturn(),
        }),
      ).toBe(0),
    );
    expect(statusReads() - statusBefore).toBe(1);

    // A dead button is the bug: no Cancel remains, the failure and Retry stay.
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByText(FAILED_READ)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    fireEvent.click(cancel);
    expect(cancelPosts(harness)).toHaveLength(1);

    outage.on = false;
    read.failing = null;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    // The cancel never answered, so the row is not waiting yet: it checks.
    const row = await rowFor(name);
    await waitFor(() => expect(standingOf(row)).toBe("Checking Linear"));
    expect(screen.queryByText(FAILED_READ)).toBeNull();
    const idle = within(row).getByRole("button", { name: "Cancel" });
    expect(idle).toHaveProperty("disabled", true);
    fireEvent.click(idle);
    expect(cancelPosts(harness)).toHaveLength(1);
    await userEvent.click(within(row).getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(standingOf(row)).toBe("Couldn't cancel"));
    expect(
      within(row).getByRole("button", { name: "Cancel again" }),
    ).toBeTruthy();
    expect(
      wire.attemptCalls().filter((call) => call.operation === "cancel"),
    ).toHaveLength(1);
  });

  it("names each Cancel while two attempts are active, and cancels only the pressed one", async () => {
    negotiateMethods(ALL_METHODS);
    const entries = [
      {
        catalogueId: "linear",
        provider: "linear",
        serverId: SELECTED_TOOLS_SERVER_ID,
      },
      {
        catalogueId: "atlassian",
        provider: "jira",
        serverId: "880e8400-e29b-41d4-a716-446655440008",
      },
    ].map((row) => {
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === row.catalogueId,
      );
      if (entry === undefined)
        throw new Error(`${row.catalogueId} is missing from the catalogue.`);
      const declaration = declaredServer({
        serverId: row.serverId,
        name: entry.id,
        url: entry.url,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      return { ...row, entry, declaration };
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => entries.map((row) => row.declaration),
        hostServers: [],
      }),
    );
    const read: ListRead = { failing: null, failed: 0 };
    harness.cloudResponses.set(`GET ${LIST_PATH}`, () => {
      if (read.failing !== null) {
        read.failed += 1;
        return { status: 500, text: JSON.stringify(read.failing.body) };
      }
      return {
        status: 200,
        text: JSON.stringify({
          servers: entries.map((row) =>
            oauthAuthnServer(row.declaration, "CONNECTED", true),
          ),
        }),
      };
    });
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: entries.map((row) => ({
          catalogueId: row.catalogueId,
          tools: { status: "connected", serverId: row.serverId },
          events: { status: "disconnected", installs: [] },
          actionSnapshot: {
            tools: {
              serverId: row.serverId,
              updatedAt: "2026-12-12T09:10:00.000Z",
            },
            install: null,
          },
        })),
      }),
    }));
    const { wire, runtime } = await mountConnectorReturns(harness, {});
    render(<SettingsAs source={poolSource("editor")} />, {
      wrapper: withRouter(harness),
    });
    for (const [index, row] of entries.entries()) {
      const item = await rowFor(row.entry.name);
      choose(item, "Reconnect");
      await waitFor(() => expect(runtime.opened).toHaveLength(index + 1));
      expect(
        await within(item).findByText(/^Finish connecting in your browser/u),
      ).toBeTruthy();
      await waitForReturnIdle(item);
    }

    await failList(harness, read, SERVER_ERROR);
    expect(await screen.findByText(FAILED_READ)).toBeTruthy();
    const [first, second] = entries;
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    const firstCancel = screen.getByRole("button", {
      name: `Cancel ${first.entry.name}`,
    });
    expect(
      screen.getByRole("button", { name: `Cancel ${second.entry.name}` }),
    ).toBeTruthy();

    fireEvent.click(firstCancel);

    const attemptOf = (provider: string): string => {
      const attempt = wire
        .prepares()
        .find((call) => call.provider === provider)?.attemptId;
      if (attempt === undefined || attempt === null)
        throw new Error(`${provider} never prepared an attempt.`);
      return attempt;
    };
    await waitFor(() =>
      expect(cancelPosts(harness)).toEqual([
        `${BASE}/connector-returns/${attemptOf(first.provider)}/cancel`,
      ]),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: `Cancel ${first.entry.name}` }),
      ).toBeNull(),
    );
    // With one owner left the button is the plain "Cancel" again.
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: `Cancel ${second.entry.name}` }),
    ).toBeNull();
    expect(cancelPosts(harness)).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(cancelPosts(harness)).toEqual([
        `${BASE}/connector-returns/${attemptOf(first.provider)}/cancel`,
        `${BASE}/connector-returns/${attemptOf(second.provider)}/cancel`,
      ]),
    );
  });
});

describe("Jira site choice while its request is pending", () => {
  it("shows progress, keeps the labels and leaves Cancel available", async () => {
    const SPINNER = '[data-testid="muted-agent-spinner"]';
    const { harness, name } = mountDirectRow("atlassian");
    const held = Promise.withResolvers<void>();
    await mountConnectorReturns(harness, {
      start: (call) =>
        wireEnvelope(
          call,
          {
            kind: "choose-site",
            sites: [
              {
                cloudId: "cloud-1",
                name: "Example Jira",
                url: "https://example.atlassian.net",
              },
            ],
          },
          WIRE_PHASE_ID,
        ),
      attempt: (call, operation) =>
        operation === "choose"
          ? held.promise.then(() =>
              wireEnvelope(call, { kind: "cancelled" }, WIRE_PHASE_ID),
            )
          : null,
    });
    const chooseRequests = () =>
      harness.cloudRequests.filter(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname.endsWith("/choose"),
      );

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await rowFor(name);
    choose(row, "Reconnect");
    expect(await within(row).findByText("Choose a Jira site")).toBeTruthy();
    // The row's own line spins while it waits for the choice.
    expect(row.querySelectorAll(SPINNER)).toHaveLength(1);

    await userEvent.click(
      within(row).getByRole("button", { name: "Example Jira" }),
    );
    await waitFor(() => expect(chooseRequests()).toHaveLength(1));

    expect(row.querySelectorAll(SPINNER)).toHaveLength(2);
    expect(
      within(row).getByRole("button", { name: "Example Jira" }),
    ).toHaveProperty("disabled", true);
    expect(within(row).getByRole("button", { name: "Cancel" })).toHaveProperty(
      "disabled",
      false,
    );

    held.resolve();
    await waitFor(() => expect(row.querySelector(SPINNER)).toBeNull());
    expect(chooseRequests()).toHaveLength(1);
  });
});
