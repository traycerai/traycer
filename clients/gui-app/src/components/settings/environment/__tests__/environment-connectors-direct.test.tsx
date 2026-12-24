import {
  ALL_METHODS,
  connectorHandOver,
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
import { queryOptions, useQuery } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  connectorKey,
  refreshConnectorReturns,
  returnView,
} from "../connector-return-broker";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  headingOver,
  rowActions,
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
  GITHUB_PATHS,
  MCP_SERVERS_PATH,
  githubAccount,
  githubRow,
  releasedGithubRow,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  wireJson,
  wireRefusal,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

const BASE = "/api/v3/environments/env-a";
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
const REVISION_CONFLICT_LINE = "This connector changed. Try again.";
const UNAVAILABLE_LINE =
  "Connecting is temporarily unavailable. Try again in a few minutes.";
const VERIFIER_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
const verifierShape: unknown = expect.stringMatching(VERIFIER_SHAPE);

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

/** The prepared selection of each prepare the page sent, in order. */
function preparedSelections(wire: ConnectorReturnWire): unknown[] {
  return wire.prepares().map((call) => call.body.selection);
}

/** Requests that took either retired start route: the page must never reach one. */
function legacyStartRequests(harness: TeamPageHarness): string[] {
  return harness.cloudRequests.flatMap((request) => {
    const path = new URL(request.url).pathname;
    return request.method === "POST" &&
      /\/(?:connect|connector-installs\/[a-z]+\/start)$/u.test(path)
      ? [path]
      : [];
  });
}

/** A server the list reports connected, updated no earlier than `updatedAt`. */
function connectedServer(
  declaration: EnvironmentMcpServerDeclaration,
  updatedAt: string,
) {
  return {
    ...oauthAuthnServer(declaration, "CONNECTED", true),
    updatedAt: Date.parse(updatedAt),
  };
}

async function rowFor(name: string): Promise<HTMLElement> {
  const text = await screen.findByText(name, { exact: true });
  const row = text.closest("li");
  if (row === null) throw new Error(`${name} row was not rendered.`);
  return row;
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

/** The row's wait controls are live once the launch has been handed over. */
async function waitForReturnIdle(row: HTMLElement): Promise<void> {
  await waitFor(() =>
    expect(
      within(row).getByRole("button", { name: "Copy link" }),
    ).toHaveProperty("disabled", false),
  );
}

describe("Guarded catalogue writes from the combined list", () => {
  const base = "/api/v3/environments/env-a";
  const FIRST = toolsSnapshotAt("2026-12-12T09:00:00.000Z");
  const FRESH = toolsSnapshotAt("2026-12-12T09:05:00.000Z");
  const squareSnapshot = (serverId: string): ToolsSnapshot =>
    toolsSnapshotFor(serverId, "2026-12-12T09:00:00.000Z");
  const prepareMcpPath = `${base}/connector-returns/mcp/prepare`;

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
    confirmDisconnect();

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
    confirmDisconnect();

    await waitFor(() => expect(postsTo(harness, customPath)).toHaveLength(1));
    expect(postsTo(harness, customPath)[0]?.body).toEqual({});
    expect(
      postsTo(
        harness,
        `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}/disconnect`,
      ),
    ).toHaveLength(0);
  });

  it("reads the combined list after a prepare conflict, starts nothing, and a second press prepares the fresh snapshot", async () => {
    let fresh = false;
    let prepares = 0;
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => (fresh ? FRESH : FIRST),
      custom: [],
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {
      prepare: () => {
        prepares += 1;
        if (prepares > 1) return null;
        fresh = true;
        return wireRefusal(409, "revision_conflict", null);
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );

    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(combinedReadFollows(harness, "POST", prepareMcpPath)).toBe(true);
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toEqual([]);
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);

    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(preparedSelections(wire)).toMatchObject([
      { actionSnapshot: FIRST },
      { actionSnapshot: FRESH },
    ]);
    expect(wire.starts()).toHaveLength(1);
    expect(legacyStartRequests(harness)).toEqual([]);
  });

  it("prepares a tools press with its exact snapshot, starts with a fresh verifier, and keeps proofs out of the store", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    const requestStart = harness.cloudRequests.length;
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(runtime.launchPaths).toEqual([LAUNCH_PATH]);
    expect(connectorReturnSteps(harness, requestStart)).toEqual([
      "GET capabilities",
      "POST mcp/prepare",
      "POST mcp/start",
    ]);
    const prepared = wire.prepares().at(0);
    const started = wire.starts().at(0);
    expect(prepared?.body).toEqual({
      attemptId: prepared?.attemptId,
      challenge: verifierShape,
      scheme: "traycer-dev",
      purpose: "tools",
      selection: {
        catalogueId: "linear",
        part: "tools",
        serverId: SELECTED_TOOLS_SERVER_ID,
        offer: { tools: "disconnected", events: null },
        actionSnapshot: FIRST,
      },
    });
    expect(started?.body).toEqual({
      attemptId: prepared?.attemptId,
      verifier: verifierShape,
    });
    expect(started?.body.verifier).not.toBe(prepared?.body.challenge);
    expect(
      within(serverRow("Linear")).getByText("Waiting for Linear"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Copy link" }),
      ).toHaveProperty("disabled", false),
    );
    // Only the bot's approval needs an admin.
    expect(
      within(serverRow("Linear")).queryByText(/Not a Linear admin/u),
    ).toBeNull();
    const [saved] = runtime.saved();
    expect(saved).toMatchObject({
      attemptId: prepared?.attemptId,
      provider: "mcp",
      phaseId: WIRE_PHASE_ID,
    });
    expect(JSON.stringify(saved)).not.toContain(WIRE_LAUNCH_NONCE);
    expect(legacyStartRequests(harness)).toEqual([]);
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
    "shows Settings guidance for a refused tools prepare (%s %s) while connector reads succeed",
    async (status, code, message) => {
      const harness = mountLinear({
        status: "disconnected",
        snapshot: () => FIRST,
        custom: [],
      });
      const { wire, runtime } = await mountConnectorReturns(harness, {
        prepare: () => wireRefusal(status, code, null),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await within(await rowFor("Linear")).findByRole("button", {
        name: "Connect",
      });
      await userEvent.click(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      );

      expect(await screen.findByText(message)).toBeTruthy();
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toEqual([]);
      expect(runtime.opened).toEqual([]);
    },
  );

  function mountLinearWithFailingReload(snapshot: () => ToolsSnapshot) {
    const harness = mountLinear({
      status: "disconnected",
      snapshot,
      custom: [],
    });
    // Exercise the real retry without racing its backoff against a DOM query.
    harness.queryClient.setQueryDefaults(
      ["environment", "connector-services"],
      {
        retryDelay: 0,
      },
    );
    const route = `GET ${CONNECTOR_SERVICES_PATH}`;
    const read = harness.cloudResponses.get(route);
    if (!read) throw new Error("Missing Linear services fixture.");
    const retryFailed = Promise.withResolvers<void>();
    const reload = { readable: true, failures: 0 };
    harness.cloudResponses.set(route, (request) => {
      if (reload.readable) return read(request);
      reload.failures += 1;
      if (reload.failures === 2) retryFailed.resolve();
      return { status: 500, text: JSON.stringify({}) };
    });
    return { harness, reload, retryFailed: retryFailed.promise };
  }

  it("keeps the latest same-session refusal when a later Connect reload fails and then succeeds", async () => {
    let prepares = 0;
    const { harness, reload, retryFailed } = mountLinearWithFailingReload(() =>
      prepares === 0 ? FIRST : FRESH,
    );
    const { wire } = await mountConnectorReturns(harness, {
      prepare: () => {
        prepares += 1;
        if (prepares === 1) return wireRefusal(409, "revision_conflict", null);
        reload.readable = false;
        return wireRefusal(503, "broker_unavailable", null);
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);

    await waitFor(() => {
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    // The refusal and the failed reload meet in the list's gate: one line.
    await retryFailed;
    expect(
      await screen.findByText(/Couldn't read .*MCP servers\./u),
    ).toBeTruthy();
    expect(reload.failures).toBe(2);
    expect(screen.getByText(UNAVAILABLE_LINE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Linear", { exact: true })).toBeNull();
    expect(screen.queryByText(REVISION_CONFLICT_LINE)).toBeNull();

    // After a successful read only the row keeps the line.
    reload.readable = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    expect(screen.getByText(UNAVAILABLE_LINE)).toBeTruthy();
    expect(screen.queryByText(REVISION_CONFLICT_LINE)).toBeNull();
    expect(screen.queryByText(/Couldn't read .*MCP servers\./u)).toBeNull();
    expect(wire.prepares()).toHaveLength(2);
    expect(preparedSelections(wire)).toMatchObject([
      { actionSnapshot: FIRST },
      { actionSnapshot: FRESH },
    ]);
    expect(wire.starts()).toEqual([]);
  });

  it("hides a gate refusal when the sign-in ends", async () => {
    const { harness, reload, retryFailed } = mountLinearWithFailingReload(
      () => FIRST,
    );
    await mountConnectorReturns(harness, {
      prepare: () => {
        reload.readable = false;
        return wireRefusal(503, "broker_unavailable", null);
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await retryFailed;
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(reload.failures).toBe(2);
    expect(screen.getByText(UNAVAILABLE_LINE)).toBeTruthy();
    expect(screen.queryByText("Linear", { exact: true })).toBeNull();

    const { token, profile } = harness.auth.getCurrentSessionSnapshot();
    if (token === null || profile === null)
      throw new Error("A live sign-in is required for retirement.");
    await act(async () => {
      await harness.auth.ingestProjectedSessionSnapshot({
        status: "signed-out",
        token: null,
        profile: null,
        contextMetadata: null,
        signedOutCause: "retired",
        credentialEnd: {
          accountId: profile.userId,
          token,
          committedToken: null,
          retired: true,
        },
      });
    });
    expect(harness.auth.getCurrentSessionSnapshot().status).toBe("signed-out");
    expect(screen.getByRole("heading", { name: "Connectors" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByText(UNAVAILABLE_LINE)).toBeNull(),
    );
  });

  it("clears an earlier refusal when a new press starts, and keeps another connector's refusal", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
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
          {
            catalogueId: "slack",
            tools: null,
            events: { status: "disconnected", installs: [] },
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    const secondPrepare = Promise.withResolvers<EnvironmentTransportAnswer>();
    let linearPrepares = 0;
    const { wire } = await mountConnectorReturns(harness, {
      prepare: (call) => {
        if (call.provider === "slack")
          return wireRefusal(409, "name_taken", null);
        linearPrepares += 1;
        return linearPrepares === 1
          ? wireRefusal(409, "revision_conflict", null)
          : secondPrepare.promise;
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    const slack = await rowFor("Slack");
    fireEvent.click(within(slack).getByRole("button", { name: "Connect" }));
    expect(
      await screen.findByText(
        "A connector already uses this name. Check the existing connection.",
      ),
    ).toBeTruthy();
    // The unrelated connector's failure is still on its own row.
    expect(screen.getByText(REVISION_CONFLICT_LINE)).toBeTruthy();

    await waitFor(() =>
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy(),
    );
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(wire.prepares()).toHaveLength(3));
    // A new press owns its row: the old line is gone while it is in flight.
    expect(screen.queryByText(REVISION_CONFLICT_LINE)).toBeNull();
    expect(
      screen.getByText(
        "A connector already uses this name. Check the existing connection.",
      ),
    ).toBeTruthy();
    secondPrepare.resolve(wireRefusal(409, "revision_conflict", null));
    // The held press settles on its own row before the test ends.
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
  });

  it("clears an earlier refusal when the current Connect opens the token fallback", async () => {
    let refreshed = false;
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => (refreshed ? FRESH : FIRST),
      custom: [],
    });
    let prepares = 0;
    const { wire } = await mountConnectorReturns(harness, {
      prepare: () => {
        prepares += 1;
        if (prepares === 1) {
          refreshed = true;
          return wireRefusal(409, "revision_conflict", null);
        }
        return wireRefusal(409, "oauth_client_unconfigured", null);
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();

    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);
    await waitFor(() => {
      expect(
        within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    // The editor carries the guidance: the row no longer repeats it.
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(screen.queryByText(REVISION_CONFLICT_LINE)).toBeNull();
    expect(preparedSelections(wire)).toMatchObject([
      { actionSnapshot: FIRST },
      { actionSnapshot: FRESH },
    ]);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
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

  it("keeps a newer answer that reached the cache while a refused prepare was held", async () => {
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => FIRST,
      custom: [],
    });
    harness.queryClient.setQueryDefaults(
      ["environment", "connector-services"],
      {
        retryDelay: 0,
      },
    );
    const heldPrepare = Promise.withResolvers<EnvironmentTransportAnswer>();
    let prepares = 0;
    const { wire } = await mountConnectorReturns(harness, {
      prepare: () => {
        prepares += 1;
        return prepares === 1 ? heldPrepare.promise : null;
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(wire.prepares()).toHaveLength(1));

    // Every later read fails, so nothing but the answer published below can be
    // what the row renders once the held refusal settles.
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 500,
      text: JSON.stringify({}),
    }));
    const held = heldConnectorsAnswer(harness);
    act(() => {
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
    });
    heldPrepare.resolve(wireRefusal(409, "revision_conflict", null));

    // The refused press spent the answer it carried, not the one that replaced
    // it: the newer answer is unspent, so the row stays readable.
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(screen.queryByText(/Couldn't read .*MCP servers\./u)).toBeNull();
    expect(wire.prepares()).toHaveLength(1);

    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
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
            actionSnapshot: FRESH,
          },
        ],
      }),
    }));
    fireEvent.click(
      within(serverRow("Linear")).getByRole("button", { name: "Connect" }),
    );
    await waitFor(() => expect(wire.prepares()).toHaveLength(2));
    expect(preparedSelections(wire)).toMatchObject([
      { actionSnapshot: FIRST },
      { actionSnapshot: FRESH },
    ]);
  });

  it("keeps the typed token when Save conflicts, and the second Save sends the fresh snapshot", async () => {
    let fresh = false;
    const harness = mountLinear({
      status: "disconnected",
      snapshot: () => (fresh ? FRESH : FIRST),
      custom: [],
    });
    await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "oauth_client_unconfigured", null),
    });
    const patchPath = `${base}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}`;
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
    await within(await rowFor("Linear")).findByRole("button", {
      name: "Connect",
    });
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
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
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
    const row = await waitFor(() => serverRow("Linear"));
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Connect" }),
      ).toHaveProperty("disabled", true),
    );
    expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(1);
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(
      within(row).queryByRole("button", { name: "Remove Linear" }),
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

describe("environment-scoped service-only connector rows", () => {
  it("hides absent event providers and gives a connected Notion row Disconnect alone, its name still opening its tools", async () => {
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(rowActions(serverRow("Notion"))).toEqual(["Disconnect"]),
    );
    expect(screen.queryByText("Discord", { exact: true })).toBeNull();
    expect(screen.queryByText("Teams", { exact: true })).toBeNull();
    const row = serverRow("Notion");
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(within(row).queryByText(/Enabled ·/u)).toBeNull();

    await userEvent.click(within(row).getByRole("button", { expanded: false }));
    expect(
      await within(row).findByRole("switch", { name: "Notion search" }),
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = await rowFor(entry.name);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );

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
      expect(await within(row).findByText(/^Waiting for /u)).toBeTruthy();
      await waitForReturnIdle(row);

      // The connected answer comes from a status read; the row only turns
      // Connected once a fresh list names the install.
      installed = true;
      act(() => {
        refreshConnectorReturns();
      });
      await userEvent.click(
        await within(row).findByRole("button", { name: "Disconnect" }),
      );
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const listItem = await rowFor("Discord");
    await userEvent.click(
      within(listItem).getByRole("button", { name: "Disconnect" }),
    );
    confirmDisconnect();
    await waitFor(() =>
      expect(
        within(listItem).getByRole("button", { name: "Connect" }),
      ).toBeTruthy(),
    );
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

const HELD_INSTALL_SNAPSHOT = {
  tools: null,
  install: {
    installKey: "ee0a1111-2222-4333-8444-555566667777",
    ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
    credentialRevision: 7,
  },
} as const;

/** A Discord or Teams row holding one install, until its disconnect lands. */
function mountHeldServiceRow(options: {
  readonly provider: "discord" | "teams";
  readonly status: "connected" | "awaiting_approval";
  readonly teamsAddUrl: string | null;
  readonly role: "editor" | "viewer";
}): { readonly harness: TeamPageHarness; readonly connect: () => void } {
  negotiateMethods(ALL_METHODS);
  const { provider, teamsAddUrl } = options;
  let status = options.status;
  let held = true;
  const harness = mountSignedInTeamPage(
    poolSource(options.role),
    handlers({ servers: () => [], hostServers: [] }),
  );
  const heldRow = () => ({
    catalogueId: provider,
    tools: null,
    events: {
      status,
      installs: [
        {
          id: HELD_INSTALL_SNAPSHOT.install.installKey,
          environmentId: "env-a",
          provider,
          vendorAccountId: "tenant-1",
          vendorAccountLabel: null,
          botAddress: null,
          status,
          statusReason: null,
        },
      ],
    },
    actionSnapshot: HELD_INSTALL_SNAPSHOT,
    ...(teamsAddUrl === null ? {} : { teamsAddUrl }),
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      connectors: [
        held
          ? heldRow()
          : {
              catalogueId: provider,
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot: EMPTY_ACTION_SNAPSHOT,
            },
      ],
    }),
  }));
  harness.cloudResponses.set(
    `POST ${BASE}/connector-services/${provider}/disconnect`,
    () => {
      held = false;
      return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
    },
  );
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
  return {
    harness,
    connect: () => {
      status = "connected";
    },
  };
}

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
    expect(rowActions(row)).toEqual(PENDING_ACTIONS);
    expect(headingOver(row)).toMatch(/^Connected/u);
    const requestStart = harness.cloudRequests.length;

    await userEvent.click(
      within(row).getByRole("button", { name: "Add to a team" }),
    );
    // "app" is a kind that always leaves for the outside browser.
    expect(openConnectorAuthorization.mock.calls).toEqual([
      [TEAMS_ADD_URL, "app", expect.anything()],
    ]);
    expect(authnWritesSince(harness, requestStart)).toEqual([]);

    await userEvent.click(
      within(row).getByRole("button", { name: "Disconnect" }),
    );
    confirmDisconnect();
    await waitFor(() => expect(rowActions(row)).toEqual(["Connect"]));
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

    await userEvent.click(
      within(row).getByRole("button", { name: "Reconnect" }),
    );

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

  it("rereads the services on each window focus after Add to a team, until Teams is connected", async () => {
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
    // A reread is under way as soon as it is asked for, which the last focus relies on.
    expect(harness.queryClient.isFetching()).toBe(1);
    await settled(harness);
    expect(serviceReads(harness)).toBe(reads + 1);
    expect(rowActions(await rowFor("Teams"))).toEqual(PENDING_ACTIONS);

    connect();
    fireEvent.focus(window);
    await waitFor(async () =>
      expect(rowActions(await rowFor("Teams"))).toEqual([
        "Add to a team",
        "Disconnect",
      ]),
    );
    await settled(harness);
    expect(headingOver(await rowFor("Teams"))).toMatch(/^Connected/u);
    expect(serviceReads(harness)).toBe(reads + 2);

    fireEvent.focus(window);
    expect(harness.queryClient.isFetching()).toBe(0);
    await settled(harness);
    expect(serviceReads(harness)).toBe(reads + 2);
  });

  it("rereads the services when the app returns to the foreground after Add to a team, not while it is behind the lock screen", async () => {
    const { harness } = mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    const row = await rowFor("Teams");
    await settled(harness);
    const onSystemResumed = vi.spyOn(harness.runnerHost, "onSystemResumed");
    const resume = (screenLocked: boolean) => {
      for (const [handler] of onSystemResumed.mock.calls)
        handler({ backgroundedForMs: null, screenLocked });
    };
    await userEvent.click(
      within(row).getByRole("button", { name: "Add to a team" }),
    );
    await settled(harness);
    expect(onSystemResumed).toHaveBeenCalledTimes(1);
    const reads = serviceReads(harness);

    resume(true);
    expect(harness.queryClient.isFetching()).toBe(0);
    resume(false);
    expect(harness.queryClient.isFetching()).toBe(1);
    await settled(harness);
    expect(serviceReads(harness)).toBe(reads + 1);
  });

  it("rereads nothing on window focus before Add to a team is pressed", async () => {
    const { harness } = mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "editor",
    });
    await rowFor("Teams");
    await settled(harness);
    const reads = serviceReads(harness);

    fireEvent.focus(window);

    expect(harness.queryClient.isFetching()).toBe(0);
    await settled(harness);
    expect(serviceReads(harness)).toBe(reads);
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

    expect(harness.queryClient.isFetching()).toBe(0);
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
    expect(rowActions(await rowFor("Teams"))).toEqual([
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
    expect(rowActions(row)).toEqual(["Reconnect", "Disconnect"]);
    expect(headingOver(row)).toMatch(/^Connected/u);
  });

  it("offers a viewer neither the link nor Disconnect", async () => {
    mountHeldServiceRow({
      provider: "teams",
      status: "awaiting_approval",
      teamsAddUrl: TEAMS_ADD_URL,
      role: "viewer",
    });
    expect(rowActions(await rowFor("Teams"))).toEqual([]);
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = await rowFor(name);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Reconnect" }),
      );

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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await rowFor(name);
    await userEvent.click(
      within(row).getByRole("button", { name: "Reconnect" }),
    );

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
      message: REVISION_CONFLICT_LINE,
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
      message:
        "This Linear workspace is already connected to another Traycer environment. Use that environment or choose another workspace.",
      stage: "start",
    },
    {
      provider: "slack",
      code: "name_taken",
      status: 409,
      message:
        "A connector already uses this name. Check the existing connection.",
      stage: "prepare",
    },
    {
      provider: "linear",
      code: "environment_action_forbidden",
      status: 403,
      message:
        "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.",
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = await rowFor(name);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Reconnect" }),
      );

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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await rowFor(name);
    const requestStart = harness.cloudRequests.length;
    await userEvent.click(
      within(row).getByRole("button", { name: "Reconnect" }),
    );

    await waitFor(() =>
      expect(connectorReturnSteps(harness, requestStart)).toEqual([
        "GET capabilities",
        "POST jira/prepare",
        "POST jira/start",
        "POST status",
        "POST cancel",
      ]),
    );
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Reconnect" }),
      ).toBeTruthy(),
    );
    expect(runtime.opened).toEqual([]);
    expect(wire.starts()).toHaveLength(1);
    expect(runtime.saved()).toEqual([]);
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = await rowFor(entry.name);
      expect(
        within(row).getByRole("button", { name: "Reconnect" }),
      ).toBeTruthy();
      expect(within(row).queryByText("Connected")).toBeNull();
      expect(wire.prepares()).toEqual([]);
      const requestStart = harness.cloudRequests.length;
      await userEvent.click(
        within(row).getByRole("button", { name: "Reconnect" }),
      );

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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await rowFor("Slack");
    expect(within(row).getByRole("button", { name: "Reconnect" })).toBeTruthy();
    await userEvent.click(
      within(row).getByRole("button", { name: "Reconnect" }),
    );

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
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(runtimeOpened).toHaveLength(opened + 1));
    await waitForReturnIdle(row);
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
      { wrapper: harness.Wrapper },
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
      within(await rowFor("Slack")).getByText(/^Waiting for /u),
    ).toBeTruthy();
    expect(screen.queryByText(/admin\?/u)).toBeNull();
    expect(wire.starts()).toHaveLength(1);

    // The completing return, once the status read says connected, is the one
    // that refreshes the bot's connector settings -- exactly once.
    connect();
    returnToWindow();
    await waitFor(() => expect(bot.reads()).toBe(2));
    await waitFor(() =>
      expect(
        within(serverRow("Slack")).getByRole("button", { name: "Disconnect" }),
      ).toBeTruthy(),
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(rowActions(serverRow("Slack"))).toEqual(["Disconnect"]),
    );
    await userEvent.click(
      within(serverRow("Slack")).getByRole("button", { name: "Disconnect" }),
    );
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await rowFor("Atlassian (Jira, Confluence)");
    await userEvent.click(within(row).getByRole("button", { name: "Connect" }));
    await screen.findByText(REVISION_CONFLICT_LINE);
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);

    await waitFor(() => {
      expect(
        within(serverRow("Atlassian (Jira, Confluence)")).getByRole("button", {
          name: "Reconnect",
        }),
      ).toBeTruthy();
    });
    await userEvent.click(
      within(serverRow("Atlassian (Jira, Confluence)")).getByRole("button", {
        name: "Reconnect",
      }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await waitFor(() =>
      expect(screen.queryByText(REVISION_CONFLICT_LINE)).toBeNull(),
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const row = await rowFor("Atlassian (Jira, Confluence)");
      await userEvent.click(
        within(row).getByRole("button", { name: "Connect" }),
      );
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

      await waitForReturnIdle(row);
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
        expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const github = await githubItem();

    // The row rendered as unavailable, so the absent buttons are not vacuous.
    expect(
      await within(github).findByText(GITHUB_ACCOUNT_COPY.unavailable),
    ).toBeTruthy();
    for (const name of [
      GITHUB_ACCOUNT_COPY.connect,
      GITHUB_ACCOUNT_COPY.add,
      GITHUB_ACCOUNT_COPY.link,
    ]) {
      expect(within(github).queryByRole("button", { name })).toBeNull();
    }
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const github = await githubItem();
    await userEvent.click(
      within(github).getByRole("button", { name: "Disconnect octo-1" }),
    );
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
  const FAILED_READ = /Couldn't read .*MCP servers\./u;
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
      wrapper: harness.Wrapper,
    });
    const row = await rowFor(name);
    await userEvent.click(
      within(row).getByRole("button", { name: "Reconnect" }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(await within(row).findByText(/^Waiting for /u)).toBeTruthy();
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
    expect(screen.queryByText(/^Waiting for /u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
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
    expect(await within(row).findByText(/^Waiting for /u)).toBeTruthy();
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
      expect(screen.queryByText(/^Waiting for /u)).toBeNull();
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
    expect(
      await within(row).findByText(/^We.re checking whether .+ connected\./u),
    ).toBeTruthy();
    expect(screen.queryByText(FAILED_READ)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: "Refresh" }));
    expect(await within(row).findByText(/^Waiting for /u)).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeTruthy();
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
      wrapper: harness.Wrapper,
    });
    for (const [index, row] of entries.entries()) {
      const item = await rowFor(row.entry.name);
      await userEvent.click(
        within(item).getByRole("button", { name: "Reconnect" }),
      );
      await waitFor(() => expect(runtime.opened).toHaveLength(index + 1));
      expect(await within(item).findByText(/^Waiting for /u)).toBeTruthy();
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const row = await rowFor(name);
    await userEvent.click(
      within(row).getByRole("button", { name: "Reconnect" }),
    );
    expect(await within(row).findByText("Choose a Jira site")).toBeTruthy();
    expect(row.querySelector(SPINNER)).toBeNull();

    await userEvent.click(
      within(row).getByRole("button", { name: "Example Jira" }),
    );
    await waitFor(() => expect(chooseRequests()).toHaveLength(1));

    expect(row.querySelector(SPINNER)).not.toBeNull();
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
