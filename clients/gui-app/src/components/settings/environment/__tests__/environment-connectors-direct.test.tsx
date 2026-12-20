import {
  openConnectorAuthorization,
  connectorHandOver,
  connectorViewer,
  ALL_METHODS,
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
import {
  queryOptions,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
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
} from "./environment-connectors-support";

/** Resolves once the next mutation the page starts has settled, whatever it answered. */
function nextMutationSettled(queryClient: QueryClient): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        (event.mutation.state.status === "success" ||
          event.mutation.state.status === "error")
      ) {
        unsubscribe();
        resolve();
      }
    });
  });
}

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
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [selected, ...input.custom],
        hostServers: [],
      }),
    );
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
      await screen.findByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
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

  it.each([
    [
      403,
      "environment_action_forbidden",
      "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.",
    ],
    [
      404,
      "environment_not_found",
      "This environment is unavailable to you. Open an environment you can access and try again.",
    ],
  ] as const)(
    "shows Settings guidance for an existing tools Connect refusal (%s %s) while connector reads succeed",
    async (status, code, message) => {
      const harness = mountLinear({
        status: "disconnected",
        snapshot: () => FIRST,
        custom: [],
      });
      harness.cloudResponses.set(`POST ${connectPath}`, () => ({
        status,
        text: JSON.stringify({ code }),
      }));

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("button", { name: "Remove Linear" });
      await userEvent.click(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      );

      expect(await screen.findByText(message)).toBeTruthy();
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
      expect(postsTo(harness, connectPath)).toHaveLength(1);
    },
  );

  it("keeps the latest same-session refusal when a later Connect reload fails and then succeeds", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    let readable = true;
    let connectAttempts = 0;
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
                  actionSnapshot: connectAttempts === 0 ? FIRST : FRESH,
                },
              ],
            }),
          }
        : { status: 500, text: JSON.stringify({}) },
    );
    harness.cloudResponses.set(`POST ${connectPath}`, () => {
      connectAttempts += 1;
      if (connectAttempts === 1) {
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict" }),
        };
      }
      readable = false;
      return {
        status: 503,
        text: JSON.stringify({ code: "broker_unavailable" }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() => expect(postsTo(harness, connectPath)).toHaveLength(1));

    expect(
      await screen.findByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
    ).toBeTruthy();

    await waitFor(() => {
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(postsTo(harness, connectPath)).toHaveLength(2));
    expect(
      await screen.findByText(/Couldn't read .*MCP servers\./u, undefined, {
        timeout: 5000,
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Connecting is temporarily unavailable. Try again in a few minutes.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Linear" })).toBeNull();
    readable = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    expect(
      screen.getByText(
        "Connecting is temporarily unavailable. Try again in a few minutes.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByText(
          "This connector changed. Refresh Connectors and try again.",
        ),
      ).toBeNull(),
    );
    expect(postsTo(harness, connectPath)).toHaveLength(2);
    expect(
      postsTo(harness, connectPath).map((request) => request.body),
    ).toEqual([
      { catalogueId: "linear", actionSnapshot: FIRST },
      { catalogueId: "linear", actionSnapshot: FRESH },
    ]);
  });

  it("clears an earlier refusal when the current Connect opens the token fallback", async () => {
    let refreshed = false;
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => (refreshed ? FRESH : FIRST),
      custom: [],
    });
    let connectAttempts = 0;
    harness.cloudResponses.set(`POST ${connectPath}`, () => {
      connectAttempts += 1;
      if (connectAttempts === 1) {
        refreshed = true;
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict" }),
        };
      }
      return {
        status: 409,
        text: JSON.stringify({ code: "oauth_client_unconfigured" }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    expect(
      await screen.findByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
    ).toBeTruthy();

    await waitFor(() => {
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
    ).toBeNull();
    expect(
      postsTo(harness, connectPath).map((request) => request.body),
    ).toEqual([
      { catalogueId: "linear", actionSnapshot: FIRST },
      { catalogueId: "linear", actionSnapshot: FRESH },
    ]);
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

  it("keeps a newer answer that reached the cache while a conflicted Connect was in flight", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    harness.cloudResponses.set(`POST ${connectPath}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict" }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Linear" });

    // Every later read fails, so nothing but the answer written below can be
    // what the row renders once this press settles.
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 500,
      text: JSON.stringify({}),
    }));
    const held = heldConnectorsAnswer(harness);
    const connect = within(serverRow("Linear")).getByRole("button", {
      name: "Connect",
    });
    const pressSettled = nextMutationSettled(harness.queryClient);

    // The newer answer lands before the click is handled and after the row it
    // presses was rendered, so the press carries the snapshot on screen while
    // the cache already holds the next one. Dispatching the event inside the
    // same act keeps that order: a flush between the two would re-render the
    // row and the press would carry the newer snapshot instead.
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

    await act(async () => {
      await pressSettled;
    });
    expect(postsTo(harness, connectPath)).toHaveLength(1);
    expect(postsTo(harness, connectPath).at(0)?.body).toEqual({
      catalogueId: "linear",
      actionSnapshot: FIRST,
    });

    // The refused press spent the answer it carried, not the one that replaced
    // it: the newer answer is unspent, so the row stays readable and its next
    // press sends that snapshot.
    expect(
      await screen.findByText(
        "This connector changed. Refresh Connectors and try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Couldn't read .*MCP servers\./u)).toBeNull();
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

    // The early focus read it disconnected: the wait never dropped, so the
    // watch from the first press is still in place and a second press
    // registers no new one.
    addListener.mockClear();
    await pressSlackConnect(harness);
    expect(addListener.mock.calls.some(([type]) => type === "focus")).toBe(
      false,
    );
    expect(bot.reads()).toBe(1);

    connect();
    focusWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));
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

const DIRECT_SERVICE_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T09:10:00.000Z",
  },
  install: null,
} as const;

const directRowCases = [
  {
    catalogueId: "atlassian",
    provider: "jira",
    origin: "https://auth.atlassian.com",
  },
  {
    catalogueId: "linear",
    provider: "linear",
    origin: "https://linear.app",
  },
] as const;

describe("mapped direct connector starts from an environment row", () => {
  it.each(directRowCases)(
    "maps $catalogueId to $provider and sends the rendered action snapshot",
    async ({ catalogueId, provider, origin }) => {
      negotiateMethods(ALL_METHODS);
      openConnectorAuthorization.mockResolvedValue(undefined);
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
        handlers({
          servers: () => [declaration],
          hostServers: [],
        }),
      );
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({
            servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
          }),
        }),
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId,
              tools: {
                status: "connected",
                serverId: SELECTED_TOOLS_SERVER_ID,
              },
              events: { status: "disconnected", installs: [] },
              actionSnapshot: DIRECT_SERVICE_SNAPSHOT,
            },
          ],
        }),
      }));
      const authorizationUrl = `${origin}/oauth/authorize?state=${provider}`;
      harness.cloudResponses.set(
        `POST /api/v3/environments/env-a/connector-installs/${provider}/start`,
        () => ({
          status: 200,
          text: JSON.stringify({ url: authorizationUrl }),
        }),
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = (await screen.findAllByRole("listitem")).find((candidate) =>
        candidate.textContent.includes(entry.name),
      );
      if (row === undefined)
        throw new Error(`${entry.name} catalogue row was not rendered.`);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      await waitFor(() =>
        expect(openConnectorAuthorization).toHaveBeenCalledWith(
          authorizationUrl,
          "auth",
          null,
        ),
      );
      const writes = authnWritesSince(harness, requestStart);
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        {
          method: "POST",
          path: `/api/v3/environments/env-a/connector-installs/${provider}/start`,
        },
      ]);
      expect(writes[0]?.body).toEqual({
        actionSnapshot: DIRECT_SERVICE_SNAPSHOT,
      });
    },
  );

  it.each([
    [
      "linear",
      "revision_conflict",
      409,
      "This connector changed. Refresh Connectors and try again.",
    ],
    [
      "linear",
      "github_connect_required",
      409,
      "The settings request was refused.",
    ],
    [
      "linear",
      "broker_unavailable",
      503,
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    ],
    [
      "linear",
      "connector_account_taken",
      409,
      "This Linear workspace is already connected to another Traycer environment. Use that environment or choose another workspace.",
    ],
    [
      "slack",
      "name_taken",
      409,
      "A connector already uses this name. Refresh Connectors and check the existing connection.",
    ],
    [
      "linear",
      null,
      403,
      "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.",
    ],
  ] as const)(
    "shows safe guidance when %s start is refused with %s",
    async (provider, code, status, message) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === provider,
      );
      if (entry === undefined)
        throw new Error(`${provider} is missing from the catalogue.`);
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
          hostServers: [],
        }),
      );
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({
            servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
          }),
        }),
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: provider,
              tools: {
                status: "connected",
                serverId: SELECTED_TOOLS_SERVER_ID,
              },
              events: { status: "disconnected", installs: [] },
              actionSnapshot: DIRECT_SERVICE_SNAPSHOT,
            },
          ],
        }),
      }));
      harness.cloudResponses.set(
        `POST /api/v3/environments/env-a/connector-installs/${provider}/start`,
        () => ({
          status,
          text:
            code === null
              ? "{}"
              : JSON.stringify({ error: "synthetic refusal detail", code }),
        }),
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = (await screen.findAllByRole("listitem")).find((candidate) =>
        candidate.textContent.includes(entry.name),
      );
      if (row === undefined)
        throw new Error(`${provider} catalogue row was not rendered.`);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText("synthetic refusal detail")).toBeNull();
      expect(
        authnWritesSince(harness, requestStart).map(({ method, path }) => ({
          method,
          path,
        })),
      ).toEqual([
        {
          method: "POST",
          path: `/api/v3/environments/env-a/connector-installs/${provider}/start`,
        },
      ]);
      expect(openConnectorAuthorization).not.toHaveBeenCalled();
    },
  );

  it("does not open a Jira authorization URL returned on GitLab's origin", async () => {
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
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "atlassian",
            tools: {
              status: "connected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: { status: "disconnected", installs: [] },
            actionSnapshot: DIRECT_SERVICE_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/connector-installs/jira/start",
      () => ({
        status: 200,
        text: JSON.stringify({
          url: "https://gitlab.com/oauth/authorize?state=wrong-provider",
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = (await screen.findAllByRole("listitem")).find((candidate) =>
      candidate.textContent.includes(entry.name),
    );
    if (row === undefined)
      throw new Error("Atlassian catalogue row was not rendered.");
    const requestStart = harness.cloudRequests.length;
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));

    await waitFor(() =>
      expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy(),
    );
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
    expect(authnWritesSince(harness, requestStart)).toEqual([
      {
        method: "POST",
        path: "/api/v3/environments/env-a/connector-installs/jira/start",
        body: { actionSnapshot: DIRECT_SERVICE_SNAPSHOT },
      },
    ]);
  });
});

describe("environment-scoped service-only connector rows", () => {
  it.each(serviceOnlyCases)(
    "$catalogueId starts with the rendered empty snapshot and disconnects with the returned install version",
    async ({ catalogueId, provider, origin, installKey }) => {
      negotiateMethods(ALL_METHODS);
      openConnectorAuthorization.mockResolvedValue(undefined);
      const entry = CONNECTOR_SERVICE_ONLY_CATALOGUE.find(
        (candidate) => candidate.id === catalogueId,
      );
      if (entry === undefined)
        throw new Error(
          `${catalogueId} is missing from the service catalogue.`,
        );
      const emptySnapshot = { tools: null, install: null } as const;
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
              actionSnapshot: installed ? installedSnapshot : emptySnapshot,
            },
          ],
        }),
      }));
      const startUrl =
        provider === "teams"
          ? `${origin}/tenant-id/v2.0/adminconsent?state=teams`
          : `${origin}/oauth2/authorize?state=discord`;
      harness.cloudResponses.set(
        `POST /api/v3/environments/env-a/connector-installs/${provider}/start`,
        (request) => {
          expect(request.body).toEqual({ actionSnapshot: emptySnapshot });
          installed = true;
          return { status: 200, text: JSON.stringify({ url: startUrl }) };
        },
      );
      harness.cloudResponses.set(
        `POST /api/v3/environments/env-a/connector-services/${catalogueId}/disconnect`,
        (request) => {
          expect(request.body).toEqual({ actionSnapshot: installedSnapshot });
          installed = false;
          return {
            status: 200,
            text: JSON.stringify({ status: "disconnected" }),
          };
        },
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const rowText = await screen.findByText(entry.name, { exact: true });
      const row = rowText.closest("li");
      if (row === null)
        throw new Error(`${entry.name} environment row was not rendered.`);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      await waitFor(() =>
        expect(openConnectorAuthorization).toHaveBeenCalledWith(
          startUrl,
          "auth",
          null,
        ),
      );
      await waitFor(() =>
        expect(
          within(row).getByRole("button", { name: "Disconnect" }),
        ).toBeTruthy(),
      );
      const startWrite = authnWritesSince(harness, requestStart).find(
        (write) =>
          write.path ===
          `/api/v3/environments/env-a/connector-installs/${provider}/start`,
      );
      expect(startWrite).toEqual({
        method: "POST",
        path: `/api/v3/environments/env-a/connector-installs/${provider}/start`,
        body: { actionSnapshot: emptySnapshot },
      });
      await userEvent.click(
        within(row).getByRole("button", { name: "Disconnect" }),
      );

      await waitFor(() =>
        expect(
          authnWritesSince(harness, requestStart).some(
            (write) =>
              write.path ===
                `/api/v3/environments/env-a/connector-services/${catalogueId}/disconnect` &&
              JSON.stringify(write.body) ===
                JSON.stringify({ actionSnapshot: installedSnapshot }),
          ),
        ).toBe(true),
      );
      expect(
        authnWritesSince(harness, requestStart).filter(
          (write) =>
            write.path ===
            `/api/v3/environments/env-a/connector-services/${catalogueId}/disconnect`,
        ),
      ).toHaveLength(1);
      expect(
        authnWritesSince(harness, requestStart).some((write) =>
          write.path.endsWith("/mcp-servers"),
        ),
      ).toBe(false);
    },
  );

  it("hides absent direct-event providers while retaining an independent tools connector", async () => {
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
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "notion",
            tools: {
              status: "connected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot: TOOLS_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Notion" });
    expect(screen.queryByText("Discord", { exact: true })).toBeNull();
    expect(screen.queryByText("Teams", { exact: true })).toBeNull();
    const notion = serverRow("Notion");
    expect(
      within(notion).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
    expect(
      within(notion).getByRole("button", { name: "Remove Notion" }),
    ).toBeTruthy();
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "POST" &&
          new URL(request.url).pathname.includes(
            "/connector-installs/discord/start",
          ),
      ),
    ).toBe(false);
  });
});

const awaitingApprovalDirectCases = [
  { catalogueId: "linear", provider: "linear", origin: "https://linear.app" },
  { catalogueId: "gitlab", provider: "gitlab", origin: "https://gitlab.com" },
  {
    catalogueId: "atlassian",
    provider: "jira",
    origin: "https://auth.atlassian.com",
  },
  {
    catalogueId: "pagerduty",
    provider: "pagerduty",
    origin: "https://identity.pagerduty.com",
  },
  {
    catalogueId: "discord",
    provider: "discord",
    origin: "https://discord.com",
  },
  {
    catalogueId: "teams",
    provider: "teams",
    origin: "https://login.microsoftonline.com",
  },
] as const;

describe("explicit retry of pending direct installs", () => {
  it.each(awaitingApprovalDirectCases)(
    "starts $provider again only after a user press, carrying its current rendered version",
    async ({ catalogueId, provider, origin }) => {
      negotiateMethods(ALL_METHODS);
      openConnectorAuthorization.mockResolvedValue(undefined);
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
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({
            servers: serviceOnly
              ? []
              : [oauthAuthnServer(declaration, "CONNECTED", true)],
          }),
        }),
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId,
              tools: serviceOnly
                ? null
                : {
                    status: "connected",
                    serverId: SELECTED_TOOLS_SERVER_ID,
                  },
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
      const authorizationUrl =
        provider === "teams"
          ? `${origin}/tenant-id/v2.0/adminconsent?state=retry`
          : `${origin}/oauth/authorize?state=retry`;
      harness.cloudResponses.set(
        `POST /api/v3/environments/env-a/connector-installs/${provider}/start`,
        () => ({
          status: 200,
          text: JSON.stringify({ url: authorizationUrl }),
        }),
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const rowText = await screen.findByText(entry.name, { exact: true });
      const row = rowText.closest("li");
      if (row === null) throw new Error(`${entry.name} row was not rendered.`);
      expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
      expect(within(row).queryByText("Connected")).toBeNull();
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      await waitFor(() =>
        expect(openConnectorAuthorization).toHaveBeenCalledWith(
          authorizationUrl,
          "auth",
          null,
        ),
      );
      const starts = authnWritesSince(harness, requestStart).filter(
        (write) =>
          write.path ===
          `/api/v3/environments/env-a/connector-installs/${provider}/start`,
      );
      expect(starts).toHaveLength(1);
      expect(starts[0]?.body).toEqual({ actionSnapshot });
      expect(
        authnWritesSince(harness, requestStart).some((write) =>
          write.path.includes("/mcp-servers/"),
        ),
      ).toBe(false);
    },
  );
});

describe("Slack consent for incomplete direct service rows", () => {
  it("starts combined Slack consent when events are already connected but tools are absent", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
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
    const url = "https://slack.com/oauth/v2/authorize?scope=commands";
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/connector-installs/slack/start",
      () => ({ status: 200, text: JSON.stringify({ url }) }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const rowText = await screen.findByText("Slack", { exact: true });
    const row = rowText.closest("li");
    if (row === null) throw new Error("Slack row was not rendered.");
    expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));

    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledWith(
        url,
        "auth",
        null,
      ),
    );
    expect(
      authnWritesSince(harness, 0).filter((write) =>
        write.path.endsWith("/connector-installs/slack/start"),
      ),
    ).toEqual([
      {
        method: "POST",
        path: "/api/v3/environments/env-a/connector-installs/slack/start",
        body: { actionSnapshot: snapshot },
      },
    ]);
    expect(
      authnWritesSince(harness, 0).some((write) =>
        write.path.endsWith("/mcp-servers"),
      ),
    ).toBe(false);
  });
});

describe("Slack with tools only", () => {
  it("disconnects tools through the MCP endpoint when direct events are hidden", async () => {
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
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "CONNECTED", true)],
        }),
      }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "slack",
            tools: {
              status: "connected",
              serverId: SELECTED_TOOLS_SERVER_ID,
            },
            events: null,
            actionSnapshot,
          },
        ],
      }),
    }));
    const disconnectPath = `/api/v3/environments/env-a/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/disconnect`;
    harness.cloudResponses.set(`POST ${disconnectPath}`, () => ({
      status: 200,
      text: JSON.stringify({
        server: oauthAuthnServer(declaration, "DISCONNECTED", false),
      }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Remove Slack" });
    const row = serverRow("Slack");
    await userEvent.click(
      within(row).getByRole("button", { name: "Disconnect" }),
    );

    await waitFor(() =>
      expect(
        authnWritesSince(harness, 0).filter(
          (write) => write.path === disconnectPath,
        ),
      ).toHaveLength(1),
    );
    expect(
      authnWritesSince(harness, 0).find(
        (write) => write.path === disconnectPath,
      )?.body,
    ).toEqual({ catalogueId: "slack", actionSnapshot });
    expect(
      authnWritesSince(harness, 0).some(
        (write) =>
          write.path ===
          "/api/v3/environments/env-a/connector-services/slack/disconnect",
      ),
    ).toBe(false);
  });
});

describe("direct provider write conflicts", () => {
  it("refreshes after a Jira start conflict and never resends without another press", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "atlassian",
    );
    if (entry === undefined)
      throw new Error("Atlassian is missing from the catalogue.");
    const firstSnapshot = {
      tools: null,
      install: null,
    } as const;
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
    const startPath =
      "/api/v3/environments/env-a/connector-installs/jira/start";
    harness.cloudResponses.set(`POST ${startPath}`, () => {
      const attempts = authnWritesSince(harness, 0).filter(
        (write) => write.path === startPath,
      );
      if (attempts.length === 1) {
        refreshed = true;
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict" }),
        };
      }
      return {
        status: 200,
        text: JSON.stringify({
          url: "https://auth.atlassian.com/oauth/authorize?state=retry",
        }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText(entry.name, { exact: true });
    const row = serverRow(entry.name);
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await screen.findByText(
      "This connector changed. Refresh Connectors and try again.",
    );

    const writesAfterConflict = authnWritesSince(harness, 0).filter(
      (write) => write.path === startPath,
    );
    expect(writesAfterConflict).toHaveLength(1);
    expect(writesAfterConflict[0]?.body).toEqual({
      actionSnapshot: firstSnapshot,
    });
    expect(openConnectorAuthorization).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(
        within(serverRow(entry.name)).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    await userEvent.click(
      within(serverRow(entry.name)).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledWith(
        "https://auth.atlassian.com/oauth/authorize?state=retry",
        "auth",
        null,
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(
          "This connector changed. Refresh Connectors and try again.",
        ),
      ).toBeNull(),
    );

    const starts = authnWritesSince(harness, 0).filter(
      (write) => write.path === startPath,
    );
    expect(starts).toHaveLength(2);
    expect(starts.map((write) => write.body)).toEqual([
      { actionSnapshot: firstSnapshot },
      { actionSnapshot: freshSnapshot },
    ]);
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
    "uses the fresh Jira row only when the returned tools server still matches ($label)",
    async ({ selectedServerId, expected }) => {
      negotiateMethods(ALL_METHODS);
      connectorHandOver.mockClear();
      openConnectorAuthorization.mockResolvedValue(undefined);
      const catalogueEntry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "atlassian",
      );
      if (catalogueEntry === undefined)
        throw new Error("Atlassian is missing from the catalogue.");
      const declaration = declaredServer({
        serverId: SELECTED_TOOLS_SERVER_ID,
        name: catalogueEntry.id,
        url: catalogueEntry.url,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const firstSnapshot = {
        tools: {
          serverId: SELECTED_TOOLS_SERVER_ID,
          updatedAt: "2026-12-12T09:30:00.000Z",
        },
        install: null,
      } as const;
      const returnedSnapshot = {
        tools: {
          serverId: selectedServerId,
          updatedAt: "2026-12-12T09:31:00.000Z",
        },
        install: null,
      } as const;
      let toolsConnected = false;
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [declaration], hostServers: [] }),
      );
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({
            servers: [
              oauthAuthnServer(
                declaration,
                toolsConnected ? "CONNECTED" : "DISCONNECTED",
                toolsConnected,
              ),
            ],
          }),
        }),
      );
      harness.cloudResponses.set("GET " + CONNECTOR_SERVICES_PATH, () => ({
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
      const toolsConnectPath =
        "/api/v3/environments/env-a/mcp-servers/" +
        SELECTED_TOOLS_SERVER_ID +
        "/connect";
      harness.cloudResponses.set("POST " + toolsConnectPath, () => {
        toolsConnected = true;
        return {
          status: 200,
          text: JSON.stringify({
            server: oauthAuthnServer(declaration, "CONNECTING", false),
            authorizationUrl:
              "https://auth.atlassian.com/authorize?state=tools",
          }),
        };
      });
      const directStartPath =
        "/api/v3/environments/env-a/connector-installs/jira/start";
      harness.cloudResponses.set("POST " + directStartPath, () => ({
        status: 200,
        text: JSON.stringify({
          url: "https://auth.atlassian.com/oauth/authorize?state=events",
        }),
      }));

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByText(catalogueEntry.name, { exact: true });
      const row = serverRow("Atlassian (Jira, Confluence)");
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

      await waitFor(() =>
        expect(openConnectorAuthorization).toHaveBeenCalledWith(
          "https://auth.atlassian.com/authorize?state=tools",
          "auth",
          null,
        ),
      );
      await waitFor(() =>
        expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
      );

      if (expected) {
        await waitFor(() =>
          expect(
            authnWritesSince(harness, 0).filter(
              (write) => write.path === directStartPath,
            ),
          ).toHaveLength(1),
        );
        expect(
          authnWritesSince(harness, 0).find(
            (write) => write.path === directStartPath,
          )?.body,
        ).toEqual({ actionSnapshot: returnedSnapshot });
        expect(openConnectorAuthorization).toHaveBeenCalledWith(
          "https://auth.atlassian.com/oauth/authorize?state=events",
          "auth",
          null,
        );
        expect(connectorViewer.id).toBe("team-test-user");
      } else {
        await screen.findByText("Couldn't connect. Try again.");
        expect(
          authnWritesSince(harness, 0).filter(
            (write) => write.path === directStartPath,
          ),
        ).toHaveLength(0);
        expect(openConnectorAuthorization).toHaveBeenCalledTimes(1);
      }
      expect(
        authnWritesSince(harness, 0).filter(
          (write) => write.path === toolsConnectPath,
        ),
      ).toHaveLength(1);
    },
  );
});
