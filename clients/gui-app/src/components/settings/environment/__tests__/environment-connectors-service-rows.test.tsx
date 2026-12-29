import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
} from "./environment-mcp-servers-test-support";
import {
  connectedOAuthAuthnServer,
  holdNext,
  mountServiceRows,
  pagerDutyServiceRow,
  press,
  sentryServiceRow,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  gitlabDeclaration,
  gitlabService,
} from "./environment-connectors-gitlab-projects-support";
import {
  openForm,
  paste,
  press as pressInForm,
} from "./custom-connector-form-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  connectorOffered,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import {
  connectorKey,
  refreshConnectorReturns,
  returnView,
} from "../connector-return-broker";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
} from "./mcp-skills-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
  teamEnvironmentList,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  serviceOnlyCases,
  SELECTED_TOOLS_SERVER_ID,
  CONNECTOR_SERVICES_PATH,
  TOOLS_ACTION_SNAPSHOT,
  EMPTY_ACTION_SNAPSHOT,
  githubAccount,
  githubRow,
  managedGithubServer,
  confirmDisconnect,
  BASE,
  requestIndex,
  postPaths,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  wireJson,
  type ConnectorReturnWire,
  type WireCall,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

const LINEAR_INSTALL_ID = "33333333-3333-4333-8333-333333333333";

/** The tools server's snapshot, with the events install once that part is connected. */
function linearActionSnapshot(eventsConnected: boolean) {
  return {
    tools: TOOLS_ACTION_SNAPSHOT.tools,
    install: eventsConnected
      ? {
          installKey: LINEAR_INSTALL_ID,
          ownershipGeneration: "44444444-4444-4444-8444-444444444444",
          credentialRevision: 1,
        }
      : null,
  };
}

/** A null events part means Linear offers tools alone. */
function combinedConnectorAnswer(
  toolsStatus: "connected" | "disconnected",
  eventsStatus: "connected" | "disconnected" | null,
) {
  const eventsConnected = eventsStatus === "connected";
  return {
    connectors: [
      {
        catalogueId: "linear",
        tools: {
          status: toolsStatus,
          serverId: SELECTED_TOOLS_SERVER_ID,
        },
        events:
          eventsStatus === null
            ? null
            : {
                status: eventsStatus,
                installs: eventsConnected
                  ? [
                      {
                        id: LINEAR_INSTALL_ID,
                        environmentId: "env-a",
                        provider: "linear",
                        vendorAccountId: null,
                        vendorAccountLabel: null,
                        botAddress: null,
                        status: "connected",
                        statusReason: null,
                      },
                    ]
                  : [],
              },
        actionSnapshot: linearActionSnapshot(eventsConnected),
      },
    ],
  };
}

function slackConnectorService(connected: boolean) {
  return {
    catalogueId: "slack",
    tools: null,
    events: connected
      ? {
          status: "connected",
          installs: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              environmentId: "env-a",
              provider: "slack",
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
      ? {
          tools: null,
          install: {
            installKey: "11111111-1111-4111-8111-111111111111",
            ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            credentialRevision: 1,
          },
        }
      : EMPTY_ACTION_SNAPSHOT,
  };
}

describe("Unified catalogue service rows", () => {
  it("keeps PagerDuty listed for incidents alone, with no tools server", async () => {
    const harness = mountServiceRows("editor", () => [
      pagerDutyServiceRow({
        status: "connected",
        statusReason: null,
        tools: null,
      }),
    ]);
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    const row = await listItemFor("PagerDuty");
    expect(standingOf(row)).toContain("acme");
    expect(offeredBy(row)).not.toContain("Connect");
  });

  it("targets Slack in a Connect visit and lets the person cancel without a write", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      return {
        status: 200,
        text: JSON.stringify({ connectors: [slackConnectorService(false)] }),
      };
    });

    const onReturn = vi.fn<(connected: boolean) => void>();
    const fetchStart = harness.cloudRequests.length;
    render(
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "slack",
          claimStart: () => false,
          onReturn,
        }}
      />,
      { wrapper: withRouter(harness) },
    );

    expect(await screen.findByText("Slack", { exact: true })).toBeTruthy();
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Cancel" }),
    );
    expect(onReturn).toHaveBeenCalledExactlyOnceWith(false);
    expect(authnWritesSince(harness, fetchStart)).toEqual([]);
  });

  it("returns true only after a fresh Slack-connected response", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    let connected = false;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [slackConnectorService(connected)],
        }),
      };
    });
    const onReturn = vi.fn<(connected: boolean) => void>();
    render(
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "slack",
          claimStart: () => false,
          onReturn,
        }}
      />,
      { wrapper: withRouter(harness) },
    );
    expect(await screen.findByText("Slack", { exact: true })).toBeTruthy();
    connected = true;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    await waitFor(() => expect(onReturn).toHaveBeenCalledExactlyOnceWith(true));
  });

  it.each([
    {
      toolsStatus: "connected" as const,
      eventsStatus: "connected" as const,
      connected: true,
      actions: ["New bot"],
    },
    {
      toolsStatus: "disconnected" as const,
      eventsStatus: "connected" as const,
      connected: false,
      actions: ["Reconnect"],
    },
    {
      toolsStatus: "connected" as const,
      eventsStatus: "disconnected" as const,
      connected: false,
      actions: ["Reconnect"],
    },
    {
      toolsStatus: "connected" as const,
      eventsStatus: null,
      connected: true,
      actions: [],
    },
  ])(
    "selects the UUID tools server and keeps a same-URL custom row intact ($toolsStatus/$eventsStatus)",
    async ({ toolsStatus, eventsStatus, connected, actions }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "linear",
      );
      if (entry === undefined)
        throw new Error("Linear is missing from the catalogue.");

      const selected = declaredServer({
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
      const sameUrlCustom = declaredServer({
        serverId: "srv-custom-linear-copy",
        name: "Work Linear custom",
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
          servers: () => [selected, sameUrlCustom],
          hostServers: [],
        }),
      );
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({
            servers: [
              oauthAuthnServer(
                selected,
                toolsStatus === "connected" ? "CONNECTED" : "DISCONNECTED",
                toolsStatus === "connected",
              ),
              oauthAuthnServer(sameUrlCustom, "DISCONNECTED", false),
            ],
          }),
        }),
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify(
          combinedConnectorAnswer(toolsStatus, eventsStatus),
        ),
      }));

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const selectedRow = await screen.findByText(entry.name, { exact: true });
      expect(harness.auth.currentAuthEra().identity).toBe("team-test-user");
      expect(useAuthStore.getState().status).toBe("signed-in");
      const selectedListItem = selectedRow.closest("li");
      if (selectedListItem === null)
        throw new Error("The selected catalogue server row was not rendered.");
      const customRow = connectorNamed("Work Linear custom");

      expect(offeredBy(selectedListItem)).toEqual([
        ...actions,
        "Tools",
        "Disconnect for Acme",
      ]);
      expect(standingOf(selectedListItem)).toBe(
        connected ? "Connected" : "Setup not finished",
      );
      expect(offeredBy(customRow)).toEqual([
        "Connect",
        "Edit",
        "Tools",
        "Turn off",
        "Remove",
      ]);
      expect(
        harness.cloudRequests.some(
          (request) =>
            request.method === "GET" &&
            new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
        ),
      ).toBe(true);
    },
  );
  it("hides cached MCP and custom rows while the same viewer is unverified, then restores them under authorization", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "linear",
    );
    if (entry === undefined)
      throw new Error("Linear is missing from the catalogue.");

    const selected = declaredServer({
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
    const sameUrlCustom = declaredServer({
      serverId: "srv-unverified-custom-copy",
      name: "Cached custom Linear",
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
        servers: () => [selected, sameUrlCustom],
        hostServers: [],
      }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [
            oauthAuthnServer(selected, "CONNECTED", true),
            oauthAuthnServer(sameUrlCustom, "DISCONNECTED", false),
          ],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify(combinedConnectorAnswer("connected", "connected")),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    expect(connectorNamed("Cached custom Linear")).toBeTruthy();
    expect(offeredBy(selectedRow)).toContain("Disconnect for Acme");
    const connectorReadCount = (): number =>
      harness.cloudRequests.filter(
        (request) =>
          request.method === "GET" &&
          new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
      ).length;
    const readsBeforeUnverified = connectorReadCount();

    act(() => useAuthStore.setState({ status: "unverified" }));
    await waitFor(() => {
      expect(screen.queryByText(entry.name, { exact: true })).toBeNull();
      expect(
        screen.queryByText("Cached custom Linear", { exact: true }),
      ).toBeNull();
    });

    act(() => useAuthStore.setState({ status: "signed-in" }));
    const restoredName = await screen.findByText(entry.name, { exact: true });
    const restoredRow = restoredName.closest("li");
    if (restoredRow === null)
      throw new Error("The authorized catalogue row was not restored.");
    expect(connectorNamed("Cached custom Linear")).toBeTruthy();
    expect(offeredBy(restoredRow)).toContain("Disconnect for Acme");
    await waitFor(() =>
      expect(connectorReadCount()).toBeGreaterThan(readsBeforeUnverified),
    );
  });

  it("disconnects a connected Linear service with one atomic request", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "linear",
    );
    if (entry === undefined)
      throw new Error("Linear is missing from the catalogue.");
    const selected = declaredServer({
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
      handlers({ servers: () => [selected], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(selected, "CONNECTED", true)],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify(combinedConnectorAnswer("connected", "connected")),
    }));
    const disconnectPath = `${CONNECTOR_SERVICES_PATH}/linear/disconnect`;
    harness.cloudResponses.set(`POST ${disconnectPath}`, () => ({
      status: 200,
      text: JSON.stringify({ status: "disconnected" }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    choose(selectedRow, "Disconnect for Acme");
    confirmDisconnect();

    await waitFor(() => {
      expect(
        harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname === disconnectPath,
        ),
      ).toHaveLength(1);
    });
    const posted = harness.cloudRequests.find(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname === disconnectPath,
    );
    expect(posted?.body).toEqual({
      actionSnapshot: linearActionSnapshot(true),
    });
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname.includes("/mcp-servers/") &&
          new URL(request.url).pathname.endsWith("/disconnect"),
      ),
    ).toBe(false);
    expect(
      harness.cloudRequests.some((request) => {
        const { pathname } = new URL(request.url);
        // Teams' connection is read by every open page.
        return (
          pathname.includes("/connector-installs/") &&
          !pathname.endsWith("/connector-installs/teams/connection")
        );
      }),
    ).toBe(false);
  });

  it("keeps Disconnect after a revision conflict and does not post that snapshot again", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "linear",
    );
    if (entry === undefined)
      throw new Error("Linear is missing from the catalogue.");
    const selected = declaredServer({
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
      handlers({ servers: () => [selected], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(selected, "CONNECTED", true)],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify(combinedConnectorAnswer("connected", "connected")),
    }));
    const disconnectPath = `${CONNECTOR_SERVICES_PATH}/linear/disconnect`;
    harness.cloudResponses.set(`POST ${disconnectPath}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict" }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    choose(selectedRow, "Disconnect for Acme");
    confirmDisconnect();

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    expect(offeredBy(selectedRow)).toContain("Disconnect for Acme");
    const posts = harness.cloudRequests.filter(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname === disconnectPath,
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({
      actionSnapshot: linearActionSnapshot(true),
    });
  });
});

function themedMarks(row: HTMLElement): { light: string; dark: string } {
  const images = [...row.querySelectorAll("img")];
  const light = images.filter((image) => !image.classList.contains("hidden"));
  const dark = images.filter(
    (image) => !image.classList.contains("dark:hidden"),
  );
  expect(light).toHaveLength(1);
  expect(dark).toHaveLength(1);
  return {
    light: light[0].getAttribute("src") ?? "",
    dark: dark[0].getAttribute("src") ?? "",
  };
}

/** Each bundled format starts with its own signature. */
const MARK_FORMATS: Readonly<Record<string, (bytes: Buffer) => boolean>> = {
  svg: (bytes) => /<svg[\s>]/u.test(bytes.toString("utf8")),
  png: (bytes) => bytes.subarray(0, 4).toString("latin1") === "\x89PNG",
  ico: (bytes) => bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])),
};

/** A mark URL names a bundled, never-inlined image file of its own format. */
function expectBundledMark(src: string): void {
  const match =
    /\/src\/assets\/connector-marks\/([a-z0-9-]+\.([a-z]+))(?:\?no-inline)?$/u.exec(
      src,
    );
  const format = match === null ? undefined : MARK_FORMATS[match[2]];
  expect(format).toBeDefined();
  const bytes = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../assets/connector-marks",
      match?.[1] ?? "",
    ),
  );
  expect(format?.(bytes)).toBe(true);
}

async function listItemFor(label: string): Promise<HTMLElement> {
  return waitFor(() => connectorNamed(label));
}

describe("a service row whose tools server changes", () => {
  it("holds Disconnect while saving and keeps presses on the original server", async () => {
    negotiateMethods(ALL_METHODS);
    const otherServerId = "55555555-5555-4555-8555-555555555555";
    let toolsServerId: string = SELECTED_TOOLS_SERVER_ID;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: SELECTED_TOOLS_SERVER_ID,
            name: "linear",
          }),
          declaredServer({ serverId: otherServerId, name: "linear-two" }),
        ],
        hostServers: [
          hostMcpServer("linear", ["search"]),
          hostMcpServer("linear-two", ["search"]),
        ],
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const answer = combinedConnectorAnswer("connected", "connected");
      return {
        status: 200,
        text: JSON.stringify({
          connectors: answer.connectors.map((connector) => ({
            ...connector,
            tools: { status: "connected", serverId: toolsServerId },
            // The read's stamp names the same server, or the answer is refused.
            actionSnapshot: {
              ...connector.actionSnapshot,
              tools: {
                ...TOOLS_ACTION_SNAPSHOT.tools,
                serverId: toolsServerId,
              },
            },
          })),
        }),
      };
    });
    const put = "PUT /api/v3/environments/env-a/items/mcp_server";
    harness.cloudResponses.set(put, () => ({
      status: 200,
      text: JSON.stringify({ item: null, replayed: false, revision: 5 }),
    }));
    const heldToolsWrite = holdNext(harness, put);
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await press("linear", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("switch", { name: "linear Search" }),
    );
    await heldToolsWrite.asked();
    fireEvent.keyDown(
      within(connectorNamed("linear")).getByRole("button", {
        name: "More for linear",
      }),
      { key: "Enter" },
    );
    const disconnect = screen.getByRole("menuitem", {
      name: "Disconnect for Acme",
    });
    expect(disconnect.getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(disconnect, { key: "Escape" });

    toolsServerId = otherServerId;
    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "linear-two Search" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    heldToolsWrite.release(null);
    await settled(harness);
  });
});

describe("connector marks", () => {
  it("shows every offered catalogue entry's own mark in the light and the dark theme", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [] }) }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: CONNECTOR_CATALOGUE.map((entry) => ({
          catalogueId: entry.id,
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        })),
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    for (const entry of CONNECTOR_CATALOGUE) {
      if (!connectorOffered(entry.id)) continue;
      const { light, dark } = themedMarks(await listItemFor(entry.name));
      expectBundledMark(light);
      expectBundledMark(dark);
    }
  });

  it("shows the service marks and only a custom server's initial", async () => {
    negotiateMethods(ALL_METHODS);
    const custom = declaredServer({
      serverId: "srv-team-tools",
      name: "Team tools",
      url: "https://mcp.tools.example/mcp",
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [custom], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(custom, "DISCONNECTED", false)],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: serviceOnlyCases.map(({ catalogueId }) => ({
          catalogueId,
          tools: null,
          events: { status: "disconnected", installs: [] },
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        })),
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    for (const { catalogueId } of serviceOnlyCases) {
      const entry = CONNECTOR_SERVICE_ONLY_CATALOGUE.find(
        (candidate) => candidate.id === catalogueId,
      );
      if (entry === undefined)
        throw new Error(
          `${catalogueId} is missing from the service catalogue.`,
        );
      const { light, dark } = themedMarks(
        await listItemFor(catalogueId === "teams" ? "Teams" : entry.name),
      );
      expectBundledMark(light);
      expectBundledMark(dark);
    }
    await screen.findByText("Team tools", { exact: true });
    const customRow = connectorNamed("Team tools");
    expect(customRow.querySelectorAll("img")).toHaveLength(0);
    expect(within(customRow).getByText("T", { exact: true })).toBeTruthy();
  });
});

describe("GitHub servers beside the generic sign-in", () => {
  function mountGithubPage(
    servers: EnvironmentMcpServerDeclaration[],
    listed: unknown[],
    connectors: unknown[],
  ) {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => servers, hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: listed }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ connectors }),
    }));
    return harness;
  }

  /** The reads the page needed happened; nothing reached the connect-return wire or any write. */
  function expectNothingStarted(
    harness: TeamPageHarness,
    wire: ConnectorReturnWire,
  ): void {
    expect(
      requestIndex(harness, "GET", `${BASE}/mcp-servers`),
    ).toBeGreaterThanOrEqual(0);
    expect(
      requestIndex(harness, "GET", CONNECTOR_SERVICES_PATH),
    ).toBeGreaterThanOrEqual(0);
    expect(wire.capabilityReads()).toBe(0);
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(connectorReturnSteps(harness, 0)).toEqual([]);
    expect(postPaths(harness)).toEqual([]);
  }

  const githubEntry = CONNECTOR_CATALOGUE.find(
    (candidate) => candidate.id === "github",
  );
  if (githubEntry === undefined)
    throw new Error("GitHub is missing from the catalogue.");

  it.each([
    { label: "catalogue address", url: githubEntry.url },
    {
      label: "custom toolset address",
      url: "https://api.githubcopilot.com/mcp/readonly",
    },
  ])(
    "gives a legacy GitHub server at its $label no token form and no browser sign-in",
    async ({ url }) => {
      const declaration = declaredServer({
        serverId: "srv-legacy-github",
        name: "Old GitHub",
        url,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const harness = mountGithubPage(
        [declaration],
        [oauthAuthnServer(declaration, "CONNECTED", true)],
        [githubRow([], false)],
      );
      const { wire } = await mountConnectorReturns(harness, {});

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const line = (await screen.findByText("GitHub")).closest("li");
      if (line === null) throw new Error("GitHub has no line.");

      await waitForOffer(() =>
        expect(offeredBy(line)).toContain("Remove MCP server"),
      );
      expect(offeredBy(line)).toContain("Choose an account");
      expect(within(line).queryByText("Old GitHub")).toBeNull();
      expect(screen.queryByLabelText("Secret value")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expectNothingStarted(harness, wire);
    },
  );

  it.each([
    "https://api.githubcopilot.com/mcp/",
    "https://api.githubcopilot.com/mcp/readonly",
  ])(
    "refuses %s in the custom connector form with the Connectors line and starts nothing",
    async (address) => {
      const harness = mountGithubPage([], [], []);
      const { wire } = await mountConnectorReturns(harness, {});

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      const dialog = await openForm();
      paste(address);

      expect(
        within(dialog).queryByRole("button", { name: "Use GitHub" }),
      ).toBeNull();
      pressInForm("Add");
      expect(
        within(dialog).getByText(GITHUB_ACCOUNT_COPY.reserved),
      ).toBeTruthy();
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toEqual([]);
      expect(wire.capabilityReads()).toBe(0);
      expect(connectorReturnSteps(harness, 0)).toEqual([]);
      // Asking how an address signs in saves nothing and connects nothing.
      expect(
        postPaths(harness).filter((path) => !path.endsWith("/check")),
      ).toEqual([]);
    },
  );

  it("keeps a managed GitHub account's server out of the generic list and starts nothing", async () => {
    const account = githubAccount(1, {});
    const managed = managedGithubServer(account);
    const harness = mountGithubPage(
      [],
      [managed],
      [githubRow([account], false)],
    );
    const { wire } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await screen.findAllByText(/octo-1/u);

    expect(screen.queryByRole("switch", { name: managed.name })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed.name}` }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Connect ${managed.name}` }),
    ).toBeNull();
    expectNothingStarted(harness, wire);
  });
});

/** env-a with no servers, signed in as a person who holds `role` in it. */
function mountVisitPage(role: "editor" | "viewer"): TeamPageHarness {
  return mountSignedInTeamPage(poolSource(role), {
    ...handlers({ servers: () => [], hostServers: [] }),
    "environment.list": () => teamEnvironmentList(role),
  });
}

/** The window a person's press on a service opens, in env-a. */
function renderVisitWindow(harness: TeamPageHarness, catalogueId: string) {
  const onReturn = vi.fn<(connected: boolean) => void>();
  const { unmount } = render(
    <ConnectorSettingsVisit
      intent={{
        catalogueId,
        returnTo: {
          kind: "chat",
          environmentId: "env-a",
          taskId: "task-visit",
          chatId: "bot-visit",
          hostId: "host-visit",
        },
      }}
      onReturn={onReturn}
    />,
    { wrapper: withRouter(harness), reactStrictMode: true },
  );
  return { onReturn, close: unmount };
}

/** The visit's own button, once it can be pressed. */
async function continueButton(): Promise<HTMLElement> {
  const button = await screen.findByRole("button", {
    name: "Continue in browser",
  });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}

/** The approval of a service's events that follows its tools' in one trip. */
const EVENTS_ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";

describe("a Connect visit over the return runtime", () => {
  /** The connectors page comes down on a failed read, and back on Retry. */
  async function failThenRetry(
    harness: TeamPageHarness,
    meanwhile: () => Promise<void>,
  ): Promise<void> {
    const list = `GET ${BASE}/mcp-servers`;
    harness.cloudResponses.set(list, () => ({
      status: 500,
      text: JSON.stringify({}),
    }));
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.mcpServers.list"),
      });
    });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(
      screen.queryByRole("button", { name: "Continue in browser" }),
    ).toBeNull();
    await meanwhile();
    harness.cloudResponses.set(list, () => ({
      status: 200,
      text: JSON.stringify({ servers: [] }),
    }));
    await setupConnectorUser().click(retry);
  }

  /** Slack connected in env-a, on the credential `revision` names. */
  function slackAt(revision: number) {
    const service = slackConnectorService(true);
    return {
      ...service,
      actionSnapshot: {
        tools: null,
        install: {
          installKey: "11111111-1111-4111-8111-111111111111",
          ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          credentialRevision: revision,
        },
      },
    };
  }

  /**
   * A Slack visit over the real return runtime. `slack.authorized` gives the
   * install its next credential, which the attempt's status then answers.
   */
  async function mountSlackVisit(options: {
    readonly connected: boolean;
    readonly launch: "opens" | (() => Promise<void>);
  }) {
    negotiateMethods(ALL_METHODS);
    const harness = mountVisitPage("editor");
    const slack = { authorized: false };
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          options.connected || slack.authorized
            ? slackAt(slack.authorized ? 2 : 1)
            : slackConnectorService(false),
        ],
      }),
    }));
    const { wire, runtime } = await mountConnectorReturns(harness, {
      launch: options.launch,
      attempt: (call, operation) =>
        operation === "status" && slack.authorized
          ? wireEnvelope(
              call,
              {
                kind: "connected",
                actionSnapshot: slackAt(2).actionSnapshot,
                githubLink: null,
              },
              WIRE_PHASE_ID,
            )
          : null,
    });
    const visit = renderVisitWindow(harness, "slack");
    return { harness, wire, runtime, slack, ...visit };
  }

  /** Ends the open trip from the window, once it can be ended. */
  async function cancelTrip(): Promise<void> {
    await screen.findByText("Finish connecting in your browser");
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Cancel" }),
    );
  }

  it("returns at once when Slack is already connected, starting nothing", async () => {
    const visit = await mountSlackVisit({
      connected: true,
      launch: "opens",
    });

    await waitFor(() =>
      expect(visit.onReturn).toHaveBeenCalledExactlyOnceWith(true),
    );
    expect(returnView(connectorKey("env-a", "slack", null))).toBeNull();
    expect(visit.wire.prepares()).toEqual([]);
  });

  it("opens Slack's page once by itself, and after a Cancel only from its button", async () => {
    const { harness, runtime, onReturn } = await mountSlackVisit({
      connected: false,
      launch: "opens",
    });
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    await cancelTrip();
    await continueButton();
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    await failThenRetry(harness, () => Promise.resolve());
    const again = await continueButton();
    await settled(harness);
    expect(returnView(connectorKey("env-a", "slack", null))).toBeNull();
    expect(runtime.opened).toHaveLength(1);
    expect(onReturn).not.toHaveBeenCalled();

    await setupConnectorUser().click(again);
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
  });

  it.each([
    { was: "not connected", tools: false },
    { was: "connected without its events", tools: true },
  ])(
    "opens GitLab's page at once when it is $was, and returns once it is connected",
    async ({ tools }) => {
      negotiateMethods(ALL_METHODS);
      const declaration = gitlabDeclaration();
      const signedOut = oauthAuthnServer(declaration, "DISCONNECTED", false);
      const withTools = gitlabService({
        tools: true,
        events: false,
        ended: false,
      });
      let service = gitlabService({ tools, events: false, ended: false });
      let servers: ReadonlyArray<object> = tools
        ? [connectedOAuthAuthnServer(declaration)]
        : [];
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => (servers.length === 0 ? [] : [declaration]),
          hostServers: [],
        }),
        "environment.list": () => teamEnvironmentList("editor"),
      });
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
        status: 200,
        text: JSON.stringify({ servers }),
      }));
      // GitLab's tools are added first where the environment never had them.
      harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
        servers = [signedOut];
        service = {
          ...withTools,
          tools: { status: "disconnected", serverId: declaration.serverId },
        };
        return { status: 201, text: JSON.stringify({ server: signedOut }) };
      });
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({ connectors: [service] }),
      }));
      const signedIn = (call: WireCall, next: object) =>
        wireEnvelope(
          call,
          {
            kind: "connected",
            actionSnapshot: service.actionSnapshot,
            githubLink: null,
            ...next,
          },
          WIRE_PHASE_ID,
        );
      const { wire, runtime } = await mountConnectorReturns(harness, {
        capabilities: () =>
          wireJson(200, {
            version: 1,
            providers: ["mcp", "gitlab"],
            fixedMcpCatalogueIds: [],
            continuesToEvents: true,
          }),
        attempt: (call, operation) => {
          if (operation !== "redeem") return null;
          const updatedAt = "2026-12-12T08:35:00.000Z";
          const committed = { serverId: declaration.serverId, updatedAt };
          servers = [
            {
              ...connectedOAuthAuthnServer(declaration),
              updatedAt: Date.parse(updatedAt),
            },
          ];
          if (tools || call.attemptId === EVENTS_ATTEMPT_ID) {
            const connected = gitlabService({
              tools: true,
              events: true,
              ended: false,
            });
            service = {
              ...connected,
              actionSnapshot: { ...connected.actionSnapshot, tools: committed },
            };
            return signedIn(call, {});
          }
          service = {
            ...withTools,
            actionSnapshot: { tools: committed, install: null },
          };
          return signedIn(call, {
            next: {
              attemptId: EVENTS_ATTEMPT_ID,
              provider: "gitlab",
              selection: {
                catalogueId: "gitlab",
                part: "events",
                serverId: null,
                offer: { tools: "connected", events: "disconnected" },
                actionSnapshot: service.actionSnapshot,
              },
            },
          });
        },
      });
      wire.serve(EVENTS_ATTEMPT_ID, "gitlab");
      const { onReturn } = renderVisitWindow(harness, "gitlab");
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      const attemptId = wire.prepares()[0]?.attemptId;
      if (typeof attemptId !== "string") throw new Error("no attempt prepared");
      expect(onReturn).not.toHaveBeenCalled();

      act(() => {
        runtime.receive({ attemptId, receipt: "A".repeat(43) });
      });

      // Two approvals of one trip, so more than the one second by default.
      await waitFor(
        () => expect(onReturn).toHaveBeenCalledExactlyOnceWith(true),
        { timeout: 5_000 },
      );
      expect(runtime.opened).toHaveLength(1);
    },
  );

  it("shows a trip already open and starts nothing over it", async () => {
    const { harness, runtime, close } = await mountSlackVisit({
      connected: false,
      launch: "opens",
    });
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    await settled(harness);
    close();
    const steps = connectorReturnSteps(harness, 0);

    renderVisitWindow(harness, "slack");
    await screen.findByText("Finish connecting in your browser");
    await settled(harness);
    expect(connectorReturnSteps(harness, 0)).toEqual(steps);
    expect(runtime.opened).toHaveLength(1);

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Having trouble?" }),
    );
    expect(screen.queryByRole("menuitem", { name: "Open again" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Enter return code" }),
    ).toBeTruthy();
    await setupConnectorUser().keyboard("{Escape}");
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Open the page again" }),
    );
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
  });

  it("offers another try where the browser didn't open by itself", async () => {
    const launch = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("no browser"))
      .mockResolvedValue(undefined);
    const { wire } = await mountSlackVisit({ connected: false, launch });
    await screen.findByText("Couldn't open your browser");
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Try again" }),
    );
    await screen.findByRole("button", { name: "Having trouble?" });
    expect(launch).toHaveBeenCalledTimes(2);
    expect(wire.starts()).toHaveLength(1);

    await cancelTrip();
    await setupConnectorUser().click(await continueButton());
    await waitFor(() => expect(wire.starts()).toHaveLength(2));
  });

  it("waits for the list of servers when it is behind the services", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountVisitPage("editor");
    const list = `GET ${BASE}/mcp-servers`;
    harness.cloudResponses.set(list, () => ({
      status: 200,
      text: JSON.stringify({ servers: [] }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify(
        combinedConnectorAnswer("disconnected", "disconnected"),
      ),
    }));
    const { runtime } = await mountConnectorReturns(harness, {});
    const before = renderVisitWindow(harness, "linear");
    await screen.findByRole("button", { name: "Continue in browser" });
    await settled(harness);
    before.close();
    expect(runtime.opened).toEqual([]);

    const read = Promise.withResolvers<undefined>();
    const url = CONNECTOR_CATALOGUE.find(({ id }) => id === "linear")?.url;
    const selected = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: "linear",
      url: url ?? null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    harness.cloudResponses.set(list, async () => {
      await read.promise;
      return {
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(selected, "DISCONNECTED", false)],
        }),
      };
    });
    void harness.queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey.includes("environment.configuration.mcpServers.list"),
    });
    renderVisitWindow(harness, "linear");
    const button = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull(),
    );
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(runtime.opened).toEqual([]);

    read.resolve(undefined);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
  });

  it("returns after a failed read when Slack was authorized while the page was down", async () => {
    const visit = await mountSlackVisit({
      connected: false,
      launch: "opens",
    });
    await waitFor(() =>
      expect(visit.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );

    await failThenRetry(visit.harness, async () => {
      visit.slack.authorized = true;
      act(() => {
        refreshConnectorReturns();
      });
      await waitFor(() =>
        expect(returnView(connectorKey("env-a", "slack", null))).toBeNull(),
      );
    });

    await waitFor(() =>
      expect(visit.onReturn).toHaveBeenCalledExactlyOnceWith(true),
    );
    expect(visit.runtime.opened).toHaveLength(1);
  });

  it("starts nothing from a failed read, and once from the first good one", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountVisitPage("editor");
    harness.queryClient.setQueryDefaults(
      ["environment", "connector-services"],
      { retryDelay: 0 },
    );
    let failing = true;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      failing
        ? { status: 500, text: JSON.stringify({}) }
        : {
            status: 200,
            text: JSON.stringify({
              connectors: [slackConnectorService(false)],
            }),
          },
    );
    const { runtime } = await mountConnectorReturns(harness, {});
    renderVisitWindow(harness, "slack");
    const refresh = await screen.findByRole(
      "button",
      { name: "Refresh" },
      { timeout: 4_000 },
    );
    await settled(harness);
    expect(connectorReturnSteps(harness, 0)).toEqual([]);

    failing = false;
    await setupConnectorUser().click(refresh);
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
  });

  it.each([
    {
      why: "the person can't change the environment",
      role: "viewer" as const,
      catalogueId: "slack",
      connectors: [slackConnectorService(false)],
    },
    {
      why: "Linear's own server isn't in the list",
      role: "editor" as const,
      catalogueId: "linear",
      connectors: combinedConnectorAnswer("disconnected", "disconnected")
        .connectors,
    },
  ])(
    "starts nothing by itself while $why",
    async ({ role, catalogueId, connectors }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountVisitPage(role);
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({ connectors }),
      }));
      await mountConnectorReturns(harness, {});
      renderVisitWindow(harness, catalogueId);

      const button = await screen.findByRole("button", {
        name: "Continue in browser",
      });
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull(),
      );
      await settled(harness);
      expect(button).toHaveProperty("disabled", true);
      expect(connectorReturnSteps(harness, 0)).toEqual([]);
    },
  );
});

const TEAMS_ADD_URL =
  "https://teams.microsoft.com/l/app/7c9e6679-7425-40de-944b-e07fc1f90ae7?tenantId=tenant-1";

/** Teams' row, signed in to Microsoft, with a team or still waiting for one. */
function teamsConnectorService(
  status: "connected" | "awaiting_approval",
  teamsAddUrl: string | null,
) {
  return {
    catalogueId: "teams",
    tools: null,
    events: {
      status,
      installs: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          environmentId: "env-a",
          provider: "teams",
          vendorAccountId: "tenant-1",
          vendorAccountLabel: null,
          botAddress: null,
          status,
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: "11111111-1111-4111-8111-111111111111",
        ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        credentialRevision: 1,
      },
    },
    ...(teamsAddUrl === null ? {} : { teamsAddUrl }),
  };
}

describe("a Connect visit for Sentry", () => {
  it.each([
    { reason: "sentry_admin_approved", opens: 1 },
    { reason: "sentry_admin_requested", opens: 0 },
  ])("opens its page by itself $opens times at $reason", async (state) => {
    negotiateMethods(ALL_METHODS);
    const harness = mountVisitPage("editor");
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          sentryServiceRow({
            status: "awaiting_approval",
            statusReason: state.reason,
            approval: null,
            tools: null,
          }),
        ],
      }),
    }));
    const { runtime } = await mountConnectorReturns(harness, {});
    renderVisitWindow(harness, "sentry");

    if (state.opens === 0) await continueButton();
    else await screen.findByText("Finish connecting in your browser");
    await settled(harness);
    expect(runtime.opened).toHaveLength(state.opens);
  });
});

describe("a Connect visit for Teams", () => {
  async function mountTeamsVisit(
    role: "editor" | "viewer",
    service: () => EnvironmentConnectorSummary,
  ) {
    negotiateMethods(ALL_METHODS);
    const harness = mountVisitPage(role);
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ connectors: [service()] }),
    }));
    const { runtime } = await mountConnectorReturns(harness, {});
    return { harness, runtime, ...renderVisitWindow(harness, "teams") };
  }

  it("offers Add to a team beside Connect, and returns once a team has it", async () => {
    let status: "connected" | "awaiting_approval" = "awaiting_approval";
    const { harness, onReturn } = await mountTeamsVisit("editor", () =>
      teamsConnectorService(status, TEAMS_ADD_URL),
    );
    const add = await screen.findByRole("button", { name: "Add to a team" });
    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
    await settled(harness);
    expect(
      screen.getByRole("button", { name: "Continue in browser" }),
    ).toBeTruthy();
    expect(connectorReturnSteps(harness, 0)).toEqual([]);
    const fetchStart = harness.cloudRequests.length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // Until its press, a read would only put the visit's Connect out of reach.
    expect(harness.queryClient.isFetching()).toBe(0);

    await setupConnectorUser().click(add);
    status = "connected";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(onReturn).toHaveBeenCalledExactlyOnceWith(true));
    expect(authnWritesSince(harness, fetchStart)).toEqual([]);
  });

  it("offers only Connect over a waiting row with no link", async () => {
    const { runtime } = await mountTeamsVisit("editor", () =>
      teamsConnectorService("awaiting_approval", null),
    );
    const connect = await continueButton();

    expect(screen.queryByRole("button", { name: "Add to a team" })).toBeNull();
    await setupConnectorUser().click(connect);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
  });

  it("leaves both off for someone who cannot change the environment", async () => {
    await mountTeamsVisit("viewer", () =>
      teamsConnectorService("awaiting_approval", TEAMS_ADD_URL),
    );

    const add = await screen.findByRole("button", { name: "Add to a team" });
    expect(add).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Continue in browser" }),
    ).toHaveProperty("disabled", true);
  });
});
