import { withRouter } from "@/__tests__/connector-router";
import {
  BROWSER_SIGN_IN_UNAVAILABLE,
  revisionConflictLine,
  UNAVAILABLE_LINE,
  verifierShape,
  type ToolsSnapshot,
  toolsSnapshotFor,
  toolsSnapshotAt,
  preparedSelections,
  legacyStartRequests,
  rowFor,
} from "./environment-connectors-direct-support";
import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
  serverRow,
} from "./environment-mcp-servers-test-support";
import {
  checked,
  field,
  KEY,
  press as pressInForm,
  type,
} from "./custom-connector-form-test-support";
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
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  SELECTED_TOOLS_SERVER_ID,
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  connectorsNamed,
  expectTile,
  isTile,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";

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

  /** The try of a key before it is saved. */
  function acceptKeys(harness: TeamPageHarness): void {
    harness.cloudResponses.set(`POST ${base}/mcp-servers/check`, () =>
      checked({ accepted: true }),
    );
  }

  /** The held button keeps the cursor, so only its state says it is held. */
  function addIsHeld(held: boolean): Promise<void> {
    return waitFor(() =>
      expect(
        within(screen.getByRole("dialog"))
          .getByRole("button", { name: "Add" })
          .getAttribute("aria-disabled"),
      ).toBe(held ? "true" : null),
    );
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = (await screen.findByText("Linear", { exact: true })).closest(
      "li",
    );
    if (row === null) throw new Error("The Linear row was not rendered.");
    choose(row, "Disconnect for Acme");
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await screen.findByText("Linear", { exact: true });
    choose(serverRow("Work Linear custom"), "Disconnect for Acme");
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");

    expect(
      await screen.findByText(revisionConflictLine("Linear")),
    ).toBeTruthy();
    expect(combinedReadFollows(harness, "POST", prepareMcpPath)).toBe(true);
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toEqual([]);
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);

    choose(serverRow("Linear"), "Try again");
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    const requestStart = harness.cloudRequests.length;
    choose(serverRow("Linear"), "Connect");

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
      within(serverRow("Linear")).getByText(
        "Finish connecting in your browser",
      ),
    ).toBeTruthy();
    fireEvent.keyDown(
      within(serverRow("Linear")).getByRole("button", {
        name: "Having trouble?",
      }),
      { key: "Enter" },
    );
    const copyLink = screen.getByRole("menuitem", { name: "Copy link" });
    expect(copyLink.getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(copyLink, { key: "Escape" });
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
      "You can't change connectors in Acme",
    ],
    [404, "environment_not_found", "You can't change connectors in Acme"],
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

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await waitForOffer(() => expectTile("Linear"));
      choose(serverRow("Linear"), "Connect");

      expect(await screen.findByText(message)).toBeTruthy();
      // Another try can't end differently, so none is offered.
      expect(offeredBy(serverRow("Linear"))).toEqual([
        "Copy message",
        "Dismiss",
      ]);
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");
    expect(
      await screen.findByText(revisionConflictLine("Linear")),
    ).toBeTruthy();
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);

    await waitForOffer(() =>
      expect(offeredBy(serverRow("Linear"))).toEqual(["Try again", "Dismiss"]),
    );
    // The failed row offers only Try again; a new Connect press is the tile's.
    choose(serverRow("Linear"), "Dismiss");
    choose(serverRow("Linear"), "Connect");
    // The refusal and the failed reload meet in the list's gate: one line.
    await retryFailed;
    expect(
      await screen.findByText(/Couldn't read .*connectors\./u),
    ).toBeTruthy();
    expect(reload.failures).toBe(2);
    expect(screen.getByText(UNAVAILABLE_LINE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Linear", { exact: true })).toBeNull();
    expect(screen.queryByText(revisionConflictLine("Linear"))).toBeNull();

    // After a successful read only the row keeps the line.
    reload.readable = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitForOffer(() =>
      expect(offeredBy(serverRow("Linear"))).toEqual(["Try again", "Dismiss"]),
    );
    expect(screen.getAllByText(UNAVAILABLE_LINE)).toHaveLength(1);
    expect(
      within(serverRow("Linear")).getByText(UNAVAILABLE_LINE),
    ).toBeTruthy();
    expect(screen.queryByText(revisionConflictLine("Linear"))).toBeNull();
    expect(screen.queryByText(/Couldn't read .*connectors\./u)).toBeNull();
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");
    expect(
      await screen.findByText(revisionConflictLine("Linear")),
    ).toBeTruthy();
    const slack = await rowFor("Slack");
    choose(slack, "Connect");
    expect(await screen.findByText("Slack is already connected")).toBeTruthy();
    // The unrelated connector's failure is still on its own row.
    expect(screen.getByText(revisionConflictLine("Linear"))).toBeTruthy();

    choose(serverRow("Linear"), "Try again");
    await waitFor(() => expect(wire.prepares()).toHaveLength(3));
    // A new press owns its row: the old line is gone while it is in flight.
    expect(screen.queryByText(revisionConflictLine("Linear"))).toBeNull();
    expect(screen.getByText("Slack is already connected")).toBeTruthy();
    secondPrepare.resolve(wireRefusal(409, "revision_conflict", null));
    // The held press settles on its own row before the test ends.
    expect(
      await screen.findByText(revisionConflictLine("Linear")),
    ).toBeTruthy();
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");
    expect(
      await screen.findByText(revisionConflictLine("Linear")),
    ).toBeTruthy();

    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);

    choose(serverRow("Linear"), "Try again");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    // The editor carries the guidance: the row no longer repeats it.
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(screen.queryByText(revisionConflictLine("Linear"))).toBeNull();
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");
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
    expect(
      await screen.findByText(revisionConflictLine("Linear")),
    ).toBeTruthy();
    expect(screen.queryByText(/Couldn't read .*connectors\./u)).toBeNull();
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
    choose(serverRow("Linear"), "Try again");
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
    acceptKeys(harness);

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Linear"));
    choose(serverRow("Linear"), "Connect");
    const dialog = await screen.findByRole("dialog");
    type(field("API key"), KEY);
    pressInForm("Add");

    expect(
      await within(dialog).findByText(
        "Couldn’t add this connector. Try again.",
      ),
    ).toBeTruthy();
    expect(field("API key").value).toBe(KEY);
    await renderedConnectorsCache(harness, FRESH.tools.updatedAt);
    await addIsHeld(false);
    pressInForm("Add");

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
      pat: KEY,
      catalogueId: "linear",
      actionSnapshot: FRESH,
    });
    expect(await screen.findByText("Linear connected")).toBeTruthy();
    pressInForm("Done");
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    // Its unfinished sign-in is the service's tile, which can't be pressed.
    await waitFor(() => expect(isTile(connectorNamed("Linear"))).toBe(true));
    expect(connectorsNamed("Linear")).toHaveLength(1);
    expect(offeredBy(connectorNamed("Linear"))).toEqual([]);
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await waitFor(() => serverRow("linear-dup"));

    expect(offeredBy(row)).toEqual(["Tools"]);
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await waitFor(() => serverRow("linear-dup"));

    // An unfenced write sent here is resolved by address, so it would reach
    // the row the combined read still calls canonical.
    expect(offeredBy(row)).toEqual(["Tools"]);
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await waitFor(() => serverRow("linear-dup"));

    await waitForOffer(() =>
      expect(offeredBy(row)).toEqual(["Connect", "Edit", "Tools", "Remove"]),
    );
    expect(within(row).getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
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

    acceptKeys(harness);

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitForOffer(() => expectTile("Square"));
    choose(connectorNamed("Square"), "Connect");
    await screen.findByRole("dialog");
    type(field("API key"), KEY);
    pressInForm("Add");

    await waitFor(() =>
      expect(postsTo(harness, `${base}/mcp-servers`)).toHaveLength(1),
    );
    expect(postsTo(harness, `${base}/mcp-servers`)[0]?.body).toMatchObject({
      name: entry.id,
      url: entry.url,
      pat: KEY,
      catalogueId: "square",
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
  });

  it("asks for the key, carrying the combined row's fence, for a listed Square server", async () => {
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
    acceptKeys(harness);

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await waitFor(() => serverRow(entry.name));
    choose(row, "Connect");

    await screen.findByRole("dialog");
    expect(
      harness.cloudRequests.filter((request) => request.method === "POST"),
    ).toEqual([]);

    type(field("API key"), KEY);
    pressInForm("Add");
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
      pat: KEY,
      catalogueId: entry.id,
      actionSnapshot: squareSnapshot(squareId),
    });
  });

  it("holds Add on a listed Square server while the combined read disagrees with the server list, and frees it once they agree", async () => {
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
    harness.cloudResponses.set(`PATCH ${base}/mcp-servers/${squareId}`, () => ({
      status: 200,
      text: JSON.stringify({
        server: oauthAuthnServer(square, "DISCONNECTED", false),
      }),
    }));
    acceptKeys(harness);
    const readAgain = () =>
      act(() =>
        harness.queryClient.invalidateQueries({
          queryKey: ["environment", "connector-services"],
        }),
      );
    const written = () =>
      harness.cloudRequests.filter((request) => request.method !== "GET");

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    const row = await waitFor(() => serverRow(entry.name));
    choose(row, "Connect");
    await screen.findByRole("dialog");
    type(field("API key"), KEY);
    await addIsHeld(false);

    agree = false;
    await readAgain();
    await addIsHeld(true);
    pressInForm("Add");
    expect(harness.queryClient.isMutating()).toBe(0);
    expect(written()).toEqual([]);

    agree = true;
    await readAgain();
    await addIsHeld(false);
    pressInForm("Add");
    await waitFor(() =>
      expect(
        written().find((request) => request.method === "PATCH")?.body,
      ).toMatchObject({
        pat: KEY,
        actionSnapshot: squareSnapshot(squareId),
      }),
    );
  });
});
