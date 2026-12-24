import {
  connectorHandOver,
  ALL_METHODS,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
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
import { toast } from "sonner";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { useConnectorReconnect } from "@/components/settings/environment/use-connector-reconnect";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import {
  connectorKey,
  refreshConnectorReturns,
  returnView,
} from "../connector-return-broker";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  controlTeamSignIn,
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
  githubAccount,
  githubRow,
  managedGithubServer,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  headingOver,
  rowActions,
} from "./environment-connectors-plain-row-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  wireRefusal,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

const BASE = "/api/v3/environments/env-a";
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
const REVISION_CONFLICT_LINE = "This connector changed. Try again.";
const CREATED_ACTION_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T08:31:00.000Z",
  },
  install: null,
} as const;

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

/** Where in the request log a request first appears, so two can be ordered. */
function requestIndex(
  harness: TeamPageHarness,
  method: string,
  path: string,
): number {
  return harness.cloudRequests.findIndex(
    (request) =>
      request.method === method && new URL(request.url).pathname === path,
  );
}

function postPaths(harness: TeamPageHarness): string[] {
  return harness.cloudRequests
    .filter((request) => request.method === "POST")
    .map((request) => new URL(request.url).pathname);
}

const LINEAR_INSTALL_ID = "33333333-3333-4333-8333-333333333333";

/** Linear's row: a tools server and an events install, each connected or not. */
function combinedConnectorAnswer(
  toolsStatus: "connected" | "disconnected",
  eventsStatus: "connected" | "disconnected",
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
        events: {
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

function disconnectedToolsServiceAnswer(catalogueId: string) {
  return {
    connectors: [
      {
        catalogueId,
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      },
    ],
  } as const;
}

function exposeDisconnectedToolsService(
  harness: TeamPageHarness,
  catalogueId: string,
): void {
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify(disconnectedToolsServiceAnswer(catalogueId)),
  }));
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
        visit={{ environmentId: "env-a", catalogueId: "slack", onReturn }}
      />,
      { wrapper: harness.Wrapper },
    );

    expect(await screen.findByText("Slack", { exact: true })).toBeTruthy();
    await userEvent.click(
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
        visit={{ environmentId: "env-a", catalogueId: "slack", onReturn }}
      />,
      { wrapper: harness.Wrapper },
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
    },
    {
      toolsStatus: "disconnected" as const,
      eventsStatus: "connected" as const,
      connected: false,
    },
    {
      toolsStatus: "connected" as const,
      eventsStatus: "disconnected" as const,
      connected: false,
    },
  ])(
    "selects the UUID tools server and keeps a same-URL custom row intact ($toolsStatus/$eventsStatus)",
    async ({ toolsStatus, eventsStatus, connected }) => {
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const selectedRow = await screen.findByText(entry.name, { exact: true });
      expect(harness.auth.currentAuthEra().identity).toBe("team-test-user");
      expect(useAuthStore.getState().status).toBe("signed-in");
      const selectedListItem = selectedRow.closest("li");
      if (selectedListItem === null)
        throw new Error("The selected catalogue server row was not rendered.");
      const customRow = serverRow("Work Linear custom");

      expect(rowActions(selectedListItem)).toEqual(
        connected ? ["Disconnect"] : ["Reconnect", "Disconnect"],
      );
      expect(headingOver(selectedListItem).startsWith("Connected")).toBe(true);
      if (connected) {
        expect(
          within(selectedListItem).getByText("Connected", { exact: true }),
        ).toBeTruthy();
      } else {
        expect(
          within(selectedListItem).queryByText("Connected", { exact: true }),
        ).toBeNull();
      }
      expect(
        within(customRow).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
      expect(
        within(customRow).getByRole("button", { name: "Disconnect" }),
      ).toBeTruthy();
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    expect(serverRow("Cached custom Linear")).toBeTruthy();
    expect(
      within(selectedRow).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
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
    expect(serverRow("Cached custom Linear")).toBeTruthy();
    expect(
      within(restoredRow).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    fireEvent.click(
      within(selectedRow).getByRole("button", { name: "Disconnect" }),
    );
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
      harness.cloudRequests.some((request) =>
        new URL(request.url).pathname.includes("/connector-installs/"),
      ),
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    fireEvent.click(
      within(selectedRow).getByRole("button", { name: "Disconnect" }),
    );
    confirmDisconnect();

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    expect(
      within(selectedRow).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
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

type ListMode = "open" | "held" | "recovered" | "failing";

/** How the failed-list variant answers every MCP list read, and when. */
interface ListControl {
  mode: ListMode;
  readonly held: PromiseWithResolvers<void>;
}

/**
 * The failed-list variant after the refusal: the page keeps its rows while
 * every list read is held, then reads the gate, recovers on Retry, and a later
 * failing read must not bring the fallback guidance back.
 */
async function expectFailedListGateThenRecovery(
  harness: TeamPageHarness,
  list: ListControl,
): Promise<void> {
  try {
    await screen.findByText("Linear", { exact: true });
  } finally {
    list.held.resolve();
  }
  expect(
    await screen.findByText(/Couldn't read .*MCP servers\./u),
  ).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.getAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);

  list.mode = "recovered";
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Linear", { exact: true });
  await waitFor(() =>
    expect(screen.queryByText(/Couldn't read .*MCP servers\./u)).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  // The failed press still owns its row: one guidance line, inside Asana's.
  expect(
    within(serverRow("Asana")).getByText(BROWSER_SIGN_IN_UNAVAILABLE),
  ).toBeTruthy();
  expect(screen.getAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);

  list.mode = "failing";
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey.includes("environment.configuration.mcpServers.list"),
    });
  });
  expect(
    await screen.findByText(/Couldn't read .*MCP servers\./u),
  ).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
}

describe("Connector sign-in", () => {
  it("keeps a query-bearing custom URL separate and suffixes a colliding native name", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const custom = declaredServer({
      serverId: "srv-custom-query",
      name: entry.id,
      url: `${entry.url}?tenant=custom`,
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [custom], hostServers: [] }),
    );
    const createdId = "660e8400-e29b-41d4-a716-446655440001";
    let createdCatalogue = false;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "notion",
            tools: {
              status: "disconnected",
              serverId: createdCatalogue ? createdId : null,
            },
            events: null,
            actionSnapshot: createdCatalogue
              ? {
                  tools: {
                    serverId: createdId,
                    updatedAt: "2026-12-12T08:31:00.000Z",
                  },
                  install: null,
                }
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: createdCatalogue
          ? [
              authnMcpServer(custom),
              oauthAuthnServer(created, "DISCONNECTED", false),
            ]
          : [authnMcpServer(custom)],
      }),
    }));
    let createBody: unknown;
    const created = declaredServer({
      serverId: createdId,
      name: `${entry.id}-2`,
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, (request) => {
      createBody = request.body;
      createdCatalogue = true;
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(created, "DISCONNECTED", false),
        }),
      };
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const catalogueRow = await waitFor(() => {
      const found = screen
        .getAllByRole("listitem")
        .find(
          (row) =>
            row.textContent.includes(entry.name) &&
            within(row).queryByRole("button", { name: "Connect" }) !== null,
        );
      if (found === undefined) {
        throw new Error("Notion catalogue row was hidden by the custom URL.");
      }
      return found;
    });
    const requestStart = harness.cloudRequests.length;
    fireEvent.click(
      within(catalogueRow).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(createBody).toMatchObject({
      name: `${entry.id}-2`,
      catalogueId: entry.id,
      url: entry.url,
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
    // The capability read comes before the server is created.
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeGreaterThanOrEqual(requestStart);
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeLessThan(requestIndex(harness, "POST", `${BASE}/mcp-servers`));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "tools",
      selection: {
        catalogueId: "notion",
        part: "tools",
        serverId: createdId,
        actionSnapshot: {
          tools: { serverId: createdId, updatedAt: "2026-12-12T08:31:00.000Z" },
          install: null,
        },
      },
    });
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
      `${BASE}/connector-returns/mcp/start`,
    ]);
  });

  it("matches an existing connector by URL host case and trailing slash", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const parsedUrl = new URL(entry.url);
    const existingUrl = entry.url
      .replace(parsedUrl.hostname, parsedUrl.hostname.toUpperCase())
      .replace(/\/+$/u, "");
    const declaration = declaredServer({
      serverId: "srv-existing-notion",
      name: "Work Notion gateway",
      url: existingUrl,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const suffixedDeclaration = declaredServer({
      serverId: "srv-existing-notion-2",
      name: `${entry.id}-2`,
      url: existingUrl,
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
      "POST /api/v3/environments/env-a/mcp-servers/srv-existing-notion/disconnect",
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
      row.textContent.includes("Work Notion gateway"),
    );
    if (customRow === undefined)
      throw new Error("Custom Notion connector was not rendered.");
    const suffixedRow = rows.find((row) =>
      row.textContent.includes("Notion 2"),
    );
    if (suffixedRow === undefined)
      throw new Error("Suffixed Notion connector was not labeled.");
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
    confirmDisconnect();
    await waitFor(() => {
      expect(
        harness.cloudRequests.some(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname ===
              "/api/v3/environments/env-a/mcp-servers/srv-existing-notion/disconnect",
        ),
      ).toBe(true);
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toEqual([]);
    });
  });

  // A server with no service row whose stored sign-in is unusable stays under
  // Available: Connect, and a small Disconnect that clears the sign-in at once.
  // The page's rules against that pair judge a row by its service; it has none.
  it("offers Connect and Disconnect for a legacy OAuth row without a relay PAT", async () => {
    negotiateMethods(ALL_METHODS);
    const declaration = declaredServer({
      serverId: "srv-legacy-oauth",
      name: "Legacy Notion",
      url: "https://mcp.notion.com/mcp",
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

    await screen.findByRole("button", { name: "Remove Legacy Notion" });
    const row = serverRow("Legacy Notion");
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
      const harness = mountSignedInTeamPage(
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

  it("opens the credential editor on a custom credential conflict without changing credentials", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "770e8400-e29b-41d4-a716-446655440010",
      name: "Work Notion gateway",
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
      name: `MCP_${declaration.serverId.replace(/-/g, "").toUpperCase()}_Headers`,
      destinations: [new URL(entry.url).host],
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({ servers: () => [declaration], hostServers: [] }),
      "environment.secrets.list": () => ({
        secrets: [customHeaderSecret],
        removed: [],
      }),
    });
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [response()] }),
    }));
    let patchBody: unknown;
    harness.cloudResponses.set(
      `PATCH ${BASE}/mcp-servers/${declaration.serverId}`,
      (request) => {
        patchBody = request.body;
        Object.assign(declaration, { name: "My Notion gateway" });
        return { status: 200, text: JSON.stringify({ server: response() }) };
      },
    );
    const { wire, runtime } = await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "connector_credential_conflict", null),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Work Notion gateway" });
    const row = serverRow("Work Notion gateway");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));

    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText<HTMLInputElement>("Name");
    expect(nameInput.value).toBe("Work Notion gateway");
    expect(nameInput.disabled).toBe(false);
    expect(
      await screen.findByText(
        "Remove the existing credential before connecting.",
      ),
    ).toBeTruthy();
    // A custom server presses with its own id and revision; a catalogue id
    // never stands in for it.
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "tools",
      selection: {
        catalogueId: null,
        part: "tools",
        serverId: declaration.serverId,
        offer: { tools: "disconnected", events: null },
        actionSnapshot: {
          tools: {
            serverId: declaration.serverId,
            updatedAt: "1970-01-01T00:00:00.010Z",
          },
          install: null,
        },
      },
    });
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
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
    await userEvent.type(nameInput, "My Notion gateway");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(patchBody).toMatchObject({ name: "My Notion gateway" }),
    );
    expect(patchBody).not.toHaveProperty("pat");
    expect(patchBody).not.toHaveProperty("patSecretId");
    expect(patchBody).not.toHaveProperty("customHeaders");
    expect(
      await screen.findByRole("button", { name: "Remove My Notion gateway" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Remove the existing credential before connecting."),
    ).toBeNull();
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
      const harness = mountSignedInTeamPage(poolSource("editor"), {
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
    const harness = mountSignedInTeamPage(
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

  it("shows and clears the fixed-client guidance in the new-server fallback form", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "asana",
    );
    if (entry === undefined)
      throw new Error("Asana is missing from the catalogue.");
    const serverId = "770e8400-e29b-41d4-a716-446655440003";
    let declaration = declaredServer({
      serverId,
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let created = false;
    let saved = false;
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
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => (created ? [declaration] : []),
        hostServers: [],
      }),
    );
    exposeDisconnectedToolsService(harness, entry.id);
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
      created = true;
      saved = true;
      return { status: 201, text: JSON.stringify({ server: wire() }) };
    });
    harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => {
      saved = true;
      declaration = {
        ...declaration,
        item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
      };
      return { status: 200, text: "{}" };
    });
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: created ? [wire()] : [] }),
    }));
    // The deployment has no fixed client for Asana: the refusal comes from the
    // capability read, before any server is created.
    const { wire: returns, runtime } = await mountConnectorReturns(harness, {
      fixedMcpCatalogueIds: [],
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const asanaRow = (await screen.findAllByRole("listitem")).find((row) =>
      row.textContent.includes(entry.name),
    );
    if (asanaRow === undefined)
      throw new Error("Asana catalogue row was not rendered.");
    const requestStart = harness.cloudRequests.length;
    fireEvent.click(within(asanaRow).getByRole("button", { name: "Connect" }));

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
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(connectorReturnSteps(harness, requestStart)).toEqual([
      "GET capabilities",
    ]);
    expect(postPaths(harness)).toEqual([]);
    expect(returns.prepares()).toEqual([]);
    expect(runtime.opened).toEqual([]);
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "synthetic-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
  });

  it("shows and clears the fixed-client guidance in the existing row's token editor", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "asana",
    );
    if (entry === undefined)
      throw new Error("Asana is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "770e8400-e29b-41d4-a716-446655440001",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let saved = false;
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
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [wire()] }),
    }));
    harness.cloudResponses.set(
      `PATCH ${BASE}/mcp-servers/${declaration.serverId}`,
      () => {
        saved = true;
        return { status: 200, text: JSON.stringify({ server: wire() }) };
      },
    );
    harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));
    const { wire: returns } = await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "oauth_client_unconfigured", null),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Asana" });
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(
      within(serverRow("Asana")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(
      authnWritesSince(harness, fetchStart).map(({ method, path }) => ({
        method,
        path,
      })),
    ).toEqual([
      { method: "POST", path: `${BASE}/connector-returns/mcp/prepare` },
    ]);
    expect(returns.prepares().at(0)?.body).toMatchObject({
      selection: { catalogueId: null, serverId: declaration.serverId },
    });
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "synthetic-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
  });

  describe("a server created before a fixed-client refusal", () => {
    const createdId = "770e8400-e29b-41d4-a716-446655440002";

    /** Asana's row with no server yet; the refusal comes from prepare, after the create. */
    async function mountCreatedBeforeRefusal() {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "asana",
      );
      if (entry === undefined)
        throw new Error("Asana is missing from the catalogue.");
      let declaration = declaredServer({
        serverId: createdId,
        name: entry.id,
        url: entry.url,
        item: null,
      });
      let created = false;
      let saved = false;
      let refused = false;
      const held = Promise.withResolvers<{ status: number; text: string }>();
      const listRead = Promise.withResolvers<void>();
      const wireServer = () => {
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
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => (created ? [declaration] : []),
          hostServers: [],
        }),
      );
      const createdSnapshot = {
        tools: { serverId: createdId, updatedAt: "2026-12-12T08:31:00.000Z" },
        install: null,
      };
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "linear",
              tools: { status: "disconnected", serverId: null },
              events: null,
              actionSnapshot: EMPTY_ACTION_SNAPSHOT,
            },
            {
              catalogueId: entry.id,
              tools: {
                status: "disconnected",
                serverId: created ? createdId : null,
              },
              events: null,
              actionSnapshot: created ? createdSnapshot : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        }),
      }));
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => {
        if (refused) {
          listRead.resolve();
          return held.promise;
        }
        return {
          status: 200,
          text: JSON.stringify({ servers: created ? [wireServer()] : [] }),
        };
      });
      harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
        created = true;
        return { status: 201, text: JSON.stringify({ server: wireServer() }) };
      });
      harness.cloudResponses.set(
        `PATCH ${BASE}/mcp-servers/${createdId}`,
        () => {
          saved = true;
          return {
            status: 200,
            text: JSON.stringify({ server: wireServer() }),
          };
        },
      );
      harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => {
        declaration = {
          ...declaration,
          item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
        };
        return { status: 200, text: "{}" };
      });
      const signIn = controlTeamSignIn(harness);
      const returns = await mountConnectorReturns(harness, {
        prepare: () => {
          refused = true;
          return wireRefusal(409, "oauth_client_unconfigured", null);
        },
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = (await screen.findAllByRole("listitem")).find((item) =>
        item.textContent.includes(entry.name),
      );
      if (row === undefined)
        throw new Error("Asana catalogue row was not rendered.");
      return {
        harness,
        row,
        entry,
        createdSnapshot,
        signIn,
        ...returns,
        release: () =>
          held.resolve({
            status: 200,
            text: JSON.stringify({ servers: [wireServer()] }),
          }),
        listReadStarted: listRead.promise,
      };
    }

    function linearConnect(): HTMLElement {
      const linear = screen
        .getAllByRole("listitem")
        .find((item) => item.textContent.includes("Linear"));
      if (!linear) throw new Error("Missing Linear row");
      return within(linear).getByRole("button", { name: "Connect" });
    }

    it("adds a token to the created row once its list read returns", async () => {
      const mounted = await mountCreatedBeforeRefusal();
      const { harness, row, entry, createdSnapshot, wire } = mounted;
      expect(linearConnect()).toHaveProperty("disabled", false);
      const fetchStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );
      await mounted.listReadStarted;
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      // The lookup holds every other press until the created server is read.
      expect(linearConnect()).toHaveProperty("disabled", true);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        authnWritesSince(harness, fetchStart).filter(
          (write) =>
            write.method === "POST" && write.path === `${BASE}/mcp-servers`,
        ),
      ).toHaveLength(1);
      mounted.release();
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
        "value",
        entry.url,
      );
      expect(
        within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE),
      ).toBeTruthy();
      expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(
        1,
      );
      await waitFor(() => {
        expect(
          JSON.stringify(
            harness.queryClient.getQueriesData({
              queryKey: ["environment", "connector-services"],
            }),
          ),
        ).toContain(createdSnapshot.tools.updatedAt);
      });
      await userEvent.type(
        within(dialog).getByLabelText("Secret value"),
        "test-token",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await waitFor(() =>
        expect(
          authnWritesSince(harness, fetchStart).map(({ method, path }) => ({
            method,
            path,
          })),
        ).toEqual([
          { method: "POST", path: `${BASE}/mcp-servers` },
          { method: "POST", path: `${BASE}/connector-returns/mcp/prepare` },
          { method: "PATCH", path: `${BASE}/mcp-servers/${createdId}` },
          { method: "PUT", path: `${BASE}/items/mcp_server` },
        ]),
      );
      const writes = authnWritesSince(harness, fetchStart);
      expect(writes[0]?.body).toMatchObject({
        catalogueId: entry.id,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      });
      expect(wire.prepares().at(0)?.body).toMatchObject({
        selection: {
          catalogueId: entry.id,
          serverId: createdId,
          actionSnapshot: createdSnapshot,
        },
      });
      expect(writes[2]?.body).toMatchObject({
        catalogueId: entry.id,
        actionSnapshot: createdSnapshot,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
    });

    it("does not open the token editor for a held lookup once the originating sign-in has ended", async () => {
      const mounted = await mountCreatedBeforeRefusal();
      const { harness, row, signIn } = mounted;
      const listFetching = () =>
        harness.queryClient.isFetching({
          predicate: (query) =>
            query.queryKey.includes(
              "environment.configuration.mcpServers.list",
            ),
        });
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );
      await mounted.listReadStarted;
      expect(listFetching()).toBeGreaterThan(0);

      // Only the sign-in that pressed ends; the page stays visible.
      signIn.reenter();
      mounted.release();
      await waitFor(() => expect(listFetching()).toBe(0));
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: ["environment", "connector-services"],
        });
      });
      // An enabled Linear press shows the lookup released its hold.
      await waitFor(() =>
        expect(linearConnect()).toHaveProperty("disabled", false),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
    });
  });

  it.each([
    { label: "omits the created server", listFailure: false },
    { label: "fails to reload the server list", listFailure: true },
  ])(
    "keeps browser sign-in guidance when the created server cannot be reloaded and the list $label",
    async ({ listFailure }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "asana",
      );
      if (entry === undefined)
        throw new Error("Asana is missing from the catalogue.");
      const declaration = declaredServer({
        serverId: SELECTED_TOOLS_SERVER_ID,
        name: entry.id,
        url: entry.url,
        item: null,
      });
      let created = false;
      let refused = false;
      const list: ListControl = {
        mode: "open",
        held: Promise.withResolvers<void>(),
      };
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [], hostServers: [] }),
      );
      const linear = {
        catalogueId: "linear",
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      };
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: entry.id,
              tools: {
                status: "disconnected",
                serverId: created ? declaration.serverId : null,
              },
              events: null,
              actionSnapshot: created
                ? CREATED_ACTION_SNAPSHOT
                : EMPTY_ACTION_SNAPSHOT,
            },
            // Only the failed-list variant offers a second connector, so its
            // row proves the page is on its rows, not the gate.
            ...(refused && listFailure ? [linear] : []),
          ],
        }),
      }));
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, async () => {
        if (list.mode === "held") {
          await list.held.promise;
          return { status: 500, text: JSON.stringify({}) };
        }
        if (list.mode === "failing")
          return { status: 500, text: JSON.stringify({}) };
        if (list.mode === "recovered")
          return {
            status: 200,
            text: JSON.stringify({ servers: [server] }),
          };
        return {
          status: 200,
          text: JSON.stringify({
            servers: created && !refused ? [server] : [],
          }),
        };
      });
      harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
        created = true;
        return { status: 201, text: JSON.stringify({ server }) };
      });
      const { wire } = await mountConnectorReturns(harness, {
        prepare: () => {
          refused = true;
          if (listFailure) list.mode = "held";
          return wireRefusal(409, "oauth_client_unconfigured", null);
        },
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = (await screen.findAllByRole("listitem")).find((item) =>
        item.textContent.includes(entry.name),
      );
      if (row === undefined)
        throw new Error("Asana catalogue row was not rendered.");
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      if (listFailure) {
        await expectFailedListGateThenRecovery(harness, list);
      } else {
        expect(
          await screen.findByText(BROWSER_SIGN_IN_UNAVAILABLE),
        ).toBeTruthy();
        expect(
          await screen.findByText("Couldn't read this connector. Try again."),
        ).toBeTruthy();
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toEqual([]);
      expect(
        postPaths(harness).filter((path) => path === `${BASE}/mcp-servers`),
      ).toHaveLength(1);
    },
  );

  it("connects first-time Linear from the visit when tools has no server id yet", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "linear",
    );
    if (entry === undefined)
      throw new Error("Linear is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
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
    let created = false;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "linear",
            tools: {
              status: "disconnected",
              serverId: created ? SELECTED_TOOLS_SERVER_ID : null,
            },
            events: null,
            actionSnapshot: created
              ? CREATED_ACTION_SNAPSHOT
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: created
          ? [oauthAuthnServer(declaration, "DISCONNECTED", false)]
          : [],
      }),
    }));
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
      created = true;
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      };
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {});
    render(
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "linear",
          onReturn: () => undefined,
        }}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy();
    const continueInBrowser = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    if (!(continueInBrowser instanceof HTMLButtonElement)) {
      throw new Error("Continue in browser is not a button");
    }
    await waitFor(() => expect(continueInBrowser.disabled).toBe(false));
    await userEvent.click(continueInBrowser);

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
      `${BASE}/connector-returns/mcp/start`,
    ]);
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeLessThan(requestIndex(harness, "POST", `${BASE}/mcp-servers`));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "tools",
      selection: {
        catalogueId: "linear",
        part: "tools",
        serverId: SELECTED_TOOLS_SERVER_ID,
        actionSnapshot: CREATED_ACTION_SNAPSHOT,
      },
    });
  });

  it("creates a no-sign-in catalogue server with one POST carrying the rendered absence fence and no server id", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "context7",
    );
    if (entry === undefined)
      throw new Error("Context7 is missing from the catalogue.");
    const createdId = "880e8400-e29b-41d4-a716-446655440020";
    const created = declaredServer({
      serverId: createdId,
      name: entry.id,
      url: entry.url,
      item: null,
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: entry.id,
            tools: { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [] }),
    }));
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => ({
      status: 201,
      text: JSON.stringify({ server: authnMcpServer(created) }),
    }));
    harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined)
      throw new Error("Context7 catalogue row was not rendered.");
    await userEvent.click(within(row).getByRole("button", { name: "Add" }));

    // The hand-over is the create's last effect; the checks below follow it.
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    const writes = authnWritesSince(harness, 0);
    expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: "POST", path: `${BASE}/mcp-servers` },
      { method: "PUT", path: `${BASE}/items/mcp_server` },
    ]);
    expect(writes[0]?.body).toMatchObject({
      name: entry.id,
      transport: "http",
      url: entry.url,
      catalogueId: entry.id,
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
    expect(writes[0]?.body).not.toHaveProperty("serverId");
    expect(writes[1]?.body).toEqual({
      key: entry.id,
      os: null,
      value: { mcpServerId: createdId, toolToggles: {} },
      revision: null,
      upload: null,
    });
    // This catalogue entry needs no sign-in: no return is read or started.
    expect(connectorReturnSteps(harness, 0)).toEqual([]);
  });

  it("keeps Add custom connected to the existing HTTP and command form", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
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

describe("one press creates then connects", () => {
  const OTHER_TOOLS_SERVER_ID = "880e8400-e29b-41d4-a716-446655440003";

  function notionEntry() {
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined) {
      throw new Error("Notion is missing from the catalogue.");
    }
    return entry;
  }

  function servicesServerId(services: "match" | "other" | "absent") {
    if (services === "match") return SELECTED_TOOLS_SERVER_ID;
    if (services === "other") return OTHER_TOOLS_SERVER_ID;
    return null;
  }

  function freshSnapshot(serverId: string) {
    return {
      tools: { serverId, updatedAt: "2026-12-12T08:31:00.000Z" },
      install: null,
    };
  }

  async function pressNotionConnect(input: {
    readonly createStatus: 201 | 401 | 409;
    readonly services: "match" | "other" | "absent";
    readonly prepare: ConnectorReturnWireOptions["prepare"];
    readonly switchSignIn: boolean;
  }) {
    negotiateMethods(ALL_METHODS);
    const entry = notionEntry();
    const declaration = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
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
    let created = false;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      // The server list shows the created server once the create has answered.
      handlers({
        servers: () =>
          created && input.createStatus === 201 ? [declaration] : [],
        hostServers: [],
      }),
    );
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers:
          created && input.createStatus === 201
            ? [oauthAuthnServer(declaration, "DISCONNECTED", false)]
            : [],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const serverId = servicesServerId(input.services);
      const show = created && serverId !== null;
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "notion",
              tools: {
                status: "disconnected",
                serverId: show ? serverId : null,
              },
              events: null,
              actionSnapshot: show
                ? freshSnapshot(serverId)
                : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        }),
      };
    });
    const signIn = input.switchSignIn ? controlTeamSignIn(harness) : null;
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
      created = true;
      signIn?.reenter();
      if (input.createStatus === 409)
        return wireRefusal(409, "revision_conflict", null);
      if (input.createStatus === 401) return { status: 401, text: "{}" };
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      };
    });
    const returns = await mountConnectorReturns(harness, {
      prepare: input.prepare,
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined) {
      throw new Error("Notion catalogue row was not rendered.");
    }
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    return { harness, row, ...returns };
  }

  it("creates the server after the capability read, prepares its fresh snapshot, and starts once", async () => {
    const { harness, wire, runtime } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: null,
      switchSignIn: false,
    });
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
      `${BASE}/connector-returns/mcp/start`,
    ]);
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeLessThan(requestIndex(harness, "POST", `${BASE}/mcp-servers`));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      selection: {
        catalogueId: "notion",
        part: "tools",
        serverId: SELECTED_TOOLS_SERVER_ID,
        actionSnapshot: freshSnapshot(SELECTED_TOOLS_SERVER_ID),
      },
    });
    expect(wire.starts()).toHaveLength(1);
  });

  it("stops waiting through the attempt's own cancel and returns the row to Connect", async () => {
    const { row, wire, runtime } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: null,
      switchSignIn: false,
    });
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(await within(row).findByText(/^Waiting for /u)).toBeTruthy();
    await userEvent.click(
      await within(row).findByRole("button", { name: "Cancel" }),
    );

    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy(),
    );
    expect(wire.starts()).toHaveLength(1);
    expect(runtime.saved()).toEqual([]);
  });

  it("stops after a create conflict and does not prepare", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 409,
      services: "absent",
      prepare: null,
      switchSignIn: false,
    });
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.capabilityReads()).toBe(1);
    expect(wire.prepares()).toEqual([]);
  });

  it("preserves a sign-in refusal for an empty create 401 and does not prepare", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 401,
      services: "absent",
      prepare: null,
      switchSignIn: false,
    });

    expect(
      await screen.findByText("Sign in to Traycer again to connect."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.prepares()).toEqual([]);
  });

  it("stops when the fresh row is a different server", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "other",
      prepare: null,
      switchSignIn: false,
    });
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.prepares()).toEqual([]);
  });

  it("stops when the sign-in changes before prepare", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: null,
      switchSignIn: true,
    });
    await waitFor(() =>
      expect(
        requestIndex(harness, "POST", `${BASE}/mcp-servers`),
      ).toBeGreaterThanOrEqual(0),
    );
    // The press has finished once nothing is mutating: it stopped, not waited.
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.prepares()).toEqual([]);
  });

  it("stops after a prepare conflict and does not resend or start", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: () => wireRefusal(409, "revision_conflict", null),
      switchSignIn: false,
    });
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
    ]);
    expect(wire.prepares().at(0)?.body).toMatchObject({
      selection: { actionSnapshot: freshSnapshot(SELECTED_TOOLS_SERVER_ID) },
    });
    expect(wire.starts()).toEqual([]);
  });

  it("preserves a sign-in refusal for an empty prepare 401 without retrying", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: () => ({ status: 401, text: "{}" }),
      switchSignIn: false,
    });

    expect(
      await screen.findByText("Sign in to Traycer again to connect."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
    ]);
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toEqual([]);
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
  jpg: (bytes) => bytes.subarray(0, 3).toString("latin1") === "\xff\xd8\xff",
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
  const row = (await screen.findByText(label, { exact: true })).closest("li");
  if (row === null) throw new Error(`${label} is not inside a list row.`);
  return row;
}

describe("connector marks", () => {
  it("shows every catalogue entry's own mark in the light and the dark theme", async () => {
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    for (const entry of CONNECTOR_CATALOGUE) {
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    for (const { catalogueId } of serviceOnlyCases) {
      const entry = CONNECTOR_SERVICE_ONLY_CATALOGUE.find(
        (candidate) => candidate.id === catalogueId,
      );
      if (entry === undefined)
        throw new Error(
          `${catalogueId} is missing from the service catalogue.`,
        );
      const { light, dark } = themedMarks(await listItemFor(entry.name));
      expectBundledMark(light);
      expectBundledMark(dark);
    }
    await screen.findByText("Team tools", { exact: true });
    const customRow = serverRow("Team tools");
    expect(customRow.querySelectorAll("img")).toHaveLength(0);
    expect(within(customRow).getByText("T", { exact: true })).toBeTruthy();
  });
});

describe("GitHub servers beside the generic sign-in", () => {
  /** The closest element around a server's name and its Disconnect button. */
  function serverCard(name: string): HTMLElement {
    let node = screen.getByRole("button", {
      name: "Disconnect",
    }).parentElement;
    while (node !== null && within(node).queryByText(name) === null)
      node = node.parentElement;
    if (node === null) throw new Error(`No card around ${name}.`);
    return node;
  }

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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("button", { name: "Disconnect" });
      const card = serverCard("Old GitHub");

      expect(
        within(card).getByRole("button", { name: /^Old GitHub/u }),
      ).toHaveProperty("disabled", true);
      expect(
        within(card).queryByRole("button", { name: "Connect" }),
      ).toBeNull();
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await userEvent.click(
        await screen.findByRole("button", { name: "Add custom" }),
      );
      const dialog = await screen.findByRole("dialog");
      await userEvent.type(within(dialog).getByLabelText("Name"), "gh");
      await userEvent.type(
        within(dialog).getByLabelText("Web address"),
        address,
      );

      expect(
        within(dialog).getByText(GITHUB_ACCOUNT_COPY.reserved),
      ).toBeTruthy();
      expect(within(dialog).queryByLabelText("Credential")).toBeNull();
      expect(
        within(dialog).getByRole("button", { name: "Add" }),
      ).toHaveProperty("disabled", true);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toEqual([]);
      expect(wire.capabilityReads()).toBe(0);
      expect(connectorReturnSteps(harness, 0)).toEqual([]);
      expect(postPaths(harness)).toEqual([]);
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText(/octo-1/u);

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

describe("a Connect visit that reconnects Slack", () => {
  /** Holds the visit as Settings does, over a page that can come down. */
  function SlackVisit(props: {
    readonly reconnect: boolean;
    readonly onReturn: (connected: boolean) => void;
  }) {
    const reconnect = useConnectorReconnect(props.reconnect);
    return (
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "slack",
          ...(reconnect === undefined ? {} : { reconnect }),
          onReturn: props.onReturn,
        }}
      />
    );
  }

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
    await userEvent.click(retry);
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
    readonly reconnect: boolean;
    readonly prepare: ConnectorReturnWireOptions["prepare"];
  }) {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    const slack = { authorized: false };
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          options.connected
            ? slackAt(slack.authorized ? 2 : 1)
            : slackConnectorService(false),
        ],
      }),
    }));
    const { wire, runtime } = await mountConnectorReturns(harness, {
      prepare: options.prepare,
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
    const onReturn = vi.fn<(connected: boolean) => void>();
    const page = () => (
      <SlackVisit reconnect={options.reconnect} onReturn={onReturn} />
    );
    const view = render(page(), { wrapper: harness.Wrapper });
    return {
      harness,
      wire,
      runtime,
      slack,
      onReturn,
      renderAgain: () => view.rerender(page()),
    };
  }

  async function continueButton(): Promise<HTMLElement> {
    const button = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    return button;
  }

  it("opens Slack's page by itself once, and returns only once the install has changed", async () => {
    const visit = await mountSlackVisit({
      connected: true,
      reconnect: true,
      prepare: null,
    });

    await waitFor(() =>
      expect(visit.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    visit.renderAgain();
    await act(async () => {
      await visit.harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    expect(visit.wire.prepares().map((call) => call.provider)).toEqual([
      "slack",
    ]);
    expect(visit.onReturn).not.toHaveBeenCalled();

    visit.slack.authorized = true;
    act(() => {
      refreshConnectorReturns();
    });
    await waitFor(() =>
      expect(visit.onReturn).toHaveBeenCalledExactlyOnceWith(true),
    );
    expect(visit.runtime.opened).toHaveLength(1);
  });

  it("returns at once without `reconnect`, starting nothing", async () => {
    const visit = await mountSlackVisit({
      connected: true,
      reconnect: false,
      prepare: null,
    });

    await waitFor(() =>
      expect(visit.onReturn).toHaveBeenCalledExactlyOnceWith(true),
    );
    expect(returnView(connectorKey("env-a", "slack", null))).toBeNull();
    expect(visit.wire.prepares()).toEqual([]);
  });

  it("waits for Continue in browser without `reconnect`", async () => {
    const visit = await mountSlackVisit({
      connected: false,
      reconnect: false,
      prepare: null,
    });
    const button = await continueButton();
    expect(returnView(connectorKey("env-a", "slack", null))).toBeNull();

    await userEvent.click(button);

    await waitFor(() =>
      expect(visit.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
  });

  it("does not start again by itself after a failed start, and Continue in browser still does", async () => {
    let prepares = 0;
    const visit = await mountSlackVisit({
      connected: true,
      reconnect: true,
      prepare: () => {
        prepares += 1;
        return prepares === 1 ? wireRefusal(409, "name_taken", null) : null;
      },
    });
    await waitFor(() =>
      expect(returnView(connectorKey("env-a", "slack", null))?.state.kind).toBe(
        "failed",
      ),
    );
    const button = await continueButton();
    visit.renderAgain();
    expect(visit.wire.prepares()).toHaveLength(1);
    expect(visit.onReturn).not.toHaveBeenCalled();

    await userEvent.click(button);

    await waitFor(() =>
      expect(visit.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    expect(visit.wire.prepares()).toHaveLength(2);
  });

  it("does not start again by itself after a cancelled attempt, and Continue in browser still does", async () => {
    const visit = await mountSlackVisit({
      connected: true,
      reconnect: true,
      prepare: null,
    });
    await waitFor(() =>
      expect(visit.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel.hasAttribute("disabled")).toBe(false));

    await userEvent.click(cancel);

    const button = await continueButton();
    expect(returnView(connectorKey("env-a", "slack", null))).toBeNull();
    expect(visit.wire.prepares()).toHaveLength(1);
    expect(visit.onReturn).not.toHaveBeenCalled();

    await userEvent.click(button);

    await waitFor(() => expect(visit.runtime.opened).toHaveLength(2));
    expect(visit.wire.prepares()).toHaveLength(2);
  });

  it("does not start again by itself when a failed read is retried after a cancel", async () => {
    const visit = await mountSlackVisit({
      connected: true,
      reconnect: true,
      prepare: null,
    });
    await waitFor(() =>
      expect(visit.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel.hasAttribute("disabled")).toBe(false));
    await userEvent.click(cancel);
    await continueButton();

    await failThenRetry(visit.harness, () => Promise.resolve());

    await continueButton();
    expect(visit.wire.prepares()).toHaveLength(1);
    expect(visit.onReturn).not.toHaveBeenCalled();
  });

  it("returns after a failed read when Slack was authorized while the page was down", async () => {
    const visit = await mountSlackVisit({
      connected: true,
      reconnect: true,
      prepare: null,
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
});
