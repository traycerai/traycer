import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
} from "./environment-mcp-servers-test-support";
import { press } from "./environment-connectors-plain-row-support";
import {
  openForm,
  paste,
  press as pressInForm,
} from "./custom-connector-form-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
} from "./mcp-skills-test-support";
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
  wireRefusal,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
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
      const customRow = connectorNamed("Work Linear custom");

      expect(offeredBy(selectedListItem)).toEqual(
        connected
          ? ["Tools", "Disconnect"]
          : ["Reconnect", "Tools", "Disconnect"],
      );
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    expect(connectorNamed("Cached custom Linear")).toBeTruthy();
    expect(offeredBy(selectedRow)).toContain("Disconnect");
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
    expect(offeredBy(restoredRow)).toContain("Disconnect");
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
    choose(selectedRow, "Disconnect");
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const selectedName = await screen.findByText(entry.name, { exact: true });
    const selectedRow = selectedName.closest("li");
    if (selectedRow === null)
      throw new Error("The selected catalogue server row was not rendered.");
    choose(selectedRow, "Disconnect");
    confirmDisconnect();

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    expect(offeredBy(selectedRow)).toContain("Disconnect");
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
  return waitFor(() => connectorNamed(label));
}

describe("a service row whose tools server changes", () => {
  it("starts the open Tools panel afresh, with nothing to save", async () => {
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("linear", "Tools");
    await userEvent.click(
      await screen.findByRole("switch", { name: "linear search" }),
    );

    toolsServerId = otherServerId;
    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "linear-two search" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const line = (await screen.findByText("Old GitHub")).closest("li");
      if (line === null) throw new Error("Old GitHub has no line.");

      await waitForOffer(() => expect(offeredBy(line)).toEqual(["Disconnect"]));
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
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
