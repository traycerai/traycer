import {
  openConnectorAuthorization,
  connectorHandOver,
  connectorViewer,
  ALL_METHODS,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
  serverRow,
} from "./environment-mcp-servers-test-support";

connectorViewer.id = "team-test-user";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { notifyManager, queryOptions, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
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

const SELECTED_TOOLS_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
const CONNECTOR_SERVICES_PATH = "/api/v3/environments/env-a/connector-services";
const GITHUB_ACTION_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T08:30:00.000Z",
  },
  install: null,
} as const;
const EMPTY_ACTION_SNAPSHOT = { tools: null, install: null } as const;
const CREATED_ACTION_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T08:31:00.000Z",
  },
  install: null,
} as const;

/** The snapshot of a disconnected GitHub row: its created server's, or the absence. */
function disconnectedSnapshot(created: boolean) {
  if (created) return CREATED_ACTION_SNAPSHOT;
  return EMPTY_ACTION_SNAPSHOT;
}

function combinedConnectorAnswer(
  toolsStatus: "connected" | "disconnected",
  eventsStatus: "connected" | "disconnected",
) {
  return {
    connectors: [
      {
        catalogueId: "github",
        tools: {
          status: toolsStatus,
          serverId: SELECTED_TOOLS_SERVER_ID,
        },
        events: {
          kind: "managed_elsewhere",
          status: eventsStatus,
          installs: [],
        },
        actionSnapshot: GITHUB_ACTION_SNAPSHOT,
      },
    ],
  };
}

function disconnectedGithubServiceAnswer() {
  return {
    connectors: [
      {
        catalogueId: "github",
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      },
    ],
  } as const;
}

function exposeDisconnectedGithubService(harness: TeamPageHarness): void {
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify(disconnectedGithubServiceAnswer()),
  }));
}

describe("Unified catalogue service rows", () => {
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
        (candidate) => candidate.id === "github",
      );
      if (entry === undefined)
        throw new Error("GitHub is missing from the catalogue.");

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
        serverId: "srv-custom-github-copy",
        name: "Work GitHub custom",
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
      const customRow = serverRow("Work GitHub custom");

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
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");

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
      name: "Cached custom GitHub",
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
    expect(serverRow("Cached custom GitHub")).toBeTruthy();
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
        screen.queryByText("Cached custom GitHub", { exact: true }),
      ).toBeNull();
    });

    act(() => useAuthStore.setState({ status: "signed-in" }));
    const restoredName = await screen.findByText(entry.name, { exact: true });
    const restoredRow = restoredName.closest("li");
    if (restoredRow === null)
      throw new Error("The authorized catalogue row was not restored.");
    expect(serverRow("Cached custom GitHub")).toBeTruthy();
    expect(
      within(restoredRow).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(connectorReadCount()).toBeGreaterThan(readsBeforeUnverified),
    );
  });

  it("disconnects a connected GitHub service with one atomic request", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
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
    const disconnectPath = `${CONNECTOR_SERVICES_PATH}/github/disconnect`;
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
    expect(posted?.body).toEqual({ actionSnapshot: GITHUB_ACTION_SNAPSHOT });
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
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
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
    const disconnectPath = `${CONNECTOR_SERVICES_PATH}/github/disconnect`;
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
    expect(posts[0]?.body).toEqual({ actionSnapshot: GITHUB_ACTION_SNAPSHOT });
  });
});

describe("Connector sign-in", () => {
  it.each(["connects", "stops waiting", "stops during the hand-over"] as const)(
    "creates a connector and then %s",
    async (mode) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "github",
      );
      if (entry === undefined)
        throw new Error("GitHub is missing from the catalogue.");

      const base = "/api/v3/environments/env-a";
      const declarations: EnvironmentMcpServerDeclaration[] = [];
      const statuses = new Map<string, string>();
      const serverId = SELECTED_TOOLS_SERVER_ID;
      const authorizationUrl =
        "https://github.example.test/oauth/authorize?state=opaque";
      let relayPatPresent = false;
      let pendingListReads = 0;
      let pollingStarted = false;
      let firstPollResolved = false;
      let secondPollResolved = false;
      let firstPendingListRead: (() => void) | undefined;
      let secondPendingListRead: (() => void) | undefined;
      let releaseHandOver: (() => void) | undefined;
      const handOverHeld =
        mode === "stops during the hand-over"
          ? new Promise<void>((resolve) => {
              releaseHandOver = resolve;
            })
          : null;
      if (handOverHeld !== null) {
        connectorHandOver.mockImplementationOnce(() => handOverHeld);
      }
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
        throw new Error("GitHub catalogue row was not rendered.");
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
      if (mode === "stops waiting") {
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
      if (handOverHeld === null) return;
      // The hand-over is in flight for this wait. Stop waiting ends the
      // attempt that owns it, so the hand-over's own completion is no longer
      // the service's: it may not clear a wait, refresh the list it was
      // started for, or start the step the service owes. Removing the token
      // check in that completion makes this release refetch the combined list
      // and clear the row again, which is what the counts below catch.
      expect(connectorHandOver).toHaveBeenCalledTimes(1);
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
      });
      expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
      const readsBeforeRelease = harness.cloudRequests.length;
      const opensBeforeRelease = openConnectorAuthorization.mock.calls.length;
      releaseHandOver?.();
      await act(async () => {
        await handOverHeld;
      });
      expect(harness.cloudRequests).toHaveLength(readsBeforeRelease);
      expect(openConnectorAuthorization.mock.calls).toHaveLength(
        opensBeforeRelease,
      );
      expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
      expect(connectorHandOver).toHaveBeenCalledTimes(1);
      expect(
        within(serverRow(entry.name)).getByRole("button", {
          name: "Disconnect",
        }),
      ).toHaveProperty("disabled", false);
    },
  );

  it("ignores a stale browser-open rejection after Stop waiting", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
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
      serverId: "srv-unfinished-github",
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
            authorizationUrl: "https://github.example.test/oauth/authorize",
          }),
        };
      },
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove GitHub" });
    const row = serverRow("GitHub");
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
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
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
            catalogueId: "github",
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
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({ servers: [authnMcpServer(custom)] }),
      }),
    );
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
          authorizationUrl: "https://github.example.test/oauth/authorize",
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const catalogueRow = (await screen.findAllByRole("listitem")).find(
      (row) =>
        row.textContent.includes(entry.name) &&
        within(row).queryByRole("button", { name: "Connect" }) !== null,
    );
    if (catalogueRow === undefined) {
      throw new Error("GitHub catalogue row was hidden by the custom URL.");
    }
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
      "https://github.example.test/oauth/authorize",
      "auth",
      null,
    );
  });

  it("matches an existing connector by URL host case and trailing slash", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const parsedUrl = new URL(entry.url);
    const existingUrl = entry.url
      .replace(parsedUrl.hostname, parsedUrl.hostname.toUpperCase())
      .replace(/\/+$/u, "");
    const declaration = declaredServer({
      serverId: "srv-existing-github",
      name: "Work GitHub gateway",
      url: existingUrl,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const suffixedDeclaration = declaredServer({
      serverId: "srv-existing-github-2",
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
      "POST /api/v3/environments/env-a/mcp-servers/srv-existing-github/disconnect",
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
      row.textContent.includes("Work GitHub gateway"),
    );
    if (customRow === undefined)
      throw new Error("Custom GitHub connector was not rendered.");
    const suffixedRow = rows.find((row) =>
      row.textContent.includes("GitHub 2"),
    );
    if (suffixedRow === undefined)
      throw new Error("Suffixed GitHub connector was not labeled.");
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
              "/api/v3/environments/env-a/mcp-servers/srv-existing-github/disconnect",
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
      name: "Legacy GitHub",
      url: "https://api.githubcopilot.com/mcp",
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

    await screen.findByRole("button", { name: "Remove Legacy GitHub" });
    const row = serverRow("Legacy GitHub");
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

  it("opens the existing row's token editor when Connect reports an unconfigured client", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "existing-github",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    const wire = oauthAuthnServer(declaration, "DISCONNECTED", false);
    const base = "/api/v3/environments/env-a";
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [wire] }),
    }));
    harness.cloudResponses.set(
      `POST ${base}/mcp-servers/${declaration.serverId}/connect`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove GitHub" });
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(
      within(serverRow("GitHub")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "POST",
        path: `${base}/mcp-servers/${declaration.serverId}/connect`,
        body: {},
      },
    ]);
  });

  it("adds a token to the row created before a fixed-client Connect refusal", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    let declaration = declaredServer({
      serverId: "770e8400-e29b-41d4-a716-446655440002",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let created = false;
    let saved = false;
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
            catalogueId: "github",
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
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: created ? [wire()] : [] }),
    }));
    harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => {
      created = true;
      return { status: 201, text: JSON.stringify({ server: wire() }) };
    });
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
      throw new Error("GitHub catalogue row was not rendered.");
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));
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

  it("opens the credential editor on a header conflict without changing credentials", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "srv-github-with-headers",
      name: "Work GitHub gateway",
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
      name: "MCP_SRVGITHUBWITHHEADERS_Headers",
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
        Object.assign(declaration, { name: "My GitHub gateway" });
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
    await screen.findByRole("button", { name: "Remove Work GitHub gateway" });
    const row = serverRow("Work GitHub gateway");
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));

    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText<HTMLInputElement>("Name");
    expect(nameInput.value).toBe("Work GitHub gateway");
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
    await userEvent.type(nameInput, "My GitHub gateway");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(patchBody).toMatchObject({ name: "My GitHub gateway" }),
    );
    expect(patchBody).not.toHaveProperty("pat");
    expect(patchBody).not.toHaveProperty("patSecretId");
    expect(patchBody).not.toHaveProperty("customHeaders");
    expect(response().credentials.customHeaders).toEqual({
      present: true,
      secretId: "custom-header-secret",
    });
    expect(
      await screen.findByRole("button", { name: "Remove My GitHub gateway" }),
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

  it("opens the custom server form when a fixed OAuth client is unconfigured", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined)
      throw new Error("GitHub is missing from the catalogue.");
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    exposeDisconnectedGithubService(harness);
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [] }) }),
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const githubRow = (await screen.findAllByRole("listitem")).find((row) =>
      row.textContent.includes(entry.name),
    );
    if (githubRow === undefined)
      throw new Error("GitHub catalogue row was not rendered.");
    fireEvent.click(within(githubRow).getByRole("button", { name: "Connect" }));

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
    expect(toast.error).not.toHaveBeenCalled();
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

  function githubEntry() {
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "github",
    );
    if (entry === undefined) {
      throw new Error("GitHub is missing from the catalogue.");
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

  async function pressGithubConnect(input: {
    readonly createStatus: 201 | 409;
    readonly services: "match" | "other" | "absent";
    readonly connectStatus?: 200 | 409;
    readonly switchSignIn?: boolean;
  }): Promise<TeamPageHarness> {
    negotiateMethods(ALL_METHODS);
    const entry = githubEntry();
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
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const serverId = servicesServerId(input.services);
      const show = created && serverId !== null;
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "github",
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
        status: input.connectStatus ?? 200,
        text:
          input.connectStatus === 409
            ? JSON.stringify({ code: "revision_conflict" })
            : JSON.stringify({
                server: oauthAuthnServer(declaration, "CONNECTING", false),
                authorizationUrl: "https://github.example.test/oauth/authorize",
              }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined) {
      throw new Error("GitHub catalogue row was not rendered.");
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
    const harness = await pressGithubConnect({
      createStatus: 409,
      services: "absent",
    });
    expect(
      await screen.findByText("Couldn't connect. Try again."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${base}/mcp-servers`]);
  });

  it("stops when the fresh row is a different server", async () => {
    const harness = await pressGithubConnect({
      createStatus: 201,
      services: "other",
    });
    expect(
      await screen.findByText("Couldn't connect. Try again."),
    ).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${base}/mcp-servers`]);
  });

  it("stops when the sign-in changes before connect", async () => {
    const mounted = await pressGithubConnect({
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
    const harness = await pressGithubConnect({
      createStatus: 201,
      services: "match",
      connectStatus: 409,
    });
    expect(
      await screen.findByText("Couldn't connect. Try again."),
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
      catalogueId: "github",
      actionSnapshot: freshSnapshot(SELECTED_TOOLS_SERVER_ID),
    });
  });
});

interface ToolsSnapshot {
  readonly tools: { readonly serverId: string; readonly updatedAt: string };
  readonly install: null;
}

/** A row's snapshot names the tools server that row selects, as the reader requires. */
function toolsSnapshotFor(serverId: string, updatedAt: string): ToolsSnapshot {
  return { tools: { serverId, updatedAt }, install: null };
}

function toolsSnapshotAt(updatedAt: string): ToolsSnapshot {
  return toolsSnapshotFor(SELECTED_TOOLS_SERVER_ID, updatedAt);
}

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

describe("Guarded catalogue writes from the combined list", () => {
  const base = "/api/v3/environments/env-a";
  const FIRST = toolsSnapshotAt("2026-12-12T09:00:00.000Z");
  const FRESH = toolsSnapshotAt("2026-12-12T09:05:00.000Z");
  const squareSnapshot = (serverId: string): ToolsSnapshot =>
    toolsSnapshotFor(serverId, "2026-12-12T09:00:00.000Z");
  const connectPath = `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/connect`;
  const SLACK_INSTALL_KEY = "99999999-9999-4999-8999-999999999999";
  const SLACK_START_PATH = `${base}/connector-installs/slack/start`;

  function catalogueEntry(id: "linear" | "slack" | "square") {
    const entry = CONNECTOR_CATALOGUE.find((candidate) => candidate.id === id);
    if (entry === undefined) {
      throw new Error(`${id} is missing from the catalogue.`);
    }
    return entry;
  }

  function oauthDeclaration(serverId: string, name: string, url: string) {
    return declaredServer({
      serverId,
      name,
      url,
      item: null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
  }

  function linearDeclaration() {
    return oauthDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "linear",
      catalogueEntry("linear").url,
    );
  }

  /** The page over a Linear tools server the combined row selects. */
  function mountLinear(input: {
    readonly status: "connected" | "disconnected";
    readonly snapshot: () => ToolsSnapshot;
    readonly custom: readonly EnvironmentMcpServerDeclaration[];
  }): TeamPageHarness {
    negotiateMethods(ALL_METHODS);
    const selected = linearDeclaration();
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [selected, ...input.custom],
        hostServers: [],
      }),
      "environment.configuration.items": () => ({ items: [] }),
    });
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [
          oauthAuthnServer(
            selected,
            input.status === "connected" ? "CONNECTED" : "DISCONNECTED",
            input.status === "connected",
          ),
          ...input.custom.map((server) =>
            oauthAuthnServer(server, "CONNECTED", true),
          ),
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "linear",
            tools: {
              status: input.status,
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: input.snapshot(),
          },
        ],
      }),
    }));
    return harness;
  }

  function postsTo(harness: TeamPageHarness, path: string) {
    return harness.cloudRequests.filter(
      (request) =>
        request.method === "POST" && new URL(request.url).pathname === path,
    );
  }

  function combinedReadFollows(
    harness: TeamPageHarness,
    method: string,
    path: string,
  ): boolean {
    const written = harness.cloudRequests.findIndex(
      (request) =>
        request.method === method && new URL(request.url).pathname === path,
    );
    return (
      written >= 0 &&
      harness.cloudRequests
        .slice(written + 1)
        .some(
          (request) =>
            request.method === "GET" &&
            new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
        )
    );
  }

  function combinedReads(harness: TeamPageHarness): number {
    return harness.cloudRequests.filter(
      (request) =>
        request.method === "GET" &&
        new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
    ).length;
  }

  async function renderedConnectorsCache(
    harness: TeamPageHarness,
    updatedAt: string,
  ): Promise<void> {
    await waitFor(() => {
      expect(
        JSON.stringify(
          harness.queryClient.getQueriesData({
            queryKey: ["environment", "connector-services"],
          }),
        ),
      ).toContain(updatedAt);
    });
  }

  it("disconnects a connected non-owned catalogue row with its rendered snapshot, then reads the combined list again", async () => {
    const harness = mountLinear({
      status: "connected",
      snapshot: () => FIRST,
      custom: [],
    });
    const disconnectPath = `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/disconnect`;
    harness.cloudResponses.set(`POST ${disconnectPath}`, () => ({
      status: 200,
      text: JSON.stringify({
        server: oauthAuthnServer(linearDeclaration(), "DISCONNECTED", false),
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findByText("Linear", { exact: true })).closest(
      "li",
    );
    if (row === null) throw new Error("The Linear row was not rendered.");
    fireEvent.click(within(row).getByRole("button", { name: "Disconnect" }));

    await waitFor(() =>
      expect(postsTo(harness, disconnectPath)).toHaveLength(1),
    );
    expect(postsTo(harness, disconnectPath)[0]?.body).toEqual({
      catalogueId: "linear",
      actionSnapshot: FIRST,
    });
    await waitFor(() =>
      expect(combinedReadFollows(harness, "POST", disconnectPath)).toBe(true),
    );
    expect(postsTo(harness, disconnectPath)).toHaveLength(1);
    expect(
      harness.cloudRequests.some((request) =>
        new URL(request.url).pathname.startsWith(
          `${CONNECTOR_SERVICES_PATH}/linear`,
        ),
      ),
    ).toBe(false);
  });

  it("disconnects a same-address custom row with an empty body", async () => {
    const custom = oauthDeclaration(
      "srv-custom-linear-copy",
      "Work Linear custom",
      catalogueEntry("linear").url,
    );
    const harness = mountLinear({
      status: "connected",
      snapshot: () => FIRST,
      custom: [custom],
    });
    const customPath = `${base}/mcp-servers/${custom.serverId}/disconnect`;
    harness.cloudResponses.set(`POST ${customPath}`, () => ({
      status: 200,
      text: JSON.stringify({
        server: oauthAuthnServer(custom, "DISCONNECTED", false),
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Linear", { exact: true });
    fireEvent.click(
      within(serverRow("Work Linear custom")).getByRole("button", {
        name: "Disconnect",
      }),
    );

    await waitFor(() => expect(postsTo(harness, customPath)).toHaveLength(1));
    expect(postsTo(harness, customPath)[0]?.body).toEqual({});
    expect(
      postsTo(
        harness,
        `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/disconnect`,
      ),
    ).toHaveLength(0);
  });

  it("reads the combined list after a guarded Connect conflict, does not resend, and a second press sends the fresh snapshot", async () => {
    let fresh = false;
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => (fresh ? FRESH : FIRST),
      custom: [],
    });
    harness.cloudResponses.set(`POST ${connectPath}`, () => {
      if (postsTo(harness, connectPath).length === 1) {
        fresh = true;
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict" }),
        };
      }
      return {
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(linearDeclaration(), "CONNECTING", false),
          authorizationUrl: null,
        }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );

    expect(
      await screen.findByText("Couldn't connect. Try again."),
    ).toBeTruthy();
    expect(combinedReadFollows(harness, "POST", connectPath)).toBe(true);
    expect(postsTo(harness, connectPath)).toHaveLength(1);
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);

    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(postsTo(harness, connectPath)).toHaveLength(2));
    expect(
      postsTo(harness, connectPath).map((request) => request.body),
    ).toEqual([
      { catalogueId: "linear", actionSnapshot: FIRST },
      { catalogueId: "linear", actionSnapshot: FRESH },
    ]);
  });

  it("retires the rendered read when a guarded Connect conflicts and its reload fails, and arms no retry on that snapshot", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    let readable = true;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      readable
        ? {
            status: 200,
            text: JSON.stringify({
              connectors: [
                {
                  catalogueId: "linear",
                  tools: {
                    status: "disconnected",
                    serverId: SELECTED_TOOLS_SERVER_ID,
                  },
                  events: null,
                  actionSnapshot: FIRST,
                },
              ],
            }),
          }
        : { status: 500, text: JSON.stringify({}) },
    );
    harness.cloudResponses.set(`POST ${connectPath}`, () => {
      // The conflict spends this snapshot, and the reload that follows it
      // cannot replace the answer it was read from.
      readable = false;
      return {
        status: 409,
        text: JSON.stringify({ code: "revision_conflict" }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() => expect(postsTo(harness, connectPath)).toHaveLength(1));

    // The spent read is retired rather than left readable with its refused
    // snapshot: the page asks for the list again instead of offering a retry
    // that would send that snapshot a second time. The combined read retries
    // once on its own before the reload settles, so this waits for both.
    expect(
      await screen.findByText(/Couldn't read .*MCP servers\./u, undefined, {
        timeout: 5000,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Linear" })).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(postsTo(harness, connectPath)).toHaveLength(1);
  });

  /** The services cache row, as the hook stores it: the answer and its sequence. */
  function heldConnectorsAnswer(harness: TeamPageHarness): {
    readonly key: readonly unknown[];
    readonly sequence: number;
  } {
    const entries = harness.queryClient.getQueriesData({
      queryKey: ["environment", "connector-services"],
    });
    const entry = entries.at(0);
    if (entry === undefined) throw new Error("no connector services read");
    const held = entry[1];
    if (
      typeof held !== "object" ||
      held === null ||
      !("sequence" in held) ||
      typeof held.sequence !== "number"
    ) {
      throw new Error("the connector services read holds no sequence");
    }
    return { key: entry[0], sequence: held.sequence };
  }

  it("spends a newer retained answer after its failed reload, so a second refusal cannot leave it pressable", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    const defaults = harness.queryClient.getDefaultOptions();
    harness.queryClient.setDefaultOptions({
      ...defaults,
      queries: {
        ...defaults.queries,
        gcTime: Number.POSITIVE_INFINITY,
      },
    });
    harness.cloudResponses.set(`POST ${connectPath}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict" }),
    }));
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [oauthAuthnServer(linearDeclaration(), "DISCONNECTED", false)],
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });

    // Only the combined services GET fails. MCP server and directory handlers
    // remain healthy so their rows do not disappear during the reload.
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 500,
      text: JSON.stringify({}),
    }));
    const held = heldConnectorsAnswer(harness);
    const connect = within(serverRow("Linear")).getByRole("button", {
      name: "Connect",
    });
    const readsBeforeA = combinedReads(harness);

    // B reaches the cache after A rendered but before A's event is handled.
    await act(async () => {
      harness.queryClient.setQueryData(held.key, {
        sequence: held.sequence + 1,
        value: {
          connectors: [
            {
              catalogueId: "linear",
              tools: {
                status: "disconnected",
                serverId: SELECTED_TOOLS_SERVER_ID,
              },
              events: null,
              actionSnapshot: FRESH,
            },
          ],
        },
      });
      connect.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    await waitFor(() => expect(postsTo(harness, connectPath)).toHaveLength(1));
    expect(postsTo(harness, connectPath)[0]?.body).toEqual({
      catalogueId: "linear",
      actionSnapshot: FIRST,
    });

    // A's failed reload keeps B's data in the same cache entry but marks the
    // Query errored. Wait for both automatic GET attempts to settle.
    await waitFor(
      () => {
        const current = harness.queryClient.getQueryCache().find({
          queryKey: held.key,
        });
        expect(current?.state.status).toBe("error");
        expect(combinedReads(harness)).toBeGreaterThanOrEqual(readsBeforeA + 2);
      },
      { timeout: 7000 },
    );
    const heldQuery = harness.queryClient.getQueryCache().find({
      queryKey: held.key,
    });
    if (heldQuery === undefined) throw new Error("connector query disappeared");
    expect(harness.queryClient.getQueryData(held.key)).toMatchObject({
      sequence: held.sequence + 1,
      value: {
        connectors: [
          {
            catalogueId: "linear",
            actionSnapshot: FRESH,
          },
        ],
      },
    });

    // B is the rendered answer now. Its own refused write and failed reload
    // must consume B too; the same spent stamp cannot make a third POST.
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(postsTo(harness, connectPath)).toHaveLength(2));
    expect(postsTo(harness, connectPath)[1]?.body).toEqual({
      catalogueId: "linear",
      actionSnapshot: FRESH,
    });
    await waitFor(
      () => {
        expect(harness.queryClient.getQueryData(held.key)).toMatchObject({
          sequence: held.sequence + 1,
          value: {
            connectors: [{ catalogueId: "linear", actionSnapshot: FRESH }],
          },
        });
      },
      { timeout: 7000 },
    );
    await waitFor(
      () => {
        expect(combinedReads(harness)).toBeGreaterThanOrEqual(readsBeforeA + 4);
        const rowButton = within(serverRow("Linear")).getByRole("button", {
          name: "Connect",
        });
        expect(rowButton).toHaveProperty("disabled", false);
      },
      { timeout: 7000 },
    );
    const retry = within(serverRow("Linear")).getByRole("button", {
      name: "Connect",
    });
    fireEvent.click(retry);
    await act(async () => {
      await Promise.resolve();
    });
    expect(postsTo(harness, connectPath)).toHaveLength(2);
    expect(harness.queryClient.getQueryData(held.key)).toMatchObject({
      sequence: held.sequence + 1,
      value: {
        connectors: [{ catalogueId: "linear", actionSnapshot: FRESH }],
      },
    });
  });

  it("keeps the typed token when Save conflicts, and the second Save sends the fresh snapshot", async () => {
    let fresh = false;
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => (fresh ? FRESH : FIRST),
      custom: [],
    });
    const patchPath = `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}`;
    harness.cloudResponses.set(`POST ${connectPath}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "oauth_client_unconfigured" }),
    }));
    harness.cloudResponses.set(`PATCH ${patchPath}`, (request) => {
      const patches = harness.cloudRequests.filter(
        (sent) => sent.method === "PATCH" && sent.url === request.url,
      );
      if (patches.length === 1) {
        fresh = true;
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict" }),
        };
      }
      return {
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(linearDeclaration(), "DISCONNECTED", false),
        }),
      };
    });
    harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "test-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await within(dialog).findByRole("status");
    expect(within(dialog).getByLabelText("Secret value")).toHaveProperty(
      "value",
      "test-token",
    );
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toHaveProperty("disabled", false),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        harness.cloudRequests.filter((request) => request.method === "PATCH"),
      ).toHaveLength(2),
    );
    const patches = harness.cloudRequests.filter(
      (request) => request.method === "PATCH",
    );
    expect(patches[0]?.body).toMatchObject({
      catalogueId: "linear",
      actionSnapshot: FIRST,
    });
    expect(patches[1]?.body).toMatchObject({
      catalogueId: "linear",
      actionSnapshot: FRESH,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  /** An empty team with Slack's own events disconnected; `connect` flips the combined read. */
  function mountSlack(): {
    readonly harness: TeamPageHarness;
    readonly bot: BotConnectorReads;
    readonly connect: () => void;
  } {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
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
                actionSnapshot: {
                  tools: null,
                  install: {
                    installKey: SLACK_INSTALL_KEY,
                    ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                    credentialRevision: 1,
                  },
                },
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
    harness.cloudResponses.set(`POST ${SLACK_START_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        url: "https://slack.com/oauth/v2/authorize?client_id=1",
      }),
    }));
    return {
      harness,
      bot: mountBotConnectorReads(),
      connect: () => {
        connected = true;
      },
    };
  }

  async function pressSlackConnect(harness: TeamPageHarness): Promise<void> {
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(catalogueEntry("slack").name),
    );
    if (row === undefined) throw new Error("Slack row was not rendered.");
    const startsBefore = postsTo(harness, SLACK_START_PATH).length;
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(postsTo(harness, SLACK_START_PATH)).toHaveLength(startsBefore + 1),
    );
  }

  function focusWindow(): void {
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
  }

  it("does not refresh bot reads when Slack's start URL opens or when a focus still reads it disconnected", async () => {
    const { harness, bot, connect } = mountSlack();
    const addListener = vi.spyOn(window, "addEventListener");
    render(
      <>
        <EnvironmentMcpServersPage />
        <bot.Probe />
      </>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(bot.reads()).toBe(1));

    addListener.mockClear();
    await pressSlackConnect(harness);
    await waitFor(() =>
      expect(addListener).toHaveBeenCalledWith("focus", expect.any(Function)),
    );
    expect(
      addListener.mock.calls.filter(([type]) => type === "focus"),
    ).toHaveLength(1);
    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      "https://slack.com/oauth/v2/authorize?client_id=1",
      "auth",
      null,
    );
    expect(bot.reads()).toBe(1);

    const readsBeforeFocus = combinedReads(harness);
    focusWindow();
    await waitFor(() =>
      expect(combinedReads(harness)).toBeGreaterThanOrEqual(
        readsBeforeFocus + 2,
      ),
    );
    expect(bot.reads()).toBe(1);

    // The early focus read it disconnected, so the wait never dropped. A
    // second press is a second attempt on the same service: it replaces the
    // first one's watch in the same step - one listener removed, one added -
    // rather than waiting beside it, and nothing is refreshed by either.
    const removeListener = vi.spyOn(window, "removeEventListener");
    addListener.mockClear();
    await pressSlackConnect(harness);
    expect(
      addListener.mock.calls.filter(([type]) => type === "focus"),
    ).toHaveLength(1);
    expect(
      removeListener.mock.calls.filter(([type]) => type === "focus"),
    ).toHaveLength(1);
    expect(bot.reads()).toBe(1);

    connect();
    focusWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));
  });

  it("ignores a held Slack focus return after a newer same-key start owns the wait", async () => {
    const { harness, bot, connect } = mountSlack();
    const connected = { value: false };
    render(
      <>
        <EnvironmentMcpServersPage />
        <bot.Probe />
      </>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(bot.reads()).toBe(1));
    const readsBeforeStart = combinedReads(harness);
    await pressSlackConnect(harness);
    await waitFor(() =>
      expect(combinedReads(harness)).toBeGreaterThan(readsBeforeStart),
    );

    const heldControl: {
      resolve: ((answer: { status: number; text: string }) => void) | null;
    } = { resolve: null };
    const heldRead = new Promise<{ status: number; text: string }>(
      (resolve) => {
        heldControl.resolve = resolve;
      },
    );
    let responseCount = 0;
    harness.cloudResponses.set("GET " + CONNECTOR_SERVICES_PATH, () => {
      responseCount += 1;
      if (responseCount === 2) {
        return heldRead;
      }
      return {
        status: 200,
        text: JSON.stringify(
          connected.value
            ? {
                connectors: [
                  {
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
                    actionSnapshot: {
                      tools: null,
                      install: {
                        installKey: SLACK_INSTALL_KEY,
                        ownershipGeneration:
                          "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                        credentialRevision: 1,
                      },
                    },
                  },
                ],
              }
            : {
                connectors: [
                  {
                    catalogueId: "slack",
                    tools: null,
                    events: { status: "disconnected", installs: [] },
                    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
                  },
                ],
              },
        ),
      };
    });

    const readsBeforeHeldFocus = combinedReads(harness);
    focusWindow();
    await waitFor(() =>
      expect(combinedReads(harness)).toBeGreaterThanOrEqual(
        readsBeforeHeldFocus + 2,
      ),
    );

    // This press replaces the return owner while the first focus GET is in
    // flight. Its late connected answer must not refresh or retire the new wait.
    await pressSlackConnect(harness);
    const release = heldControl.resolve;
    if (release === null) throw new Error("focus read was not held");
    await act(async () => {
      release({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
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
              actionSnapshot: {
                tools: null,
                install: {
                  installKey: SLACK_INSTALL_KEY,
                  ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                  credentialRevision: 1,
                },
              },
            },
          ],
        }),
      });
      await heldRead;
    });
    expect(bot.reads()).toBe(1);

    connect();
    connected.value = true;
    focusWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));
    expect(bot.reads()).toBe(2);
  });

  it("ignores a held Slack focus return after a newer same-key start owns the wait", async () => {
    const { harness, bot, connect } = mountSlack();
    const connected = { value: false };
    render(
      <>
        <EnvironmentMcpServersPage />
        <bot.Probe />
      </>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(bot.reads()).toBe(1));
    const readsBeforeStart = combinedReads(harness);
    await pressSlackConnect(harness);
    await waitFor(() =>
      expect(combinedReads(harness)).toBeGreaterThan(readsBeforeStart),
    );

    const heldControl: {
      resolve: ((answer: { status: number; text: string }) => void) | null;
    } = { resolve: null };
    const heldRead = new Promise<{ status: number; text: string }>(
      (resolve) => {
        heldControl.resolve = resolve;
      },
    );
    let responseCount = 0;
    harness.cloudResponses.set("GET " + CONNECTOR_SERVICES_PATH, () => {
      responseCount += 1;
      if (responseCount === 2) {
        return heldRead;
      }
      return {
        status: 200,
        text: JSON.stringify(
          connected.value
            ? {
                connectors: [
                  {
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
                    actionSnapshot: {
                      tools: null,
                      install: {
                        installKey: SLACK_INSTALL_KEY,
                        ownershipGeneration:
                          "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                        credentialRevision: 1,
                      },
                    },
                  },
                ],
              }
            : {
                connectors: [
                  {
                    catalogueId: "slack",
                    tools: null,
                    events: { status: "disconnected", installs: [] },
                    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
                  },
                ],
              },
        ),
      };
    });

    const readsBeforeHeldFocus = combinedReads(harness);
    focusWindow();
    await waitFor(() =>
      expect(combinedReads(harness)).toBeGreaterThanOrEqual(
        readsBeforeHeldFocus + 2,
      ),
    );
    const readsWithFocusHeld = combinedReads(harness);
    await act(async () => {
      focusWindow();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(combinedReads(harness)).toBe(readsWithFocusHeld);

    // This press replaces the return owner while the first focus GET is in
    // flight. Its late connected answer must not refresh or retire the new wait.
    await pressSlackConnect(harness);
    const release = heldControl.resolve;
    if (release === null) throw new Error("focus read was not held");
    await act(async () => {
      release({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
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
              actionSnapshot: {
                tools: null,
                install: {
                  installKey: SLACK_INSTALL_KEY,
                  ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                  credentialRevision: 1,
                },
              },
            },
          ],
        }),
      });
      await heldRead;
    });
    expect(bot.reads()).toBe(1);

    connect();
    connected.value = true;
    focusWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));
    expect(bot.reads()).toBe(2);
  });

  it("refreshes bot reads once after a focus whose combined read shows Slack connected", async () => {
    const { harness, bot, connect } = mountSlack();
    const addListener = vi.spyOn(window, "addEventListener");
    render(
      <>
        <EnvironmentMcpServersPage />
        <bot.Probe />
      </>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(bot.reads()).toBe(1));
    addListener.mockClear();
    await pressSlackConnect(harness);
    await waitFor(() =>
      expect(addListener).toHaveBeenCalledWith("focus", expect.any(Function)),
    );
    expect(bot.reads()).toBe(1);

    connect();
    focusWindow();

    await waitFor(() => expect(bot.reads()).toBe(2));
  });

  it("refreshes bot connector settings exactly once, on the focus that reads Slack connected", async () => {
    const { harness, bot, connect } = mountSlack();
    render(
      <>
        <EnvironmentMcpServersPage />
        <bot.Probe />
      </>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(bot.reads()).toBe(1));
    await pressSlackConnect(harness);

    // An early focus, still disconnected, refreshes the combined read and
    // leaves the wait in place without touching the bot refresh.
    const readsBeforeFocus = combinedReads(harness);
    focusWindow();
    await waitFor(() =>
      expect(combinedReads(harness)).toBeGreaterThanOrEqual(
        readsBeforeFocus + 1,
      ),
    );
    expect(bot.reads()).toBe(1);

    // The completing focus, once the combined read says connected, is the
    // one that refreshes the bot's connector settings -- exactly once.
    connect();
    focusWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));

    // The watch retired on the connected read: a further focus refreshes
    // nothing more.
    const readsAfterConnect = combinedReads(harness);
    focusWindow();
    expect(combinedReads(harness)).toBe(readsAfterConnect);
    expect(bot.reads()).toBe(2);
  });

  it("holds Connect while the combined row still renders no tools server for a listed catalogue address", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("linear");
    const listed = linearDeclaration();
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [listed], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [oauthAuthnServer(listed, "DISCONNECTED", false)],
      }),
    }));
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    // The listed row and the catalogue row beneath it each offer Connect.
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(
        2,
      ),
    );

    const listedRow = serverRow("Linear");
    expect(
      within(listedRow).getByRole("button", { name: "Connect" }),
    ).toHaveProperty("disabled", true);
    expect(
      within(listedRow).queryByRole("button", { name: "Remove Linear" }),
    ).toBeNull();
    expect(
      harness.cloudRequests.filter((request) => request.method === "POST"),
    ).toEqual([]);
  });

  it("holds Connect, Enabled and Remove on a server at an address the combined row names a different server for", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("linear");
    const other = oauthDeclaration(
      "22222222-2222-4222-8222-222222222222",
      "linear-dup",
      entry.url,
    );
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [other], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [oauthAuthnServer(other, "DISCONNECTED", false)],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: entry.id,
            tools: {
              status: "disconnected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: FIRST,
          },
        ],
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => serverRow("linear-dup"));

    expect(within(row).getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(
      within(row).queryByRole("button", { name: "Remove linear-dup" }),
    ).toBeNull();
    expect(
      harness.cloudRequests.filter((request) => request.method === "POST"),
    ).toEqual([]);
  });

  it("holds a server at the catalogue address while the server the combined row names sits at another address", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("linear");
    // The selected server is still listed, under its own id, but its URL was
    // retargeted away from the catalogue address.
    const retargeted = oauthDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "linear",
      "https://mcp.example.test/elsewhere",
    );
    const atAddress = oauthDeclaration(
      "22222222-2222-4222-8222-222222222222",
      "linear-dup",
      entry.url,
    );
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [retargeted, atAddress], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [
          oauthAuthnServer(retargeted, "DISCONNECTED", false),
          oauthAuthnServer(atAddress, "DISCONNECTED", false),
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: entry.id,
            tools: {
              status: "disconnected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: FIRST,
          },
        ],
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => serverRow("linear-dup"));

    // An unfenced write sent here is resolved by address, so it would reach
    // the row the combined read still calls canonical.
    expect(within(row).getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(
      within(row).queryByRole("button", { name: "Remove linear-dup" }),
    ).toBeNull();
    expect(
      harness.cloudRequests.filter((request) => request.method === "POST"),
    ).toEqual([]);
  });

  it("keeps a real duplicate at the combined row's address actionable", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("linear");
    const selected = linearDeclaration();
    const other = oauthDeclaration(
      "22222222-2222-4222-8222-222222222222",
      "linear-dup",
      entry.url,
    );
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [selected, other], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [
          oauthAuthnServer(selected, "DISCONNECTED", false),
          oauthAuthnServer(other, "DISCONNECTED", false),
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: entry.id,
            tools: {
              status: "disconnected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: FIRST,
          },
        ],
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => serverRow("linear-dup"));

    expect(within(row).getByRole("switch")).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: "Remove linear-dup" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Connect" }),
      ).toHaveProperty("disabled", false),
    );
  });

  it("creates the Square fallback server with the combined row's absence snapshot", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("square");
    const created = oauthDeclaration("srv-square-new", entry.id, entry.url);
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
    harness.cloudResponses.set(`POST ${base}/mcp-servers`, () => ({
      status: 201,
      text: JSON.stringify({
        server: oauthAuthnServer(created, "DISCONNECTED", false),
      }),
    }));
    harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((item) =>
      item.textContent.includes(entry.name),
    );
    if (row === undefined) throw new Error("Square row was not rendered.");
    fireEvent.click(within(row).getByRole("button", { name: "Add" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "square-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() =>
      expect(postsTo(harness, `${base}/mcp-servers`)).toHaveLength(1),
    );
    expect(postsTo(harness, `${base}/mcp-servers`)[0]?.body).toMatchObject({
      catalogueId: "square",
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
  });

  it("opens the token editor, carrying the combined row's fence, for a listed Square server", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("square");
    const squareId = "33333333-3333-4333-8333-333333333333";
    const square = oauthDeclaration(squareId, entry.id, entry.url);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [square], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [oauthAuthnServer(square, "DISCONNECTED", false)],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: entry.id,
            tools: { status: "disconnected", serverId: squareId },
            events: null,
            actionSnapshot: squareSnapshot(squareId),
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`PATCH ${base}/mcp-servers/${squareId}`, () => ({
      status: 200,
      text: JSON.stringify({
        server: oauthAuthnServer(square, "DISCONNECTED", false),
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => serverRow(entry.name));
    fireEvent.click(within(row).getByRole("button", { name: "Add token" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeTruthy();
    expect(
      harness.cloudRequests.filter((request) => request.method === "POST"),
    ).toEqual([]);

    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "square-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        harness.cloudRequests.some(
          (request) =>
            request.method === "PATCH" &&
            new URL(request.url).pathname === `${base}/mcp-servers/${squareId}`,
        ),
      ).toBe(true),
    );
    const patch = harness.cloudRequests.find(
      (request) =>
        request.method === "PATCH" &&
        new URL(request.url).pathname === `${base}/mcp-servers/${squareId}`,
    );
    expect(patch?.body).toMatchObject({
      catalogueId: entry.id,
      actionSnapshot: squareSnapshot(squareId),
    });
  });

  it("holds Save on a listed Square server while the combined read disagrees with the server list", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = catalogueEntry("square");
    const squareId = "33333333-3333-4333-8333-333333333333";
    const square = oauthDeclaration(squareId, entry.id, entry.url);
    let agree = true;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [square], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: [oauthAuthnServer(square, "DISCONNECTED", false)],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const named = agree ? squareId : "44444444-4444-4444-8444-444444444444";
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: entry.id,
              tools: { status: "disconnected", serverId: named },
              events: null,
              actionSnapshot: squareSnapshot(named),
            },
          ],
        }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await waitFor(() => serverRow(entry.name));
    fireEvent.click(within(row).getByRole("button", { name: "Add token" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "square-token",
    );
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      false,
    );

    agree = false;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Save",
        }),
      ).toHaveProperty("disabled", true),
    );
  });
});
