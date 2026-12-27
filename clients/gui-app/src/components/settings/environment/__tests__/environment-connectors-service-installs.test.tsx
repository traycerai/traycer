import { withRouter } from "@/__tests__/connector-router";
import {
  BASE,
  legacyStartRequests,
  rowFor,
  listName,
  waitForReturnIdle,
} from "./environment-connectors-direct-support";
import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
  openConnectorAuthorization,
  serverRow,
} from "./environment-mcp-servers-test-support";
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
import { describe, expect, it } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { refreshConnectorReturns } from "../connector-return-broker";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
} from "./mcp-skills-test-support";
import {
  HELD_INSTALL_SNAPSHOT,
  mountHeldServiceRow,
  press,
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  serviceOnlyCases,
  SELECTED_TOOLS_SERVER_ID,
  CONNECTOR_SERVICES_PATH,
  TOOLS_ACTION_SNAPSHOT,
  EMPTY_ACTION_SNAPSHOT,
  confirmDisconnect,
  pageReadsUnderWay,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  connectorsNamed,
  expectTile,
  isTile,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

describe("environment-scoped service-only connector rows", () => {
  it("hides absent event providers and gives a connected Notion row its tools and Disconnect alone", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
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
      handlers({
        servers: () => [declaration],
        hostServers: [hostMcpServer("notion", ["search"])],
      }),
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
            catalogueId: "notion",
            tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            events: null,
            actionSnapshot: TOOLS_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() =>
      expect(offeredBy(serverRow("Notion"))).toEqual(["Tools", "Disconnect"]),
    );
    expect(screen.queryByText("Discord", { exact: true })).toBeNull();
    expect(connectorsNamed("Teams")).toEqual([]);
    const row = serverRow("Notion");
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(within(row).queryByText(/Enabled ·/u)).toBeNull();

    choose(row, "Tools");
    expect(
      await within(row).findByRole("switch", { name: "Notion Search" }),
    ).toBeTruthy();
    expect(within(row).queryByText(/Enabled ·/u)).toBeNull();
    expect(legacyStartRequests(harness)).toEqual([]);
  });

  it.each(serviceOnlyCases)(
    "$catalogueId prepares the rendered empty snapshot, waits for its return, and disconnects with the returned install version",
    async ({ catalogueId, provider, installKey }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_SERVICE_ONLY_CATALOGUE.find(
        (candidate) => candidate.id === catalogueId,
      );
      if (entry === undefined)
        throw new Error(
          `${catalogueId} is missing from the service catalogue.`,
        );
      const installedSnapshot = {
        tools: null,
        install: {
          installKey,
          ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
          credentialRevision: 7,
        },
      } as const;
      let installed = false;
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [], hostServers: [] }),
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId,
              tools: null,
              events: installed
                ? {
                    status: "connected",
                    installs: [
                      {
                        id: installKey,
                        environmentId: "env-a",
                        provider,
                        vendorAccountId: null,
                        vendorAccountLabel: null,
                        botAddress: null,
                        status: "connected",
                        statusReason: null,
                      },
                    ],
                  }
                : { status: "disconnected", installs: [] },
              actionSnapshot: installed
                ? installedSnapshot
                : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        }),
      }));
      const { wire, runtime } = await mountConnectorReturns(harness, {
        attempt: (call, operation) =>
          operation === "status" && installed
            ? wireEnvelope(
                call,
                {
                  kind: "connected",
                  actionSnapshot: installedSnapshot,
                  githubLink: null,
                },
                WIRE_PHASE_ID,
              )
            : null,
      });
      harness.cloudResponses.set(
        `POST ${BASE}/connector-services/${catalogueId}/disconnect`,
        (request) => {
          expect(request.body).toEqual({ actionSnapshot: installedSnapshot });
          installed = false;
          return {
            status: 200,
            text: JSON.stringify({ status: "disconnected" }),
          };
        },
      );

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const name = listName(entry);
      const row = await rowFor(name);
      const requestStart = harness.cloudRequests.length;
      choose(row, "Connect");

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
          offer: { tools: null, events: "disconnected" },
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        },
      });
      await waitFor(() =>
        expect(standingOf(connectorNamed(name))).toMatch(
          /^Finish connecting in your browser/u,
        ),
      );
      await waitForReturnIdle(connectorNamed(name));

      // The connected answer comes from a status read; the row only turns
      // Connected once a fresh list names the install.
      installed = true;
      act(() => {
        refreshConnectorReturns();
      });
      await press(name, "Disconnect");
      confirmDisconnect();
      await waitFor(() =>
        expect(
          authnWritesSince(harness, requestStart).filter(
            (write) =>
              write.path ===
              `${BASE}/connector-services/${catalogueId}/disconnect`,
          ),
        ).toHaveLength(1),
      );
      expect(
        authnWritesSince(harness, requestStart).some((write) =>
          write.path.endsWith("/mcp-servers"),
        ),
      ).toBe(false);
      expect(legacyStartRequests(harness)).toEqual([]);
    },
  );

  it("disconnects an installed service with its exact snapshot", async () => {
    negotiateMethods(ALL_METHODS);
    const catalogueId = "discord";
    const provider = "discord";
    const installKey = "11111111-1111-4111-8111-111111111111";
    const snapshot = {
      tools: null,
      install: {
        installKey,
        ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
        credentialRevision: 7,
      },
    } as const;
    let connected = true;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId,
            tools: null,
            events: connected
              ? {
                  status: "connected",
                  installs: [
                    {
                      id: installKey,
                      environmentId: "env-a",
                      provider,
                      vendorAccountId: null,
                      vendorAccountLabel: null,
                      botAddress: null,
                      status: "connected",
                      statusReason: null,
                    },
                  ],
                }
              : { status: "disconnected", installs: [] },
            actionSnapshot: connected
              ? snapshot
              : { tools: null, install: null },
          },
        ],
      }),
    }));
    harness.cloudResponses.set(
      `POST ${BASE}/connector-services/${catalogueId}/disconnect`,
      (request) => {
        expect(request.body).toEqual({ actionSnapshot: snapshot });
        connected = false;
        return {
          status: 200,
          text: JSON.stringify({ status: "disconnected" }),
        };
      },
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const listItem = await rowFor("Discord");
    choose(listItem, "Disconnect");
    confirmDisconnect();
    await waitForOffer(() => expectTile("Discord"));
    expect(
      harness.cloudRequests.filter(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname.endsWith(
            `/connector-services/${catalogueId}/disconnect`,
          ),
      ),
    ).toHaveLength(1);
  });
});

const TEAMS_ADD_URL =
  "https://teams.microsoft.com/l/app/7c9e6679-7425-40de-944b-e07fc1f90ae7?tenantId=tenant-1";

function serviceReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" &&
      new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
  ).length;
}

const PENDING_ACTIONS = ["Add to a team", "Reconnect", "Disconnect"];

describe("the Teams row's add-to-team link", () => {
  it("is offered beside Reconnect while no team has the app, opens outside the app and writes nothing, beside a Disconnect that ends the service", async () => {
    const { harness } = mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    const row = await rowFor("Teams");
    expect(offeredBy(row)).toEqual(PENDING_ACTIONS);
    expect(isTile(row)).toBe(false);
    const requestStart = harness.cloudRequests.length;

    await userEvent.click(
      within(row).getByRole("button", { name: "Add to a team" }),
    );
    // "app" is a kind that always leaves for the outside browser.
    expect(openConnectorAuthorization.mock.calls).toEqual([
      [TEAMS_ADD_URL, "app", expect.anything()],
    ]);
    expect(authnWritesSince(harness, requestStart)).toEqual([]);

    choose(row, "Disconnect");
    confirmDisconnect();
    await waitForOffer(() => expectTile("Teams"));
    expect(authnWritesSince(harness, requestStart)).toEqual([
      {
        method: "POST",
        path: `${BASE}/connector-services/teams/disconnect`,
        body: { actionSnapshot: HELD_INSTALL_SNAPSHOT },
      },
    ]);
  });

  it("starts the Teams sign-in from Reconnect on a pending row that has the link", async () => {
    const { harness } = mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {});
    const row = await rowFor("Teams");
    const requestStart = harness.cloudRequests.length;

    choose(row, "Reconnect");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(connectorReturnSteps(harness, requestStart)).toEqual([
      "GET capabilities",
      "POST teams/prepare",
      "POST teams/start",
    ]);
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "install",
      selection: {
        catalogueId: "teams",
        part: "events",
        offer: { events: "awaiting_approval" },
        actionSnapshot: HELD_INSTALL_SNAPSHOT,
      },
    });
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });

  it.each([
    { provider: "teams" as const, name: "Teams", addUrl: TEAMS_ADD_URL },
    { provider: "sentry" as const, name: "Sentry", addUrl: null },
  ])(
    "stops showing $name's waiting attempt as soon as a fresh service read sees the external connection",
    async ({ provider, name, addUrl }) => {
      const { harness, connect } = mountHeldServiceRow({
        provider,
        status: "connected",
        teamsAddUrl: addUrl,
        role: "editor",
        initiallyHeld: false,
      });
      const { runtime } = await mountConnectorReturns(harness, {});
      const row = await rowFor(name);

      choose(row, "Connect");
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      await waitFor(() =>
        expect(standingOf(connectorNamed(name))).toMatch(
          /^Finish connecting in your browser/u,
        ),
      );

      // The install is completed outside this app. The next authoritative
      // services read is the point at which this row can stop owning the wait.
      connect();
      await rereadServices(harness);

      await waitFor(() =>
        expect(offeredBy(connectorNamed(name))).not.toContain("Cancel"),
      );
      expect(standingOf(connectorNamed(name))).toContain("Connected");
      expect(runtime.saved()).toEqual([]);
    },
  );

  it("rereads the services on each window focus after Add to a team, and shows Teams connected", async () => {
    const { harness, connect } = mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    const row = await rowFor("Teams");
    await userEvent.click(
      within(row).getByRole("button", { name: "Add to a team" }),
    );
    await settled(harness);
    const reads = serviceReads(harness);

    fireEvent.focus(window);
    await settled(harness);
    expect(serviceReads(harness)).toBe(reads + 1);
    expect(offeredBy(await rowFor("Teams"))).toEqual(PENDING_ACTIONS);

    connect();
    fireEvent.focus(window);
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Teams"))).toEqual([
        "Add to a team",
        "Disconnect",
      ]),
    );
    await settled(harness);
    expect(isTile(await rowFor("Teams"))).toBe(false);
    expect(serviceReads(harness)).toBe(reads + 2);
  });

  it("stops rereading on window focus once the page closes", async () => {
    const { harness } = mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    const row = await rowFor("Teams");
    await userEvent.click(
      within(row).getByRole("button", { name: "Add to a team" }),
    );
    await settled(harness);
    const reads = serviceReads(harness);

    cleanup();
    fireEvent.focus(window);

    expect(pageReadsUnderWay(harness)).toBe(0);
    await settled(harness);
    expect(serviceReads(harness)).toBe(reads);
  });

  it("leaves a connected row its link and Disconnect", async () => {
    mountHeldServiceRow({
      provider: "teams",
      status: "connected",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    expect(offeredBy(await rowFor("Teams"))).toEqual([
      "Add to a team",
      "Disconnect",
    ]);
  });

  it("offers Reconnect and Disconnect on a waiting Teams row with no link, under Connected", async () => {
    mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: null,
      role: "editor",
    });
    const row = await rowFor("Teams");
    expect(offeredBy(row)).toEqual(["Reconnect", "Disconnect"]);
    expect(isTile(row)).toBe(false);
  });

  it("offers a viewer neither the link nor Disconnect", async () => {
    mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "viewer",
    });
    expect(offeredBy(await rowFor("Teams"))).toEqual([]);
  });
});

const awaitingApprovalDirectCases = [
  { catalogueId: "linear", provider: "linear" },
  { catalogueId: "gitlab", provider: "gitlab" },
  { catalogueId: "atlassian", provider: "jira" },
  { catalogueId: "pagerduty", provider: "pagerduty" },
  { catalogueId: "discord", provider: "discord" },
  { catalogueId: "teams", provider: "teams" },
] as const;

describe("explicit retry of pending direct installs", () => {
  it.each(awaitingApprovalDirectCases)(
    "prepares $provider again only after a user press, carrying its current rendered version",
    async ({ catalogueId, provider }) => {
      negotiateMethods(ALL_METHODS);
      const entry =
        CONNECTOR_CATALOGUE.find((candidate) => candidate.id === catalogueId) ??
        CONNECTOR_SERVICE_ONLY_CATALOGUE.find(
          (candidate) => candidate.id === catalogueId,
        );
      if (entry === undefined)
        throw new Error(`${catalogueId} is missing from the catalogue.`);
      const installKey =
        catalogueId === "discord"
          ? "dd0a1111-2222-4333-8444-555566667777"
          : "ee0a1111-2222-4333-8444-555566667777";
      const serviceOnly = provider === "discord" || provider === "teams";
      const actionSnapshot = {
        tools: serviceOnly
          ? null
          : {
              serverId: SELECTED_TOOLS_SERVER_ID,
              updatedAt: "2026-12-12T09:11:00.000Z",
            },
        install: {
          installKey,
          ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
          credentialRevision: 8,
        },
      } as const;
      const declaration = declaredServer({
        serverId: SELECTED_TOOLS_SERVER_ID,
        name: entry.id,
        url: "url" in entry ? entry.url : null,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => (serviceOnly ? [] : [declaration]),
          hostServers: [],
        }),
      );
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
        status: 200,
        text: JSON.stringify({
          servers: serviceOnly
            ? []
            : [oauthAuthnServer(declaration, "CONNECTED", true)],
        }),
      }));
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId,
              tools: serviceOnly
                ? null
                : { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
              events: {
                status: "awaiting_approval",
                installs: [
                  {
                    id: installKey,
                    environmentId: "env-a",
                    provider,
                    vendorAccountId: null,
                    vendorAccountLabel: null,
                    botAddress: null,
                    status: "awaiting_approval",
                    statusReason: "approval is still pending",
                  },
                ],
              },
              actionSnapshot,
            },
          ],
        }),
      }));
      const { wire, runtime } = await mountConnectorReturns(harness, {});

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const row = await rowFor(listName(entry));
      expect(
        within(row).getByRole("button", { name: "Reconnect" }),
      ).toBeTruthy();
      expect(standingOf(row)).toBe("Setup not finished");
      expect(wire.prepares()).toEqual([]);
      const requestStart = harness.cloudRequests.length;
      choose(row, "Reconnect");

      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.prepares().at(0)?.body).toMatchObject({
        purpose: "install",
        selection: {
          part: "events",
          offer: { events: "awaiting_approval" },
          actionSnapshot,
        },
      });
      expect(
        authnWritesSince(harness, requestStart).some((write) =>
          write.path.includes("/mcp-servers"),
        ),
      ).toBe(false);
      expect(legacyStartRequests(harness)).toEqual([]);
    },
  );
});
