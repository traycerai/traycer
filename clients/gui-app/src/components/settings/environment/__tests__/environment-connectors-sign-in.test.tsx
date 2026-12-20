import {
  openConnectorAuthorization,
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
import { notifyManager } from "@tanstack/react-query";
import { toast } from "sonner";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";
import { HOST_METHOD_POLL_TABLE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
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
} from "./environment-connectors-support";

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
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";

/** The snapshot of a disconnected Notion row: its created server's, or the absence. */
function disconnectedSnapshot(created: boolean) {
  if (created) return CREATED_ACTION_SNAPSHOT;
  return EMPTY_ACTION_SNAPSHOT;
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

function disconnectedNotionServiceAnswer() {
  return {
    connectors: [
      {
        catalogueId: "notion",
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      },
    ],
  } as const;
}

function exposeDisconnectedNotionService(harness: TeamPageHarness): void {
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify(disconnectedNotionServiceAnswer()),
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

      expect(
        within(selectedListItem).getByRole("button", {
          name: connected ? "Disconnect" : "Connect",
        }),
      ).toBeTruthy();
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

describe("Connector sign-in", () => {
  it.each([false, true])(
    "creates a connector and can stop waiting after connection: %s",
    async (stopAfterConnection) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "notion",
      );
      if (entry === undefined)
        throw new Error("Notion is missing from the catalogue.");

      const base = "/api/v3/environments/env-a";
      const declarations: EnvironmentMcpServerDeclaration[] = [];
      const statuses = new Map<string, string>();
      const serverId = SELECTED_TOOLS_SERVER_ID;
      const authorizationUrl =
        "https://notion.example.test/oauth/authorize?state=opaque";
      let relayPatPresent = false;
      let pendingListReads = 0;
      let pollingStarted = false;
      let firstPollResolved = false;
      let secondPollResolved = false;
      let firstPendingListRead: (() => void) | undefined;
      let secondPendingListRead: (() => void) | undefined;
      const firstPollRead = new Promise<void>((resolve) => {
        firstPendingListRead = resolve;
      });
      const secondPollRead = new Promise<void>((resolve) => {
        secondPendingListRead = resolve;
      });
      const authnServer = (declaration: EnvironmentMcpServerDeclaration) =>
        oauthAuthnServer(
          declaration,
          statuses.get(declaration.serverId) ?? "DISCONNECTED",
          relayPatPresent,
        );

      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => declarations,
          hostServers: [],
        }),
      );
      const createBodies: unknown[] = [];
      harness.cloudResponses.set(`POST ${base}/mcp-servers`, (request) => {
        createBodies.push(request.body);
        const declaration = declaredServer({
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
        declarations.push(declaration);
        statuses.set(serverId, "DISCONNECTED");
        return {
          status: 201,
          text: JSON.stringify({ server: authnServer(declaration) }),
        };
      });
      harness.cloudResponses.set(
        `POST ${base}/mcp-servers/${serverId}/connect`,
        () => {
          statuses.set(serverId, "CONNECTING");
          pendingListReads = 0;
          pollingStarted = false;
          const declaration = declarations.at(0);
          if (declaration === undefined)
            throw new Error("Connector was not created.");
          return {
            status: 200,
            text: JSON.stringify({
              server: authnServer(declaration),
              authorizationUrl,
            }),
          };
        },
      );
      const listConnectors = (): { status: number; text: string } => {
        if (pollingStarted && pendingListReads < 2) {
          pendingListReads += 1;
          if (pendingListReads === 1) {
            statuses.set(serverId, "CONNECTED");
            relayPatPresent = true;
            firstPollResolved = true;
            firstPendingListRead?.();
          } else {
            const declaration = declarations.at(0);
            if (declaration !== undefined) {
              declarations[0] = {
                ...declaration,
                item: {
                  key: entry.id,
                  revision: 4,
                  toolToggles: {},
                  offFor: [],
                },
              };
            }
            secondPollResolved = true;
            secondPendingListRead?.();
          }
        }
        return {
          status: 200,
          text: JSON.stringify({ servers: declarations.map(authnServer) }),
        };
      };
      harness.cloudResponses.set(`GET ${base}/mcp-servers`, listConnectors);
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
        const connected = statuses.get(serverId) === "CONNECTED";
        const created = declarations.some((row) => row.serverId === serverId);
        return {
          status: 200,
          text: JSON.stringify({
            connectors: [
              {
                catalogueId: entry.id,
                tools: connected
                  ? { status: "connected", serverId }
                  : {
                      status: "disconnected",
                      serverId: created ? serverId : null,
                    },
                events: null,
                actionSnapshot: connected
                  ? {
                      tools: {
                        serverId,
                        updatedAt: "2026-12-12T08:30:00.000Z",
                      },
                      install: null,
                    }
                  : disconnectedSnapshot(created),
              },
            ],
          }),
        };
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const catalogueRow = (await screen.findAllByRole("listitem")).find(
        (row) => row.textContent.includes(entry.name),
      );
      if (catalogueRow === undefined)
        throw new Error("Notion catalogue row was not rendered.");
      const fetchStart = harness.cloudRequests.length;
      vi.useFakeTimers();
      notifyManager.setScheduler((callback) => {
        callback();
      });
      const openedAuthorization = new Promise<void>((resolve) => {
        openConnectorAuthorization.mockImplementation(() => {
          resolve();
          return Promise.resolve(undefined);
        });
      });
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      await act(async () => {
        fireEvent.click(
          within(catalogueRow).getByRole("button", { name: "Connect" }),
        );
        await openedAuthorization;
      });
      expect(openConnectorAuthorization).toHaveBeenCalledWith(
        authorizationUrl,
        "auth",
        null,
      );
      expect(createBodies).toHaveLength(1);
      expect(
        CONNECTOR_CATALOGUE.every((candidate) =>
          /^[a-z][a-z0-9-]{0,63}$/u.test(candidate.id),
        ),
      ).toBe(true);
      expect(createBodies[0]).toMatchObject({
        name: entry.id,
        transport: "http",
        url: entry.url,
        oauth: true,
        catalogueId: entry.id,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      });
      expect(declarations[0]?.item).toBeNull();
      const writes = authnWritesSince(harness, fetchStart);
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        { method: "POST", path: `${base}/mcp-servers` },
        { method: "POST", path: `${base}/mcp-servers/${serverId}/connect` },
      ]);
      expect(writes.at(1)?.body).toEqual({
        catalogueId: entry.id,
        actionSnapshot: CREATED_ACTION_SNAPSHOT,
      });
      const listQuery = harness.queryClient
        .getQueryCache()
        .findAll({
          predicate: (query) =>
            query.queryKey.includes(
              "environment.configuration.mcpServers.list",
            ),
        })
        .at(0);
      if (listQuery === undefined)
        throw new Error("Connector list query was not cached.");
      const intervalMs =
        HOST_METHOD_POLL_TABLE["environment.configuration.mcpServers.list"].poll
          .intervalMs;
      expect(intervalMs).toBe(5_000);
      expect(listQuery.getObserversCount()).toBeGreaterThan(0);
      pollingStarted = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(intervalMs);
      });
      expect(firstPollResolved).toBe(true);
      await act(async () => {
        await firstPollRead;
      });
      const connectedRow = serverRow(entry.name);
      expect(within(connectedRow).getByText("Connected")).toBeTruthy();
      expect(within(connectedRow).queryByText("Connecting")).toBeNull();
      expect(authnWritesSince(harness, fetchStart)).toEqual(writes);
      const stop = screen.getByRole("button", { name: "Stop waiting" });
      const disconnect = within(connectedRow).getByRole("button", {
        name: "Disconnect",
      });
      expect(disconnect).toHaveProperty("disabled", true);
      if (stopAfterConnection) {
        act(() => {
          fireEvent.click(stop);
        });
        expect(
          screen.queryByRole("button", { name: "Stop waiting" }),
        ).toBeNull();
        expect(disconnect).toHaveProperty("disabled", false);
        expect(connectorHandOver).not.toHaveBeenCalled();
        return;
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(intervalMs);
      });
      expect(secondPollResolved).toBe(true);
      await act(async () => {
        await secondPollRead;
      });
      expect(pendingListReads).toBe(2);
      expect(within(connectedRow).getByText("Connected")).toBeTruthy();
      expect(within(connectedRow).queryByText("Connecting")).toBeNull();
      expect(
        within(connectedRow).getByRole("button", { name: "Disconnect" }),
      ).toBeTruthy();
      expect(listQuery.state.data).toMatchObject([
        {
          serverId,
          oauthConnected: true,
          item: { key: entry.id, revision: 4 },
        },
      ]);
      expect(declarations[0]?.item?.key).toBe(entry.id);
    },
  );

  it("ignores a stale browser-open rejection after Stop waiting", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    let rejectFirstOpen: ((reason: unknown) => void) | undefined;
    let resolveSecondOpen: (() => void) | undefined;
    const firstOpen = new Promise<void>((_resolve, reject) => {
      rejectFirstOpen = reject;
    });
    const secondOpen = new Promise<void>((resolve) => {
      resolveSecondOpen = resolve;
    });
    const firstOpenStarted = new Promise<void>((resolve) => {
      openConnectorAuthorization.mockImplementationOnce(() => {
        resolve();
        return firstOpen;
      });
    });
    const secondOpenStarted = new Promise<void>((resolve) => {
      openConnectorAuthorization.mockImplementationOnce(() => {
        resolve();
        return secondOpen;
      });
    });
    const firstOpenSettled = firstOpen.catch(() => undefined);
    const declaration = declaredServer({
      serverId: "srv-unfinished-notion",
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
    let status = "DISCONNECTED";
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, status, false)],
        }),
      }),
    );
    harness.cloudResponses.set(
      `POST /api/v3/environments/env-a/mcp-servers/${declaration.serverId}/connect`,
      () => {
        status = "CONNECTING";
        return {
          status: 200,
          text: JSON.stringify({
            server: oauthAuthnServer(declaration, status, false),
            authorizationUrl: "https://notion.example.test/oauth/authorize",
          }),
        };
      },
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Notion" });
    const row = serverRow("Notion");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await firstOpenStarted;
    expect(
      await screen.findByRole("button", { name: "Stop waiting" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));

    expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await secondOpenStarted;
    rejectFirstOpen?.(new Error("stale browser open"));
    await act(async () => {
      await firstOpenSettled;
    });

    expect(
      await screen.findByRole("button", { name: "Stop waiting" }),
    ).toBeTruthy();
    expect(within(row).getByText("Connecting")).toBeTruthy();
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
    expect(
      harness.cloudRequests.some((request) =>
        new URL(request.url).pathname.endsWith("/disconnect"),
      ),
    ).toBe(false);
    expect(openConnectorAuthorization).toHaveBeenCalledTimes(2);
    resolveSecondOpen?.();
    await secondOpen;
  });

  it("keeps a query-bearing custom URL separate and suffixes a colliding native name", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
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
    let createdCatalogue = false;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "notion",
            tools: createdCatalogue
              ? {
                  status: "disconnected",
                  serverId: "660e8400-e29b-41d4-a716-446655440001",
                }
              : { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: createdCatalogue
              ? {
                  tools: {
                    serverId: "660e8400-e29b-41d4-a716-446655440001",
                    updatedAt: "2026-12-12T08:31:00.000Z",
                  },
                  install: null,
                }
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    let createBody: unknown;
    const created = declaredServer({
      serverId: "660e8400-e29b-41d4-a716-446655440001",
      name: `${entry.id}-2`,
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: createdCatalogue
            ? [
                authnMcpServer(custom),
                oauthAuthnServer(created, "DISCONNECTED", false),
              ]
            : [authnMcpServer(custom)],
        }),
      }),
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers",
      (request) => {
        createBody = request.body;
        createdCatalogue = true;
        return {
          status: 201,
          text: JSON.stringify({
            server: oauthAuthnServer(created, "DISCONNECTED", false),
          }),
        };
      },
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers/660e8400-e29b-41d4-a716-446655440001/connect",
      () => ({
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(created, "CONNECTING", false),
          authorizationUrl: "https://notion.example.test/oauth/authorize",
        }),
      }),
    );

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
    fireEvent.click(
      within(catalogueRow).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() => expect(createBody).toBeDefined());
    expect(createBody).toMatchObject({
      name: `${entry.id}-2`,
      catalogueId: entry.id,
      url: entry.url,
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      "https://notion.example.test/oauth/authorize",
      "auth",
      null,
    );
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

  it("shows and clears the fixed-client guidance in the existing row's token editor", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "existing-notion",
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
    const base = "/api/v3/environments/env-a";
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [wire()] }),
    }));
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${declaration.serverId}/connect`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      }),
    );
    harness.cloudResponses.set(
      `PATCH ${base}/mcp-servers/${declaration.serverId}`,
      () => {
        saved = true;
        return { status: 200, text: JSON.stringify({ server: wire() }) };
      },
    );
    harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Notion" });
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(
      within(serverRow("Notion")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "POST",
        path: `${base}/mcp-servers/${declaration.serverId}/connect`,
        body: {},
      },
    ]);
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "synthetic-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
  });

  it("adds a token to the row created before a fixed-client Connect refusal", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    let declaration = declaredServer({
      serverId: "770e8400-e29b-41d4-a716-446655440002",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let created = false;
    let saved = false;
    let connectRefused = false;
    let createAttempts = 0;
    let resolveCreatedList:
      | ((answer: { status: number; text: string }) => void)
      | undefined;
    let signalCreatedListRead: (() => void) | undefined;
    const createdListReadStarted = new Promise<void>((resolve) => {
      signalCreatedListRead = resolve;
    });
    const heldCreatedListRead = new Promise<{ status: number; text: string }>(
      (resolve) => {
        resolveCreatedList = resolve;
      },
    );
    const base = "/api/v3/environments/env-a";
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
    const createdTokenSnapshot = {
      tools: {
        serverId: declaration.serverId,
        updatedAt: "2026-12-12T08:31:00.000Z",
      },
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
            catalogueId: "notion",
            tools: created
              ? { status: "disconnected", serverId: declaration.serverId }
              : { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: created
              ? createdTokenSnapshot
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => {
      if (connectRefused) {
        signalCreatedListRead?.();
        return heldCreatedListRead;
      }
      return {
        status: 200,
        text: JSON.stringify({ servers: created ? [wire()] : [] }),
      };
    });
    harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => {
      createAttempts += 1;
      created = true;
      return { status: 201, text: JSON.stringify({ server: wire() }) };
    });
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${declaration.serverId}/connect`,
      () => {
        connectRefused = true;
        return {
          status: 409,
          text: JSON.stringify({ code: "oauth_client_unconfigured" }),
        };
      },
    );
    harness.cloudResponses.set(
      `PATCH ${base}/mcp-servers/${declaration.serverId}`,
      () => {
        saved = true;
        return { status: 200, text: JSON.stringify({ server: wire() }) };
      },
    );
    harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => {
      declaration = {
        ...declaration,
        item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
      };
      return { status: 200, text: "{}" };
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined)
      throw new Error("Notion catalogue row was not rendered.");
    const linearConnect = () => {
      const linear = screen
        .getAllByRole("listitem")
        .find((item) => item.textContent.includes("Linear"));
      if (!linear) throw new Error("Missing Linear row");
      return within(linear).getByRole("button", { name: "Connect" });
    };
    expect(linearConnect()).toHaveProperty("disabled", false);
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await createdListReadStarted;
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(linearConnect()).toHaveProperty("disabled", true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createAttempts).toBe(1);
    expect(
      authnWritesSince(harness, fetchStart).filter(
        (write) =>
          write.method === "POST" && write.path === `${base}/mcp-servers`,
      ),
    ).toHaveLength(1);
    if (resolveCreatedList === undefined)
      throw new Error("Created server list refetch did not start.");
    resolveCreatedList({
      status: 200,
      text: JSON.stringify({ servers: [wire()] }),
    });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    await waitFor(() => {
      expect(
        JSON.stringify(
          harness.queryClient.getQueriesData({
            queryKey: ["environment", "connector-services"],
          }),
        ),
      ).toContain("2026-12-12T08:31:00.000Z");
    });
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "test-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        authnWritesSince(harness, fetchStart).map(({ method, path }) => ({
          method,
          path,
        })),
      ).toEqual([
        { method: "POST", path: `${base}/mcp-servers` },
        {
          method: "POST",
          path: `${base}/mcp-servers/${declaration.serverId}/connect`,
        },
        {
          method: "PATCH",
          path: `${base}/mcp-servers/${declaration.serverId}`,
        },
        { method: "PUT", path: `${base}/items/mcp_server` },
      ]),
    );
    const writes = authnWritesSince(harness, fetchStart);
    expect(writes[0]?.body).toMatchObject({
      catalogueId: entry.id,
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
    expect(writes[1]?.body).toEqual({
      catalogueId: entry.id,
      actionSnapshot: createdTokenSnapshot,
    });
    expect(writes[2]?.body).toMatchObject({
      catalogueId: entry.id,
      actionSnapshot: createdTokenSnapshot,
    });
  });

  it.each([
    { label: "omits the created server", listFailure: false },
    { label: "fails to reload the server list", listFailure: true },
  ])(
    "keeps browser sign-in guidance when Connect cannot reload a created server and the list $label",
    async ({ listFailure }) => {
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
        item: null,
      });
      let created = false;
      let connectRefused = false;
      let createAttempts = 0;
      const base = "/api/v3/environments/env-a";
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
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
              tools: {
                status: "disconnected",
                serverId: created ? declaration.serverId : null,
              },
              events: null,
              actionSnapshot: created
                ? CREATED_ACTION_SNAPSHOT
                : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        }),
      }));
      harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => {
        if (connectRefused && listFailure)
          return { status: 500, text: JSON.stringify({}) };
        return {
          status: 200,
          text: JSON.stringify({
            servers: created && !connectRefused ? [server] : [],
          }),
        };
      });
      harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => {
        createAttempts += 1;
        created = true;
        return { status: 201, text: JSON.stringify({ server }) };
      });
      harness.cloudResponses.set(
        `POST ${base}/mcp-servers/${declaration.serverId}/connect`,
        () => {
          connectRefused = true;
          return {
            status: 409,
            text: JSON.stringify({ code: "oauth_client_unconfigured" }),
          };
        },
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = (await screen.findAllByRole("listitem")).find((item) =>
        item.textContent.includes(entry.name),
      );
      if (row === undefined)
        throw new Error("Notion catalogue row was not rendered.");
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      expect(await screen.findByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
      if (listFailure) {
        expect(
          await screen.findByText(/Couldn't read .*MCP servers\./u),
        ).toBeTruthy();
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      } else {
        expect(
          await screen.findByText("Couldn't read this connector. Try again."),
        ).toBeTruthy();
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(createAttempts).toBe(1);
      expect(
        authnWritesSince(harness, 0).filter(
          (write) =>
            write.method === "POST" && write.path === `${base}/mcp-servers`,
        ),
      ).toHaveLength(1);
    },
  );

  it("opens the credential editor on a header conflict without changing credentials", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "srv-notion-with-headers",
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
      name: "MCP_SRVNOTIONWITHHEADERS_Headers",
      destinations: [new URL(entry.url).host],
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({ servers: () => [declaration], hostServers: [] }),
      "environment.secrets.list": () => ({
        secrets: [customHeaderSecret],
        removed: [],
      }),
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [response()] }) }),
    );
    let patchBody: unknown;
    harness.cloudResponses.set(
      `PATCH /api/v3/environments/env-a/mcp-servers/${declaration.serverId}`,
      (request) => {
        patchBody = request.body;
        Object.assign(declaration, { name: "My Notion gateway" });
        return { status: 200, text: JSON.stringify({ server: response() }) };
      },
    );
    harness.cloudResponses.set(
      `POST /api/v3/environments/env-a/mcp-servers/${declaration.serverId}/connect`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "connector_credential_conflict" }),
      }),
    );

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
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname ===
            `/api/v3/environments/env-a/mcp-servers/${declaration.serverId}/connect`,
      ),
    ).toBe(true);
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
    expect(response().credentials.customHeaders).toEqual({
      present: true,
      secretId: "custom-header-secret",
    });
    expect(
      await screen.findByRole("button", { name: "Remove My Notion gateway" }),
    ).toBeTruthy();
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
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const serverId = "770e8400-e29b-41d4-a716-446655440003";
    let declaration = declaredServer({
      serverId,
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let created = false;
    let createAttempts = 0;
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
    exposeDisconnectedNotionService(harness);
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers",
      () => {
        createAttempts += 1;
        if (createAttempts === 1)
          return {
            status: 409,
            text: JSON.stringify({ code: "oauth_client_unconfigured" }),
          };
        created = true;
        saved = true;
        return { status: 201, text: JSON.stringify({ server: wire() }) };
      },
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/mcp_server",
      () => {
        saved = true;
        declaration = {
          ...declaration,
          item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
        };
        return { status: 200, text: "{}" };
      },
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({ servers: created ? [wire()] : [] }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const notionRow = (await screen.findAllByRole("listitem")).find((row) =>
      row.textContent.includes(entry.name),
    );
    if (notionRow === undefined)
      throw new Error("Notion catalogue row was not rendered.");
    fireEvent.click(within(notionRow).getByRole("button", { name: "Connect" }));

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
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "synthetic-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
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
  const base = "/api/v3/environments/env-a";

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

  it("connects first-time Linear from the visit when tools has no server id yet", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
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
    const base = "/api/v3/environments/env-a";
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
              ? freshSnapshot(SELECTED_TOOLS_SERVER_ID)
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: created
          ? [oauthAuthnServer(declaration, "DISCONNECTED", false)]
          : [],
      }),
    }));
    harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => {
      created = true;
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      };
    });
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`,
      () => ({
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "CONNECTING", false),
          authorizationUrl: "https://linear.app/oauth/authorize",
        }),
      }),
    );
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

    await waitFor(() => {
      expect(
        harness.cloudRequests.some(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname ===
              `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`,
        ),
      ).toBe(true);
    });
    expect(
      harness.cloudRequests
        .filter((request) => request.method === "POST")
        .map((request) => new URL(request.url).pathname),
    ).toEqual([
      `${base}/mcp-servers`,
      `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`,
    ]);
    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      "https://linear.app/oauth/authorize",
      "auth",
      null,
    );
  });

  async function pressNotionConnect(input: {
    readonly createStatus: 201 | 401 | 409;
    readonly services: "match" | "other" | "absent";
    readonly connectStatus?: 200 | 401 | 409;
    readonly switchSignIn?: boolean;
  }): Promise<TeamPageHarness> {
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
    harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => {
      created = true;
      signIn?.reenter();
      if (input.createStatus === 409) {
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict" }),
        };
      }
      if (input.createStatus === 401) return { status: 401, text: "{}" };
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      };
    });
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`,
      () => {
        if (input.connectStatus === 401) return { status: 401, text: "{}" };
        return {
          status: input.connectStatus ?? 200,
          text:
            input.connectStatus === 409
              ? JSON.stringify({ code: "revision_conflict" })
              : JSON.stringify({
                  server: oauthAuthnServer(declaration, "CONNECTING", false),
                  authorizationUrl:
                    "https://notion.example.test/oauth/authorize",
                }),
        };
      },
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined) {
      throw new Error("Notion catalogue row was not rendered.");
    }
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    return harness;
  }

  function postPaths(harness: TeamPageHarness): string[] {
    return harness.cloudRequests
      .filter((request) => request.method === "POST")
      .map((request) => new URL(request.url).pathname);
  }

  it("stops after a create conflict and does not connect", async () => {
    const harness = await pressNotionConnect({
      createStatus: 409,
      services: "absent",
    });
    expect(
      await screen.findByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${base}/mcp-servers`]);
  });

  it("preserves a sign-in refusal for an empty create 401 and does not connect", async () => {
    const harness = await pressNotionConnect({
      createStatus: 401,
      services: "absent",
    });

    expect(
      await screen.findByText("Sign in to Traycer again to connect."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${base}/mcp-servers`]);
  });

  it("stops when the fresh row is a different server", async () => {
    const harness = await pressNotionConnect({
      createStatus: 201,
      services: "other",
    });
    expect(
      await screen.findByText("Couldn't connect. Try again."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${base}/mcp-servers`]);
  });

  it("stops when the sign-in changes before connect", async () => {
    const mounted = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      switchSignIn: true,
    });
    await waitFor(() => {
      const postIndex = mounted.cloudRequests.findIndex(
        (request) => request.method === "POST",
      );
      expect(postIndex).toBeGreaterThanOrEqual(0);
      expect(
        mounted.cloudRequests.slice(postIndex + 1).some((request) => {
          return (
            request.method === "GET" &&
            new URL(request.url).pathname === CONNECTOR_SERVICES_PATH
          );
        }),
      ).toBe(true);
    });
    expect(postPaths(mounted)).toEqual([`${base}/mcp-servers`]);
  });

  it("stops after a connect conflict and does not resend", async () => {
    const harness = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      connectStatus: 409,
    });
    expect(
      await screen.findByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([
      `${base}/mcp-servers`,
      `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`,
    ]);
    const connect = harness.cloudRequests.find(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname.endsWith("/connect"),
    );
    expect(connect?.body).toEqual({
      catalogueId: "notion",
      actionSnapshot: freshSnapshot(SELECTED_TOOLS_SERVER_ID),
    });
  });

  it("preserves a sign-in refusal for an empty tools Connect 401 without retrying", async () => {
    const harness = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      connectStatus: 401,
    });

    expect(
      await screen.findByText("Sign in to Traycer again to connect."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([
      `${base}/mcp-servers`,
      `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`,
    ]);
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
