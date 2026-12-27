import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorAttemptRecord } from "@traycer-clients/shared/platform/connector-return";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { firstConnectMarker } from "../connector-first-connect";
import {
  beginConnector,
  connectorKey,
  deliverConnectorReturn,
  refreshConnectorReturns,
  restoreConnectorReturns,
  returnActions,
  ownedAttempts,
  retireSignedOutConnections,
  returnView,
  type ConnectorPress,
  type ConnectorRuntime,
} from "../connector-return-broker";
import { ConnectorAttempt } from "../connector-attempt";
import { attemptPhase, attemptStatus } from "../connector-attempt-status";
import { useConnectorReturn } from "../use-connector-return";
import {
  ENVIRONMENT_ID,
  VIEWER_ID,
  ATTEMPT_ID,
  PHASE_ID,
  SERVER_ID,
  LAUNCH_NONCE,
  expiry,
  key,
  row,
  type HarnessOptions,
  DEFAULT_CAPABILITIES,
  type Harness,
  harness,
  slackRecord,
  watchServiceReads,
  installRow,
  ReturnPanel,
  advance,
  claimUndecided,
  codeLine,
  troubleItem,
  statusSeconds,
  sentTo,
  waitForBroker,
  settled,
  DENIED,
  startedSlack,
} from "./unified-connector-test-support";

describe("unified connector return broker", () => {
  it("prepares and saves the app attempt before starting, then reads status on focus", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);

    expect(
      test.requests.map(
        ({ method, path }) => `${method} ${path.split("/").at(-1)}`,
      ),
    ).toEqual([
      "GET connector-services",
      "GET capabilities",
      "POST prepare",
      "POST start",
    ]);
    expect(test.writes).toEqual([`open:${LAUNCH_NONCE}`, "refresh:false"]);
    expect(test.store.records.size).toBe(1);
    const saved = [...test.store.records.values()].at(0);
    expect(saved).toMatchObject({
      environmentId: ENVIRONMENT_ID,
      provider: "slack",
      phaseId: PHASE_ID,
    });
    // Only the attempt's own fields persist: no receipt, code, launch nonce or URL.
    expect(Object.keys(saved ?? {}).sort()).toEqual([
      "attemptId",
      "copies",
      "environmentId",
      "expiresAtMs",
      "phaseId",
      "provider",
      "selection",
      "verifier",
    ]);
    expect(returnView(key)?.state).toEqual({ kind: "waiting", copied: false });

    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(test.requests.at(-1)?.path).toMatch(/\/status$/),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("does not run a waiting attempt's status timer while the window is hidden", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test } = await startedSlack({ statusResult: { kind: "waiting" } });
    const visibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    try {
      await advance(5_000);
      expect(statusSeconds(test)).toEqual([]);
    } finally {
      if (visibility === undefined)
        Reflect.deleteProperty(document, "visibilityState");
      else Object.defineProperty(document, "visibilityState", visibility);
    }

    act(() => refreshConnectorReturns());
    await advance(0);
    expect(statusSeconds(test)).toEqual([5]);
  });

  it("notices by itself that the browser ended an open attempt", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test, wire, view } = await startedSlack({
      statusResult: { kind: "waiting" },
    });
    await advance(10_000);
    expect(statusSeconds(test)).toEqual([5, 10]);
    expect(view().state.kind).toBe("waiting");

    wire.statusResult = DENIED;
    await advance(5_000);

    expect(view().state.kind).toBe("failed");
    await advance(60_000);
    expect(statusSeconds(test)).toEqual([5, 10, 15]);
  });

  it("keeps what an open attempt says over its own reads, lost ones too", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test, view } = await startedSlack({
      statusResult: { kind: "waiting" },
      statusFailures: ["lost"],
    });
    returnActions(view()).submit({ kind: "copy" });
    await advance(0);
    const said = view();
    expect(said.state).toEqual({ kind: "waiting", copied: true });

    await advance(10_000);

    expect(statusSeconds(test)).toEqual([5, 10]);
    expect(view()).toBe(said);
  });

  it("restores one exact sign-in scoped attempt and never starts it again", async () => {
    const test = harness({ statusResult: { kind: "waiting" } });
    test.store.records.set(ATTEMPT_ID, slackRecord(ATTEMPT_ID, expiry()));

    const { restoreConnectorReturns } =
      await import("../connector-return-broker");
    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(test.requests.map(({ path }) => path.split("/").at(-1))).toEqual([
      "status",
    ]);
    expect(returnView(key)?.state).toEqual({ kind: "waiting", copied: false });
  });

  describe("two stored attempts for one connector", () => {
    const SECOND_ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";
    const RECEIPT = "E".repeat(43);

    function storeBoth(test: Harness): void {
      for (const attemptId of [ATTEMPT_ID, SECOND_ATTEMPT_ID]) {
        test.store.records.set(attemptId, slackRecord(attemptId, expiry()));
      }
    }

    function statusAttempts(test: Harness) {
      return test.requests
        .filter(({ path }) => path.endsWith("/status"))
        .map(({ path }) => path.split("/").at(-2));
    }

    it("restores the later attempt over an earlier one whose return was refused, and delivers its receipt to it", async () => {
      const test = harness({
        statusResults: new Map([
          [
            ATTEMPT_ID,
            { kind: "refused", code: "connector_access_denied", reason: null },
          ],
        ]),
        otherAttemptIds: [SECOND_ATTEMPT_ID],
      });
      storeBoth(test);

      await restoreConnectorReturns(test.runtime, test.press.cloud);

      expect(statusAttempts(test)).toEqual([ATTEMPT_ID, SECOND_ATTEMPT_ID]);
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
      expect(returnView(key)?.state.kind).toBe("waiting");
      expect(
        deliverConnectorReturn({
          attemptId: SECOND_ATTEMPT_ID,
          receipt: RECEIPT,
        }),
      ).toBe(true);
      await waitForBroker(() =>
        expect(returnView(key)).toMatchObject({
          state: { kind: "pending" },
          busy: false,
        }),
      );
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
      expect(
        test.requests.filter(({ path }) =>
          path.endsWith(`/${SECOND_ATTEMPT_ID}/redeem`),
        ),
      ).toHaveLength(1);
    });

    it("gives the later attempt the row while the earlier one only rereads for its refusal", async () => {
      const gate = Promise.withResolvers<void>();
      const test = harness({
        statusResults: new Map([
          [
            ATTEMPT_ID,
            { kind: "refused", code: "revision_conflict", reason: null },
          ],
        ]),
        otherAttemptIds: [SECOND_ATTEMPT_ID],
        rereadGate: gate.promise,
      });
      storeBoth(test);

      await restoreConnectorReturns(test.runtime, test.press.cloud);

      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
      const waiting = returnView(key);
      expect(waiting?.state.kind).toBe("waiting");

      gate.resolve();
      // A status read of the later attempt outlasts what follows the earlier one's reread.
      refreshConnectorReturns();
      await waitForBroker(() =>
        expect(statusAttempts(test)).toEqual([
          ATTEMPT_ID,
          SECOND_ATTEMPT_ID,
          SECOND_ATTEMPT_ID,
        ]),
      );
      await waitForBroker(() =>
        expect(test.runtime.client.isMutating()).toBe(0),
      );
      expect(returnView(key)).toMatchObject({
        state: { kind: "waiting" },
        line: null,
      });
      expect(ownedAttempts()).toEqual([SECOND_ATTEMPT_ID, ATTEMPT_ID]);
    });

    it("lets only the later attempt's Try again start one when both have ended", async () => {
      const cancelled = { kind: "cancelled" };
      const test = harness({
        statusResults: new Map([
          [ATTEMPT_ID, cancelled],
          [SECOND_ATTEMPT_ID, cancelled],
        ]),
        otherAttemptIds: [SECOND_ATTEMPT_ID],
      });
      storeBoth(test);
      await restoreConnectorReturns(test.runtime, test.press.cloud);
      await settled(test);
      expect(returnView(key)).toBeNull();

      deliverConnectorReturn({ attemptId: ATTEMPT_ID, receipt: null });
      // A new attempt takes the key at once, before it sends anything.
      expect(returnView(key)).toBeNull();

      deliverConnectorReturn({ attemptId: SECOND_ATTEMPT_ID, receipt: null });
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("waiting"),
      );
      await settled(test);
      expect(sentTo(test, "/start")).toHaveLength(1);
    });

    it("keeps an active earlier attempt as the one owner and never reads the later one", async () => {
      const test = harness({ otherAttemptIds: [SECOND_ATTEMPT_ID] });
      storeBoth(test);

      await restoreConnectorReturns(test.runtime, test.press.cloud);

      expect(statusAttempts(test)).toEqual([ATTEMPT_ID]);
      expect(ownedAttempts()).toEqual([ATTEMPT_ID]);
      expect(returnView(key)?.state.kind).toBe("waiting");
      expect(
        deliverConnectorReturn({
          attemptId: SECOND_ATTEMPT_ID,
          receipt: RECEIPT,
        }),
      ).toBe(false);
    });
  });

  it("redeems one matching native receipt once and rejects an unmatched delivery without a request", async () => {
    let releaseRedeem: (() => void) | undefined;
    const redemptionGate = new Promise<void>((resolve) => {
      releaseRedeem = resolve;
    });
    const test = harness({ redemptionGate });
    await beginConnector(test.press, test.runtime);
    const attempt = [...test.store.records.values()].at(0);
    if (attempt === undefined) throw new Error("attempt was not saved");
    const receipt = "A".repeat(43);

    expect(deliverConnectorReturn({ attemptId: ATTEMPT_ID, receipt })).toBe(
      false,
    );
    expect(
      deliverConnectorReturn({ attemptId: attempt.attemptId, receipt }),
    ).toBe(true);
    await waitForBroker(() =>
      expect(
        test.requests.filter(({ path }) => path.endsWith("/redeem")),
      ).toHaveLength(1),
    );
    expect(
      deliverConnectorReturn({ attemptId: attempt.attemptId, receipt }),
    ).toBe(true);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/redeem")),
    ).toHaveLength(1);
    releaseRedeem?.();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("pending"),
    );
  });

  it("rotates copied launch links and stops after the fifth relaunch", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);

    for (let copy = 1; copy <= 5; copy += 1) {
      const view = returnView(key);
      if (view === null) throw new Error("return attempt disappeared");
      returnActions(view).submit({ kind: "copy" });
      await waitForBroker(() =>
        expect(
          test.writes.filter((item) => item.startsWith("copy:")).length,
        ).toBe(copy),
      );
    }
    const finalView = returnView(key);
    if (finalView === null) throw new Error("return attempt disappeared");
    expect(finalView.copyLimit).toBe(true);
    const before = test.requests.filter(({ path }) =>
      path.endsWith("/relaunch"),
    ).length;
    // The limit is checked before anything starts: the press stays idle.
    returnActions(finalView).submit({ kind: "copy" });
    expect(returnView(key)?.busy).toBe(false);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/relaunch")),
    ).toHaveLength(before);
  });

  it("freezes the custom server revision in the tools selection", async () => {
    const test = harness({
      customServer: {
        serverId: "33333333-3333-4333-8333-333333333333",
        url: "https://mcp.example.test/mcp",
        updatedAt: Date.parse("2026-12-19T00:00:00.000Z"),
      },
    });
    const press: ConnectorPress = {
      ...test.press,
      name: "Custom MCP",
      target: {
        kind: "custom",
        serverId: "33333333-3333-4333-8333-333333333333",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
    };
    await beginConnector(press, test.runtime);
    const attempt = [...test.store.records.values()].at(0);
    expect(attempt?.provider).toBe("mcp");
    expect(attempt?.selection).toMatchObject({
      catalogueId: null,
      part: "tools",
      serverId: "33333333-3333-4333-8333-333333333333",
      actionSnapshot: {
        tools: {
          serverId: "33333333-3333-4333-8333-333333333333",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
    });
  });

  it("refuses a custom server whose fresh read omits its revision, before capabilities or any start", async () => {
    const serverId = "33333333-3333-4333-8333-333333333333";
    const test = harness({
      customServer: {
        serverId,
        url: "https://mcp.example.test/mcp",
        updatedAt: undefined,
      },
    });
    const refused = vi.fn();

    await beginConnector(
      {
        ...test.press,
        name: "Custom MCP",
        refused,
        target: {
          kind: "custom",
          serverId,
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
      test.runtime,
    );

    expect(refused).toHaveBeenCalledWith(
      "revision_conflict",
      null,
      expect.anything(),
    );
    expect(returnView(connectorKey(ENVIRONMENT_ID, null, serverId))?.line).toBe(
      "This connector changed. Try again.",
    );
    expect(
      test.requests.filter(({ path }) =>
        /\/(capabilities|prepare|start)$/u.test(path),
      ),
    ).toEqual([]);
    expect(test.store.records.size).toBe(0);
  });

  it("fails closed on an older capability endpoint without starting a legacy connector", async () => {
    const test = harness({
      capabilityStatus: 404,
      capabilityBody: { code: "not_found" },
    });
    await beginConnector(test.press, test.runtime);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(0);
    expect(returnView(key)?.state.kind).toBe("failed");
    expect(returnView(key)?.line).toBe(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    );
  });

  it("keeps an explicit capability authorization refusal distinct", async () => {
    const test = harness({
      capabilityStatus: 403,
      capabilityBody: {
        statusCode: 403,
        error: "forbidden",
        code: "environment_action_forbidden",
      },
    });
    await beginConnector(test.press, test.runtime);
    expect(returnView(key)?.line).toBe(
      "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.",
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
  });

  it("preserves the named app-update refusal from capability negotiation", async () => {
    const test = harness({
      capabilityStatus: 409,
      capabilityBody: {
        statusCode: 409,
        error: "update",
        code: "connector_app_update_required",
      },
    });
    await beginConnector(test.press, test.runtime);
    expect(returnView(key)?.line).toBe("Update Traycer to connect Slack.");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
  });

  it.each([
    [
      "teams",
      "delegated_grant",
      "Microsoft no longer allows this connection. Ask a Microsoft 365 admin to approve it again.",
    ],
    [
      "teams",
      "client_not_in_directory",
      "Traycer’s app is missing from your Microsoft organization. Ask a Microsoft 365 admin to approve it again.",
    ],
    [
      "teams",
      "graph_access",
      "Microsoft Teams denied access to the team. Ask a Microsoft 365 admin to review Traycer’s access, then reconnect.",
    ],
    [
      "teams",
      "team_tenant",
      "The team belongs to a different Microsoft organization. Sign in with an admin account for that organization and try again.",
    ],
    ["teams", "another_reason", "Couldn't connect. Try again."],
    ["teams", null, "Couldn't connect. Try again."],
    ["slack", "graph_access", "Couldn't connect. Try again."],
  ])(
    "says what to do when %s changed its approval because of %s",
    async (catalogueId, reason, line) => {
      const test = harness({
        row: { ...row, catalogueId },
        capabilities: { ...DEFAULT_CAPABILITIES, providers: [catalogueId] },
        redeemResult: {
          kind: "refused",
          code: "connector_consent_changed",
          reason,
        },
      });
      await beginConnector(test.press, test.runtime);
      const attemptId = ownedAttempts().at(0) ?? "";
      deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) });
      await waitForBroker(() =>
        expect(
          returnView(connectorKey(ENVIRONMENT_ID, catalogueId, null)),
        ).toMatchObject({ state: { kind: "failed" }, line }),
      );
    },
  );

  it("keeps the fixed-client token fallback when the capability omits the catalogue entry", async () => {
    // Asana is a fixed client that is still on the generic path; GitHub's tools
    // are managed by its own link and never take this route.
    const fixedToolsRow: EnvironmentConnectorSummary = {
      catalogueId: "asana",
      tools: { status: "disconnected", serverId: SERVER_ID },
      events: null,
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: "2026-12-19T00:00:00.000Z" },
        install: null,
      },
    };
    const test = harness({
      row: fixedToolsRow,
      capabilities: {
        version: 1,
        providers: ["mcp"],
        fixedMcpCatalogueIds: [],
      },
    });
    await beginConnector({ ...test.press, name: "Asana" }, test.runtime);
    expect(returnView(connectorKey(ENVIRONMENT_ID, "asana", null))?.line).toBe(
      "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.",
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
  });

  it("uses the combined Slack selection when tools and events are both offered", async () => {
    const combinedRow: EnvironmentConnectorSummary = {
      ...row,
      tools: {
        status: "disconnected",
        serverId: SERVER_ID,
      },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: "2026-12-19T00:00:00.000Z" },
        install: null,
      },
    };
    const test = harness({ row: combinedRow });
    await beginConnector(test.press, test.runtime);
    expect([...test.store.records.values()].at(0)?.selection).toMatchObject({
      catalogueId: "slack",
      part: "combined",
      serverId: null,
      offer: { tools: "disconnected", events: "disconnected" },
    });
  });

  it("creates first-time Linear tools with the absence fence and selects only the freshly listed same server", async () => {
    const linear: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: null },
      events: null,
      actionSnapshot: { tools: null, install: null },
    };
    const createdServerId = "66666666-6666-4666-8666-666666666666";
    const fresh: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: createdServerId },
      events: null,
      actionSnapshot: {
        tools: {
          serverId: createdServerId,
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
        install: null,
      },
    };
    const test = harness({
      row: linear,
      readbackRow: fresh,
      capabilities: {
        version: 1,
        providers: ["mcp"],
        fixedMcpCatalogueIds: [],
      },
      createdServerId,
      mcpServerName: "linear",
    });
    await beginConnector({ ...test.press, name: "Linear" }, test.runtime);
    const create = test.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/mcp-servers"),
    );
    expect(create?.body).toMatchObject({
      name: "linear-2",
      catalogueId: "linear",
      actionSnapshot: { tools: null, install: null },
    });
    expect([...test.store.records.values()].at(0)?.selection).toMatchObject({
      catalogueId: "linear",
      part: "tools",
      serverId: createdServerId,
      actionSnapshot: fresh.actionSnapshot,
    });
  });

  it("does not prepare Linear when the fresh service row moved to another server after create", async () => {
    const linear: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: null },
      events: null,
      actionSnapshot: { tools: null, install: null },
    };
    const moved: EnvironmentConnectorSummary = {
      catalogueId: "linear",
      tools: {
        status: "disconnected",
        serverId: "77777777-7777-4777-8777-777777777777",
      },
      events: null,
      actionSnapshot: {
        tools: {
          serverId: "77777777-7777-4777-8777-777777777777",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
        install: null,
      },
    };
    const test = harness({
      row: linear,
      readbackRow: moved,
      capabilities: {
        version: 1,
        providers: ["mcp"],
        fixedMcpCatalogueIds: [],
      },
      createdServerId: SERVER_ID,
    });
    await beginConnector({ ...test.press, name: "Linear" }, test.runtime);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toHaveLength(0);
    expect(
      returnView(connectorKey(ENVIRONMENT_ID, "linear", null))?.line,
    ).toContain("changed");
  });

  it("accepts a committed result only after the same install generation reads back at an equal or newer revision", async () => {
    const installKey = "77777777-7777-4777-8777-777777777777";
    const ownershipGeneration = "88888888-8888-4888-8888-888888888888";
    const readback: EnvironmentConnectorSummary = {
      catalogueId: "slack",
      tools: null,
      events: {
        status: "connected",
        installs: [
          {
            id: installKey,
            environmentId: ENVIRONMENT_ID,
            provider: "slack",
            vendorAccountId: null,
            vendorAccountLabel: "Northstar",
            botAddress: null,
            status: "connected",
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: null,
        install: { installKey, ownershipGeneration, credentialRevision: 4 },
      },
    };
    const test = harness({
      readbackRow: readback,
      startResult: {
        kind: "connected",
        actionSnapshot: {
          tools: null,
          install: { installKey, ownershipGeneration, credentialRevision: 3 },
        },
        githubLink: null,
      },
    });
    await beginConnector(test.press, test.runtime);
    expect(test.writes).toContain("refresh:true");
    expect(returnView(key)).toBeNull();
  });

  it("stops manual entry when Authn reports the code limit", async () => {
    const test = harness({
      previewError: {
        statusCode: 429,
        code: "connector_return_limited",
        reason: "code_exhausted",
      },
    });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "ABCD-EFGH" },
    });
    expect(
      await screen.findByText(CONNECTOR_LIST_COPY.tooManyCodes),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Return code")).toBeNull();
    // Nothing is left to type into: the menu that holds the field is gone.
    expect(
      screen.queryByRole("button", { name: "Having trouble?" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Start again" })).toBeTruthy();
  });

  it("clears a wrong-code line during an incomplete edit and restores it for the same normalized code without another preview", async () => {
    const test = harness({
      previewError: {
        statusCode: 400,
        code: "connector_return_invalid",
        reason: "wrong_code",
      },
    });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(CONNECTOR_LIST_COPY.wrongCode),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    expect(codeLine(input).textContent).toBe(CONNECTOR_LIST_COPY.codeWarning);
    fireEvent.change(input, { target: { value: "ABCD EFGH" } });
    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(CONNECTOR_LIST_COPY.wrongCode),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/preview")),
    ).toHaveLength(1);
  });

  it("keeps a transient preview error editable and retries after an edit", async () => {
    const test = harness({
      previewError: {
        statusCode: 503,
        code: "connector_return_unavailable",
        reason: "temporary",
      },
      previewErrorCount: 1,
    });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(
        "Connecting is temporarily unavailable. Try again in a few minutes.",
      ),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    expect(await screen.findByText("Slack · Northstar")).toBeTruthy();
    expect(
      test.requests.filter(({ path }) => path.endsWith("/preview")),
    ).toHaveLength(2);
  });

  it("does not apply a verified preview after the person edits the input while the request is held", async () => {
    let releasePreview: (() => void) | undefined;
    const previewGate = new Promise<void>((resolve) => {
      releasePreview = resolve;
    });
    const test = harness({ previewGate });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
    await waitForBroker(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/preview"))).toBe(
        true,
      ),
    );
    fireEvent.change(input, { target: { value: "ABCD-EF" } });
    releasePreview?.();
    await waitForBroker(() => expect(test.previewCompletions()).toBe(1));
    expect(screen.queryByText("Slack · Northstar")).toBeNull();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("offers Jira site choice from the app and binds the selection to its phase", async () => {
    const jiraRow: EnvironmentConnectorSummary = {
      catalogueId: "atlassian",
      tools: null,
      events: { status: "disconnected", installs: [] },
      actionSnapshot: { tools: null, install: null },
    };
    const test = harness({
      row: jiraRow,
      startResult: {
        kind: "choose-site",
        sites: [
          {
            cloudId: "cloud-1",
            name: "Example Jira",
            url: "https://example.atlassian.net",
          },
        ],
      },
    });
    const press = {
      ...test.press,
      name: "Atlassian",
      target: { kind: "service" as const, row: jiraRow },
    };
    await beginConnector(press, test.runtime);
    render(<ReturnPanel catalogueId="atlassian" />);
    expect(screen.getByText("Choose a Jira site")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Example Jira" }));
    await waitForBroker(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/choose"))).toBe(
        true,
      ),
    );
    expect(
      test.requests.find(({ path }) => path.endsWith("/choose"))?.body,
    ).toMatchObject({
      phaseId: PHASE_ID,
      choice: { kind: "jira", cloudId: "cloud-1" },
    });
  });

  it("cancels without opening the browser when the press lifetime ends before the authorization is opened", async () => {
    let lifetime = true;
    const test = harness({
      onStart: () => {
        lifetime = false;
      },
    });
    const refused = vi.fn();
    await beginConnector(
      { ...test.press, lifetime: () => lifetime, refused },
      test.runtime,
    );

    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
    expect(test.requests.some(({ path }) => path.endsWith("/cancel"))).toBe(
      true,
    );
    expect(refused).not.toHaveBeenCalled();
  });

  it("does not read or accept a return after the sign-in ends", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);
    const attempt = [...test.store.records.values()].at(0);
    if (attempt === undefined) throw new Error("attempt was not saved");
    test.live.value = false;
    refreshConnectorReturns();
    expect(
      deliverConnectorReturn({
        attemptId: attempt.attemptId,
        receipt: "A".repeat(43),
      }),
    ).toBe(false);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/status")),
    ).toHaveLength(0);
    retireSignedOutConnections();
    expect(returnView(key)).toBeNull();
  });

  it("leaves no stale failure or owner when the browser opener rejects after ownership is lost", async () => {
    const test = harness({});
    const opening = Promise.withResolvers<boolean>();
    const asked = Promise.withResolvers<void>();
    const refused = vi.fn();
    const begun = beginConnector(
      { ...test.press, refused },
      {
        ...test.runtime,
        openLaunch: () => {
          asked.resolve();
          return opening.promise;
        },
      },
    );
    await asked.promise;
    test.live.value = false;
    retireSignedOutConnections();
    opening.reject(new Error("browser failed"));
    await begun;

    expect(returnView(key)).toBeNull();
    expect(ownedAttempts()).toEqual([]);
    expect(refused).not.toHaveBeenCalled();
    expect(test.writes).toEqual([]);
  });

  it("adopts a moved phase from a status read without cancelling the attempt", async () => {
    const movedPhase = "55555555-5555-4555-8555-555555555555";
    const test = harness({ statusPhaseId: movedPhase });
    await beginConnector(test.press, test.runtime);
    refreshConnectorReturns();

    await waitForBroker(() =>
      expect([...test.store.records.values()].at(0)?.phaseId).toBe(movedPhase),
    );
    expect(returnView(key)?.state).toEqual({ kind: "waiting", copied: false });
    expect(test.requests.some(({ path }) => path.endsWith("/cancel"))).toBe(
      false,
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("refuses a committed result whose install identity differs from the readback", async () => {
    const committedInstall = "77777777-7777-4777-8777-777777777777";
    const readInstall = "99999999-9999-4999-8999-999999999999";
    const test = harness({
      readbackRow: installRow(readInstall, 5),
      startResult: {
        kind: "connected",
        actionSnapshot: installRow(committedInstall, 3).actionSnapshot,
        githubLink: null,
      },
    });
    await beginConnector(test.press, test.runtime);

    expect(returnView(key)?.state.kind).toBe("failed");
    expect(returnView(key)?.line).toBe("This connector changed. Try again.");
    expect(test.writes).not.toContain("refresh:true");
    expect(test.writes).toContain("refresh:false");
  });

  it("continues from a committed tools part to the events part from the fresh row", async () => {
    const offeredAt = "2026-12-19T00:00:00.000Z";
    const committedAt = "2026-12-19T00:05:00.000Z";
    const jira = (
      tools: "disconnected" | "connected",
      updatedAt: string,
    ): EnvironmentConnectorSummary => ({
      catalogueId: "atlassian",
      tools: { status: tools, serverId: SERVER_ID },
      events: { status: "disconnected", installs: [] },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt },
        install: null,
      },
    });
    const committed = jira("connected", committedAt).actionSnapshot;
    const test = harness({
      row: jira("disconnected", offeredAt),
      readbackRow: jira("connected", committedAt),
      capabilities: {
        version: 1,
        providers: ["mcp", "jira"],
        fixedMcpCatalogueIds: [],
      },
      connectedServer: {
        serverId: SERVER_ID,
        updatedAt: Date.parse(committedAt),
      },
      statusResult: {
        kind: "connected",
        actionSnapshot: committed,
        githubLink: null,
      },
    });
    await beginConnector(
      {
        ...test.press,
        name: "Atlassian",
        target: { kind: "service", row: jira("disconnected", offeredAt) },
      },
      test.runtime,
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/jira/prepare")),
    ).toHaveLength(0);

    // The tools attempt's own id: a fresh one, not the restore fixture's.
    const toolsAttempt = [...test.store.records.values()].at(0);
    if (toolsAttempt === undefined) throw new Error("attempt was not saved");
    expect(toolsAttempt.attemptId).not.toBe(ATTEMPT_ID);
    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
      ]),
    );
    const steps = test.requests
      .map(({ path }) => path.split("/").slice(-2).join("/"))
      .filter(
        (step) =>
          /^(mcp|jira)\/(prepare|start)$/u.test(step) ||
          step.endsWith("/status"),
      );
    expect(steps).toEqual([
      "mcp/prepare",
      "mcp/start",
      `${toolsAttempt.attemptId}/status`,
      "jira/prepare",
      "jira/start",
    ]);
    const prepares = test.requests.filter(({ path }) =>
      path.endsWith("/prepare"),
    );
    const toolsPrepare = prepares.at(0);
    const eventsPrepare = prepares.at(1);
    expect(toolsPrepare?.body).toMatchObject({
      purpose: "tools",
      selection: { part: "tools", serverId: SERVER_ID },
    });
    expect(toolsPrepare?.body).not.toHaveProperty("selection.continueTo");
    expect(eventsPrepare?.body).toMatchObject({
      purpose: "install",
      selection: {
        catalogueId: "atlassian",
        part: "events",
        serverId: null,
        offer: { tools: "connected", events: "disconnected" },
        actionSnapshot: committed,
      },
    });
  });

  describe("both approvals in one browser trip", () => {
    const NEXT_ID = "66666666-6666-4666-8666-666666666666";
    const RECEIPT_PROOF = "A".repeat(43);
    const offeredAt = "2026-12-23T00:00:00.000Z";
    const committedAt = "2026-12-23T00:05:00.000Z";
    const jiraKey = connectorKey(ENVIRONMENT_ID, "atlassian", null);
    const install = {
      installKey: "99999999-9999-4999-8999-999999999999",
      ownershipGeneration: "88888888-8888-4888-8888-888888888888",
      credentialRevision: 1,
    };
    const offered: EnvironmentConnectorSummary = {
      catalogueId: "atlassian",
      tools: { status: "disconnected", serverId: SERVER_ID },
      events: { status: "disconnected", installs: [] },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: offeredAt },
        install: null,
      },
    };
    const toolsOnly: EnvironmentConnectorSummary = {
      ...offered,
      tools: { status: "connected", serverId: SERVER_ID },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: committedAt },
        install: null,
      },
    };
    const eventsRow = (
      base: EnvironmentConnectorSummary,
      status: "connected" | "awaiting_approval",
    ): EnvironmentConnectorSummary => ({
      ...base,
      events: {
        status,
        installs: [
          {
            id: install.installKey,
            environmentId: ENVIRONMENT_ID,
            provider: "jira",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status,
            statusReason: null,
          },
        ],
      },
      actionSnapshot: { ...base.actionSnapshot, install },
    });
    const complete = eventsRow(toolsOnly, "connected");
    const toolsConnected = {
      kind: "connected",
      actionSnapshot: toolsOnly.actionSnapshot,
      githubLink: null,
    };
    const next = {
      attemptId: NEXT_ID,
      provider: "jira",
      selection: {
        catalogueId: "atlassian",
        part: "events",
        serverId: null,
        offer: { tools: "connected", events: "awaiting_approval" },
        actionSnapshot: toolsOnly.actionSnapshot,
      },
    };

    function trip(
      options: {
        readonly readbackRow: EnvironmentConnectorSummary;
        readonly second: Promise<unknown> | null;
      },
      overrides: Partial<HarnessOptions>,
    ): Harness {
      const { readbackRow, second } = options;
      return harness({
        row: offered,
        readbackRow,
        capabilities: {
          version: 1,
          providers: ["mcp", "jira"],
          fixedMcpCatalogueIds: [],
          continuesToEvents: true,
        },
        connectedServer: {
          serverId: SERVER_ID,
          updatedAt: Date.parse(committedAt),
        },
        otherAttemptIds: [NEXT_ID],
        redeemResult: second ? { ...toolsConnected, next } : toolsConnected,
        redeemResults: new Map(second ? [[NEXT_ID, second]] : []),
        ...overrides,
      });
    }

    async function returnFromBrowser(
      test: Harness,
      refused: ConnectorPress["refused"],
    ): Promise<ConnectorAttemptRecord> {
      await beginConnector(
        { ...test.press, name: "Jira", refused },
        test.runtime,
      );
      const first = [...test.store.records.values()].at(0);
      if (first === undefined) throw new Error("attempt was not saved");
      deliverConnectorReturn({
        attemptId: first.attemptId,
        receipt: RECEIPT_PROOF,
      });
      return first;
    }

    function redemptions(test: Harness) {
      return test.requests
        .filter(({ path }) => path.endsWith("/redeem"))
        .map(({ path, body }) => ({ id: path.split("/").at(-2), body }));
    }

    it("claims the second approval with the first one's verifier and opens the browser once", async () => {
      const test = trip(
        {
          readbackRow: complete,
          second: Promise.resolve({
            kind: "connected",
            actionSnapshot: complete.actionSnapshot,
            githubLink: null,
          }),
        },
        {},
      );
      const refused = vi.fn();
      const first = await returnFromBrowser(test, refused);
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(
        test.requests.find(({ path }) => path.endsWith("/prepare"))?.body,
      ).toHaveProperty("selection.continueTo", "events");
      // An older app must still read its saved list after a rollback.
      expect(first.selection).not.toHaveProperty("continueTo");
      expect(redemptions(test)).toEqual([
        {
          id: first.attemptId,
          body: {
            verifier: first.verifier,
            proof: { kind: "receipt", receipt: RECEIPT_PROOF },
          },
        },
        {
          id: NEXT_ID,
          body: {
            verifier: first.verifier,
            proof: { kind: "receipt", receipt: RECEIPT_PROOF },
          },
        },
      ]);
      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
        "refresh:true",
      ]);
      expect(test.requests.some(({ path }) => /jira\//u.test(path))).toBe(
        false,
      );
      expect(refused).not.toHaveBeenCalled();
      await waitForBroker(() => expect(test.store.records.size).toBe(0));
    });

    it("keeps the tools and opens nothing more when the second approval did not come back", async () => {
      const test = trip({ readbackRow: toolsOnly, second: null }, {});
      const refused = vi.fn();
      await returnFromBrowser(test, refused);
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(redemptions(test)).toHaveLength(1);
      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
      ]);
      expect(
        test.requests.filter(({ path }) => path.endsWith("/prepare")),
      ).toHaveLength(1);
      expect(refused).not.toHaveBeenCalled();
    });

    it("shows the tools as connected before it reports a refused second approval", async () => {
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({
            kind: "refused",
            code: "connector_access_denied",
            reason: null,
          }),
        },
        {},
      );
      const refused = vi.fn();
      await returnFromBrowser(test, refused);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("failed"),
      );

      expect(test.writes).toEqual([
        `open:${LAUNCH_NONCE}`,
        "refresh:false",
        "hand-over",
        "refresh:true",
        "refresh:false",
      ]);
      expect(refused).toHaveBeenCalledTimes(1);
    });

    it("offers the Jira site choice of the second approval", async () => {
      const sites = [
        {
          cloudId: "cloud-1",
          name: "Example Jira",
          url: "https://example.atlassian.net",
        },
      ];
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({ kind: "choose-site", sites }),
        },
        {},
      );
      await returnFromBrowser(test, () => undefined);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state).toEqual({ kind: "sites", sites }),
      );
      expect(ownedAttempts()).toEqual([NEXT_ID]);
    });

    it("starts the events itself when the tools connected without a browser", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: null },
        { startResults: new Map([["mcp", toolsConnected]]) },
      );
      await beginConnector(test.press, test.runtime);

      expect(
        test.requests
          .filter(({ path }) => path.endsWith("/start"))
          .map(({ path }) => path.split("/").at(-2)),
      ).toEqual(["mcp", "jira"]);
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual([
        `open:${LAUNCH_NONCE}`,
      ]);
      expect(returnView(jiraKey)?.state.kind).toBe("waiting");
    });

    it("keeps the Jira first-connect marker on the adopted approval across restart so a fresh connection ends it", async () => {
      const active = watchServiceReads();
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({ kind: "waiting" }),
        },
        {},
      );
      await returnFromBrowser(test, () => undefined);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("waiting"),
      );
      await waitForBroker(() =>
        expect(test.store.records.has(NEXT_ID)).toBe(true),
      );
      const adopted = test.store.records.get(NEXT_ID);
      if (adopted === undefined)
        throw new Error("The second Jira approval was not saved");
      expect(firstConnectMarker(adopted, test.runtime.scope).matches()).toBe(
        true,
      );

      test.live.value = false;
      retireSignedOutConnections();
      const restarted = trip(
        { readbackRow: complete, second: null },
        { statusResult: { kind: "waiting" } },
      );
      restarted.store.records.set(NEXT_ID, adopted);
      await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("waiting"),
      );
      expect(active.size).toBe(1);

      for (const listener of active)
        listener(restarted.runtime.client, ENVIRONMENT_ID, VIEWER_ID, {
          connectors: [complete],
        });
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());
    });

    it.each([
      { providers: ["mcp", "jira"], asking: offered, asks: true },
      {
        providers: ["mcp", "jira"],
        asking: eventsRow(offered, "awaiting_approval"),
        asks: true,
      },
      { providers: ["mcp"], asking: offered, asks: false },
    ])(
      "asks for the second approval ($asks) with $providers and events $asking.events.status",
      async ({ providers, asking, asks }) => {
        const test = trip(
          { readbackRow: toolsOnly, second: null },
          {
            row: asking,
            capabilities: {
              version: 1,
              providers,
              fixedMcpCatalogueIds: [],
              continuesToEvents: true,
            },
          },
        );
        await beginConnector(test.press, test.runtime);

        const prepared = test.requests.find(({ path }) =>
          path.endsWith("/prepare"),
        );
        expect(JSON.stringify(prepared?.body).includes("continueTo")).toBe(
          asks,
        );
      },
    );

    it("asks an older server once more without the second approval", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: null },
        { refusesContinueTo: true },
      );
      await returnFromBrowser(test, () => undefined);
      // Two trips, as before: the events attempt opens the browser itself.
      await waitForBroker(() =>
        expect(
          test.writes.filter((write) => write.startsWith("open:")),
        ).toHaveLength(2),
      );
      const prepares = test.requests.filter(({ path }) =>
        path.endsWith("/prepare"),
      );
      expect(
        prepares.map(({ path, body }) => [
          path.split("/").at(-2),
          JSON.stringify(body).includes("continueTo"),
        ]),
      ).toEqual([
        ["mcp", true],
        ["mcp", false],
        ["jira", false],
      ]);
    });

    it("previews and claims the second approval with the typed code, naming its workspace", async () => {
      const preview = Promise.withResolvers<void>();
      const test = trip(
        { readbackRow: toolsOnly, second: new Promise<never>(() => undefined) },
        { previewGate: preview.promise },
      );
      await beginConnector({ ...test.press, name: "Jira" }, test.runtime);
      render(<ReturnPanel catalogueId="atlassian" />);
      const waiting = returnView(jiraKey);
      if (waiting === null) throw new Error("the attempt has no view");
      act(() =>
        returnActions(waiting).submit({ kind: "code", code: "ABCDEFGH" }),
      );
      await waitFor(() =>
        expect(
          test.requests.some(({ path }) =>
            path.endsWith(`/${NEXT_ID}/preview`),
          ),
        ).toBe(true),
      );
      // A copied link would start a new phase and drop the claim.
      // Nothing on the card offers a copy while the claim is held; the broker must still refuse one.
      act(() => returnActions(waiting).submit({ kind: "copy" }));
      preview.resolve();

      await waitForBroker(() => expect(redemptions(test)).toHaveLength(2));
      expect(returnView(jiraKey)?.workspace).toBe("Northstar");
      const steps = test.requests
        .map(({ path }) => path.split("/").slice(-2))
        .filter(([id]) => id === NEXT_ID)
        .map(([, step]) => step);
      expect(steps.indexOf("preview")).toBeGreaterThan(-1);
      expect(steps.indexOf("preview")).toBeLessThan(steps.indexOf("redeem"));
      expect(redemptions(test).at(1)).toMatchObject({
        id: NEXT_ID,
        body: { proof: { kind: "code", code: "ABCDEFGH", phaseId: PHASE_ID } },
      });
    });

    it("carries on from a status read when the first claim lost its answer", async () => {
      const test = trip(
        {
          readbackRow: complete,
          second: Promise.resolve({
            kind: "connected",
            actionSnapshot: complete.actionSnapshot,
            githubLink: null,
          }),
        },
        {
          lostRedeem: true,
          statusResult: { ...toolsConnected, next },
          statusResults: new Map([[NEXT_ID, { kind: "waiting" }]]),
        },
      );
      const first = await returnFromBrowser(test, () => undefined);
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(redemptions(test).map(({ id }) => id)).toEqual([
        first.attemptId,
        NEXT_ID,
      ]);
    });

    it("does not claim the second approval once the person cancels, even if the cancel is lost", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: new Promise<never>(() => undefined) },
        {},
      );
      const { cloud } = test.press;
      const cancelling: EnvironmentCloud = {
        ...cloud,
        transport: (request) => {
          const { pathname } = new URL(request.url);
          // The cancel of the second attempt finds no route, so its answer is lost.
          if (pathname.endsWith(`/${NEXT_ID}/status`)) {
            const view = returnView(jiraKey);
            if (view !== null) returnActions(view).cancel();
          }
          return cloud.transport(request);
        },
      };
      await beginConnector({ ...test.press, cloud: cancelling }, test.runtime);
      const first = [...test.store.records.values()].at(0);
      if (first === undefined) throw new Error("attempt was not saved");
      deliverConnectorReturn({
        attemptId: first.attemptId,
        receipt: RECEIPT_PROOF,
      });
      await waitForBroker(() =>
        expect(returnView(jiraKey)?.state.kind).toBe("cancel-retry"),
      );
      expect(redemptions(test).map(({ id }) => id)).toEqual([first.attemptId]);
    });

    it("does not claim the second approval when the first claim lands after a lost cancel", async () => {
      const statusResults = new Map<string, unknown>();
      const test = trip(
        { readbackRow: toolsOnly, second: new Promise<never>(() => undefined) },
        {
          cancelFails: true,
          redemptionGate: new Promise<never>(() => undefined),
          statusResults,
        },
      );
      await beginConnector({ ...test.press, name: "Jira" }, test.runtime);
      render(<ReturnPanel catalogueId="atlassian" />);
      const [first] = [...test.store.records.values()];
      act(() => {
        deliverConnectorReturn({
          attemptId: first.attemptId,
          receipt: RECEIPT_PROOF,
        });
      });
      await waitFor(() => expect(redemptions(test)).toHaveLength(1));

      // The card offers no Cancel while the first claim is out; the broker must still take one.
      const claiming = returnView(jiraKey);
      if (claiming === null) throw new Error("the attempt has no view");
      act(() => returnActions(claiming).cancel());
      await screen.findByRole("button", { name: "Cancel again" });
      statusResults.set(first.attemptId, { ...toolsConnected, next });
      act(() => refreshConnectorReturns());
      await waitFor(() => expect(returnView(jiraKey)).toBeNull());

      expect(test.requests.some(({ path }) => path.includes(NEXT_ID))).toBe(
        false,
      );
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual([
        `open:${LAUNCH_NONCE}`,
      ]);
    });

    it.each([
      {
        catalogueId: "linear",
        provider: "linear",
        name: "Linear",
        second: /^Finish connecting in your browser$/u,
      },
      {
        catalogueId: "atlassian",
        provider: "jira",
        name: "Jira",
        second:
          /^Finish connecting in your browser · One more approval in your browser/u,
      },
    ])(
      "says how $name's first and second page wait",
      async ({ catalogueId, provider, name, second }) => {
        // An older server: the second approval has a browser page of its own.
        const test = trip(
          { readbackRow: { ...toolsOnly, catalogueId }, second: null },
          {
            row: { ...offered, catalogueId },
            capabilities: {
              version: 1,
              providers: ["mcp", provider],
              fixedMcpCatalogueIds: [],
              continuesToEvents: true,
            },
            refusesContinueTo: true,
            startResults: new Map([
              [
                "linear",
                {
                  kind: "authorize",
                  url: "https://linear.app/oauth/authorize?client_id=1",
                  launchNonce: LAUNCH_NONCE,
                },
              ],
            ]),
          },
        );
        await beginConnector({ ...test.press, name }, test.runtime);
        render(<ReturnPanel catalogueId={catalogueId} />);
        const line = () => {
          const view = returnView(
            connectorKey(ENVIRONMENT_ID, catalogueId, null),
          );
          if (view === null) throw new Error("the attempt has no view");
          const phase = attemptPhase(view);
          if (phase === "failed") throw new Error("the attempt failed");
          return attemptStatus(
            view,
            phase,
            name,
            "Finish connecting in your browser",
          ).line;
        };
        expect(line()).toBe("Finish connecting in your browser");
        expect(screen.queryByText(/admin/iu)).toBeNull();

        const first = [...test.store.records.values()].at(0);
        if (first === undefined) throw new Error("attempt was not saved");
        act(() => {
          deliverConnectorReturn({
            attemptId: first.attemptId,
            receipt: RECEIPT_PROOF,
          });
        });

        await waitForBroker(() => expect(line()).toMatch(second));
        expect(
          test.writes.filter((write) => write.startsWith("open:")),
        ).toHaveLength(2);
        expect(screen.queryByText(/admin/iu)).toBeNull();
      },
    );

    it("claims the second approval once an automatic read names its phase, and never again by itself", async () => {
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: Promise.resolve({ kind: "pending" }),
        },
        { statusFailures: ["lost"] },
      );
      const firstId = await claimUndecided(
        test,
        { ...test.press, name: "Jira" },
        "atlassian",
      );
      expect(redemptions(test).map(({ id }) => id)).toEqual([firstId]);

      await advance(60_000);

      // The read at 6 s finds the second approval waiting again after its claim.
      expect(statusSeconds(test).slice(0, 4)).toEqual([0, 3, 6, 11]);
      expect(redemptions(test).map(({ id }) => id)).toEqual([firstId, NEXT_ID]);
      expect(redemptions(test)[1].body).toMatchObject({
        proof: { kind: "receipt", receipt: RECEIPT_PROOF },
      });
    });

    describe("when the second claim never reaches the server", () => {
      async function loseSecondClaim() {
        const lost = Promise.withResolvers<unknown>();
        const redeemResults = new Map([[NEXT_ID, lost.promise]]);
        const statusResults = new Map<string, unknown>();
        const test = trip(
          { readbackRow: complete, second: lost.promise },
          { redeemResults, statusResults },
        );
        const { attemptId } = await returnFromBrowser(test, () => undefined);
        await waitForBroker(() => expect(redemptions(test)).toHaveLength(2));
        const settle = async (kind: "waiting" | "pending") => {
          statusResults.set(NEXT_ID, { kind });
          lost.reject(new Error("The transport did not answer."));
          await waitForBroker(() =>
            expect(returnView(jiraKey)).toMatchObject({
              state: { kind },
              busy: false,
            }),
          );
          redeemResults.set(
            NEXT_ID,
            Promise.resolve({
              kind: "connected",
              actionSnapshot: complete.actionSnapshot,
              githubLink: null,
            }),
          );
        };
        const focus = async () => {
          const reads = () =>
            test.requests.filter(({ path }) => path.endsWith("/status")).length;
          const before = reads();
          await act(async () => {
            refreshConnectorReturns();
            await waitForBroker(() => expect(reads()).toBe(before + 1));
          });
          await waitForBroker(() =>
            expect(test.runtime.client.isMutating()).toBe(0),
          );
        };
        const reopenLink = () =>
          deliverConnectorReturn({ attemptId, receipt: RECEIPT_PROOF });
        return { attemptId, test, statusResults, settle, focus, reopenLink };
      }

      it("sends it again from the return link, and never by itself", async () => {
        const { attemptId, test, settle, focus, reopenLink } =
          await loseSecondClaim();
        await settle("waiting");
        await focus();
        expect(ownedAttempts()).toEqual([NEXT_ID, attemptId]);
        expect(redemptions(test)).toHaveLength(2);

        expect(reopenLink()).toBe(true);
        await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());
        const [, second, third, ...rest] = redemptions(test);
        expect(third).toEqual(second);
        expect(rest).toEqual([]);
      });

      it("sends it again from Refresh", async () => {
        const { test, statusResults, settle, focus } = await loseSecondClaim();
        await settle("pending");
        render(<ReturnPanel catalogueId="atlassian" />);
        await focus();
        expect(redemptions(test)).toHaveLength(2);

        statusResults.set(NEXT_ID, { kind: "waiting" });
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await waitFor(() => expect(returnView(jiraKey)).toBeNull());
        const [, second, third, ...rest] = redemptions(test);
        expect(third).toEqual(second);
        expect(rest).toEqual([]);
      });

      it("forgets it once the person cancels, even if the cancel is lost", async () => {
        const { test, settle, focus, reopenLink } = await loseSecondClaim();
        await settle("waiting");
        render(<ReturnPanel catalogueId="atlassian" />);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() =>
          expect(returnView(jiraKey)).toMatchObject({
            state: { kind: "cancel-retry" },
            busy: false,
          }),
        );
        await focus();

        expect(reopenLink()).toBe(false);
        expect(redemptions(test)).toHaveLength(2);
      });

      it("keeps both attempt IDs owned and absorbs the trip return link once a cancel succeeds", async () => {
        const { attemptId, test, statusResults, settle, reopenLink } =
          await loseSecondClaim();
        await settle("waiting");
        render(<ReturnPanel catalogueId="atlassian" />);
        statusResults.set(NEXT_ID, { kind: "cancelled" });

        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(returnView(jiraKey)).toBeNull());

        expect(ownedAttempts()).toEqual([NEXT_ID, attemptId]);
        expect(reopenLink()).toBe(true);
        expect(
          deliverConnectorReturn({
            attemptId: "99999999-9999-4999-8999-999999999999",
            receipt: RECEIPT_PROOF,
          }),
        ).toBe(false);
        expect(redemptions(test)).toHaveLength(2);
      });
    });

    it("leaves the second approval alone after a restart that lost the proof", async () => {
      const started = trip({ readbackRow: toolsOnly, second: null }, {});
      await beginConnector(started.press, started.runtime);
      const saved = structuredClone([...started.store.records.values()]);
      started.live.value = false;
      retireSignedOutConnections();

      const restarted = trip(
        { readbackRow: toolsOnly, second: null },
        {
          admittedRows: [toolsOnly],
          otherAttemptIds: saved.map(({ attemptId }) => attemptId),
          statusResult: { ...toolsConnected, next },
        },
      );
      for (const record of saved)
        restarted.store.records.set(record.attemptId, record);
      await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);

      expect(returnView(jiraKey)).toBeNull();
      expect(restarted.writes).toEqual(["hand-over", "refresh:true"]);
      expect(
        restarted.requests.some(({ path }) => path.includes(NEXT_ID)),
      ).toBe(false);
    });

    it.each([
      { outcome: "refused", readbackRow: toolsOnly, second: null },
      {
        outcome: "approved",
        readbackRow: complete,
        second: Promise.resolve({
          kind: "connected",
          actionSnapshot: complete.actionSnapshot,
          githubLink: null,
        }),
      },
    ])(
      "finishes a trip from its return link after a restart without opening the browser, the second approval $outcome",
      async ({ readbackRow, second }) => {
        const started = trip({ readbackRow: toolsOnly, second: null }, {});
        await beginConnector(started.press, started.runtime);
        const [record] = structuredClone([...started.store.records.values()]);
        started.live.value = false;
        retireSignedOutConnections();

        const restarted = trip(
          { readbackRow, second },
          {
            admittedRows: [readbackRow],
            otherAttemptIds: [record.attemptId, NEXT_ID],
          },
        );
        restarted.store.records.set(record.attemptId, record);
        await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);
        expect(returnView(jiraKey)?.state.kind).toBe("waiting");
        deliverConnectorReturn({
          attemptId: record.attemptId,
          receipt: RECEIPT_PROOF,
        });
        await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

        expect(redemptions(restarted).map(({ id }) => id)).toEqual(
          second ? [record.attemptId, NEXT_ID] : [record.attemptId],
        );
        expect(
          restarted.requests.filter(({ path }) => path.endsWith("/prepare")),
        ).toEqual([]);
        expect(
          restarted.writes.filter((write) => write.startsWith("open:")),
        ).toEqual([]);
      },
    );

    it("keeps the attempt and says where to finish when Copy link is refused", async () => {
      const test = trip(
        { readbackRow: toolsOnly, second: null },
        {
          relaunchAnswer: {
            status: 409,
            body: {
              statusCode: 409,
              code: "revision_conflict",
              error: "refused",
            },
          },
        },
      );
      await beginConnector(test.press, test.runtime);
      const attempts = ownedAttempts();
      const waiting = returnView(jiraKey);
      if (waiting === null) throw new Error("the attempt has no view");
      returnActions(waiting).submit({ kind: "copy" });
      await waitForBroker(() =>
        expect(returnView(jiraKey)).toMatchObject({
          state: { kind: "waiting" },
          busy: false,
          line: "Finish connecting in the browser where you started.",
        }),
      );
      expect(ownedAttempts()).toEqual(attempts);
    });

    it("keeps a receipt that arrives after the deadline the app last read", async () => {
      const test = trip(
        {
          readbackRow: complete,
          second: Promise.resolve({
            kind: "connected",
            actionSnapshot: complete.actionSnapshot,
            githubLink: null,
          }),
        },
        {},
      );
      await beginConnector(test.press, test.runtime);
      const first = [...test.store.records.values()].at(0);
      if (first === undefined) throw new Error("attempt was not saved");
      vi.useFakeTimers({ now: first.expiresAtMs + 1, toFake: ["Date"] });
      deliverConnectorReturn({
        attemptId: first.attemptId,
        receipt: RECEIPT_PROOF,
      });
      await waitForBroker(() => expect(returnView(jiraKey)).toBeNull());

      expect(redemptions(test).map(({ id }) => id)).toEqual([
        first.attemptId,
        NEXT_ID,
      ]);
    });

    it("restores the second approval as waiting after a restart that lost its claim", async () => {
      const test = trip(
        {
          readbackRow: toolsOnly,
          second: new Promise<never>(() => undefined),
        },
        {},
      );
      await returnFromBrowser(test, () => undefined);
      await waitForBroker(() => expect(redemptions(test)).toHaveLength(2));
      expect([...test.store.records.keys()]).toEqual([NEXT_ID]);
      const saved = structuredClone([...test.store.records.values()]);
      expect(JSON.stringify(saved)).not.toContain(RECEIPT_PROOF);

      test.live.value = false;
      retireSignedOutConnections();
      const restarted = trip({ readbackRow: toolsOnly, second: null }, {});
      for (const record of saved)
        restarted.store.records.set(record.attemptId, record);
      await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);

      expect(
        restarted.requests.map(({ path }) =>
          path.split("/").slice(-2).join("/"),
        ),
      ).toEqual([`${NEXT_ID}/status`]);
      expect(ownedAttempts()).toEqual([NEXT_ID]);
      expect(returnView(jiraKey)?.state.kind).toBe("waiting");
    });
  });

  it("previews only the latest manual code and enables Connect after its verified workspace readback", async () => {
    const movedPhase = "55555555-5555-4555-8555-555555555555";
    const test = harness({ statusPhaseId: movedPhase });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);

    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd efgh" },
    });
    expect(await screen.findByText("Slack · Northstar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );
    const saved = [...test.store.records.values()].at(0);
    if (saved === undefined) throw new Error("attempt was not saved");
    // One lookup serves both spellings of the code; it carries the saved
    // verifier and the phase the status read observed.
    const previews = test.requests.filter(({ path }) =>
      path.endsWith("/preview"),
    );
    expect(previews.map(({ body }) => body)).toEqual([
      { verifier: saved.verifier, phaseId: movedPhase, code: "ABCDEFGH" },
    ]);
    expect(saved.phaseId).toBe(movedPhase);

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitForBroker(() =>
      expect(test.requests.some(({ path }) => path.endsWith("/redeem"))).toBe(
        true,
      ),
    );
    expect(
      test.requests
        .filter(({ path }) => path.endsWith("/redeem"))
        .map(({ body }) => body),
    ).toEqual([
      {
        verifier: saved.verifier,
        proof: { kind: "code", code: "ABCDEFGH", phaseId: movedPhase },
      },
    ]);
    expect(screen.queryByLabelText("Return code")).toBeNull();
    expect(screen.getByText("Checking Slack")).toBeTruthy();
    expect(
      test.requests.filter(({ path }) => path.endsWith("/preview")),
    ).toHaveLength(1);
  });

  it("cancels the saved attempt with its verifier and removes the exact record", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);
    const record = [...test.store.records.values()].at(0);
    if (record === undefined) throw new Error("attempt was not saved");
    render(<ReturnPanel catalogueId="slack" />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
    const cancel = test.requests.find(({ path }) => path.endsWith("/cancel"));
    expect(cancel?.body).toMatchObject({ verifier: record.verifier });
    expect(cancel?.body).not.toHaveProperty("attemptId");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("offers only Cancel again when Cancel loses its response, and cancels the same attempt", async () => {
    const options = { cancelFails: true };
    const test = harness(options);
    await beginConnector(test.press, test.runtime);
    const record = [...test.store.records.values()].at(0);
    if (record === undefined) throw new Error("attempt was not saved");
    render(<ReturnPanel catalogueId="slack" />);
    const cancels = () =>
      test.requests.filter(({ path }) => path.endsWith("/cancel"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // The status read finds the attempt still open.
    await screen.findByRole("button", { name: "Cancel again" });
    expect(returnView(key)?.state).toEqual({ kind: "cancel-retry" });
    expect(screen.getByRole("alert").textContent).toBe(
      CONNECTOR_LIST_COPY.cancelFailed,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(
      test.requests.filter(({ path }) => path.endsWith("/status")),
    ).toHaveLength(1);
    expect(test.store.records.size).toBe(1);

    options.cancelFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Cancel again" }));
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
    expect(cancels().map(({ path }) => path.split("/").at(-2))).toEqual([
      record.attemptId,
      record.attemptId,
    ]);
    expect(cancels().at(1)?.body).toMatchObject({ verifier: record.verifier });
    expect(returnView(key)).toBeNull();
    expect(
      test.requests.filter(({ path }) => path.endsWith("/start")),
    ).toHaveLength(1);
  });

  it("resolves cancelAndWait false when Cancel fails, and true once the attempt is cancelled", async () => {
    const options = { cancelFails: true };
    const test = harness(options);
    await beginConnector(test.press, test.runtime);
    const first = returnView(key);
    if (first === null) throw new Error("attempt was not started");

    expect(await returnActions(first).cancelAndWait()).toBe(false);
    expect(returnView(key)?.state).toEqual({ kind: "cancel-retry" });

    options.cancelFails = false;
    const retry = returnView(key);
    if (retry === null) throw new Error("attempt disappeared");
    expect(await returnActions(retry).cancelAndWait()).toBe(true);
    expect(returnView(key)).toBeNull();
  });
});

describe("a claim the server has yet to decide", () => {
  const PENDING = { kind: "pending" };
  const COMMITTED = installRow("77777777-7777-4777-8777-777777777777", 3);
  const CONNECTED = {
    kind: "connected",
    actionSnapshot: COMMITTED.actionSnapshot,
    githubLink: null,
  };

  it("goes back to waiting by itself once a status read says so", async () => {
    const test = harness({ statusResult: { kind: "waiting" } });
    await claimUndecided(test, test.press, "slack");

    await advance(3_000);

    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
  });

  it("finishes by itself once a status read answers connected, and claims only once", async () => {
    const test = harness({ readbackRow: COMMITTED, statusResult: CONNECTED });
    await claimUndecided(test, test.press, "slack");

    await advance(3_000);

    expect(screen.queryByRole("status")).toBeNull();
    expect(test.writes).toContain("refresh:true");
    expect(
      test.requests.filter(({ path }) => path.endsWith("/redeem")),
    ).toHaveLength(1);
  });

  it.each([
    { joins: false, refresh: "refresh:started" },
    { joins: true, refresh: "refresh:true" },
  ])(
    "waits for who uses it only where a page that pressed needs that (a second page joins: $joins)",
    async ({ joins, refresh }) => {
      const test = harness({ readbackRow: COMMITTED, statusResult: CONNECTED });
      const list = { ...test.press, needsBots: false };
      await claimUndecided(test, list, "slack");
      if (joins) await beginConnector(test.press, test.runtime);

      await advance(3_000);

      expect(screen.queryByRole("status")).toBeNull();
      expect(test.writes.at(-1)).toBe(refresh);
    },
  );

  it("cancels from the row, and reads nothing after it", async () => {
    const test = harness({ statusResult: PENDING });
    await claimUndecided(test, test.press, "slack");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await advance(60_000);

    expect(
      test.requests.filter(({ path }) => path.endsWith("/cancel")),
    ).toHaveLength(1);
    expect(test.store.records.size).toBe(0);
    expect(returnView(key)).toBeNull();
    expect(statusSeconds(test)).toEqual([]);
  });

  it("ends as connected when that is what the server answers a cancel", async () => {
    const test = harness({ readbackRow: COMMITTED, cancelResult: CONNECTED });
    await claimUndecided(test, test.press, "slack");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await advance(0);

    expect(screen.queryByRole("status")).toBeNull();
    expect(test.writes).toContain("refresh:true");
    // A cancelled attempt would stay listed, to absorb its late return link.
    expect(ownedAttempts()).toEqual([]);
  });

  it("offers no second Cancel while the first is undecided, and ends once a status read says cancelled", async () => {
    const statusResults = new Map<string, unknown>();
    const test = harness({
      cancelResult: PENDING,
      statusResult: PENDING,
      statusResults,
    });
    const attemptId = await claimUndecided(test, test.press, "slack");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await advance(3_000);

    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
      "disabled",
      true,
    );

    statusResults.set(attemptId, { kind: "cancelled" });
    await advance(3_000);

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reads every 3 s for 30 s, then every 15 s, and for two minutes after the attempt expires", async () => {
    const test = harness({ statusResult: PENDING, expiresAtMs: 70_000 });
    await claimUndecided(test, test.press, "slack");

    await advance(300_000);

    expect(statusSeconds(test)).toEqual([
      3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 45, 60, 71, 86, 101, 116, 131, 146,
      161, 176,
    ]);
  });

  it("shows the refusal of an expired attempt though the first read after its deadline is lost", async () => {
    const statusResults = new Map<string, unknown>();
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = harness({
      statusResult: PENDING,
      statusResults,
      statusFailures,
      expiresAtMs: 70_000,
    });
    const attemptId = await claimUndecided(test, test.press, "slack");
    await advance(70_000);

    statusFailures.push("lost");
    statusResults.set(attemptId, {
      kind: "refused",
      code: "connector_state_expired",
      reason: null,
    });
    await advance(1_000);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");

    await advance(15_000);
    expect(screen.getByRole("alert").textContent).toBe(
      "This connection attempt expired or was already used. Start again from Connectors.",
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    {
      title: "for what is left of the two minutes after its deadline",
      restoredAt: 60,
      reads: [60, 75, 90, 105, 120],
    },
    {
      title: "only once when those two minutes are over",
      restoredAt: 131,
      reads: [131],
    },
  ])("reads a restored attempt $title", async ({ restoredAt, reads }) => {
    vi.useFakeTimers({ now: restoredAt * 1_000 });
    const expiresAtMs = 10_000;
    const test = harness({ statusResult: PENDING, expiresAtMs });
    test.store.records.set(ATTEMPT_ID, slackRecord(ATTEMPT_ID, expiresAtMs));

    await restoreConnectorReturns(test.runtime, test.press.cloud);
    render(<ReturnPanel catalogueId="slack" />);
    await advance(300_000);

    expect(statusSeconds(test)).toEqual(reads);
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("restarts its one wait after a read on focus", async () => {
    const test = harness({ statusResult: PENDING });
    await claimUndecided(test, test.press, "slack");

    await advance(1_000);
    act(() => refreshConnectorReturns());
    await advance(7_000);

    expect(statusSeconds(test)).toEqual([1, 4, 7]);
  });

  it("reads nothing more once the sign-in ends", async () => {
    const test = harness({ statusResult: PENDING });
    await claimUndecided(test, test.press, "slack");
    await advance(3_000);

    test.live.value = false;
    await advance(60_000);

    expect(statusSeconds(test)).toEqual([3]);
  });

  it("keeps checking after a status read is lost or unavailable", async () => {
    const test = harness({ statusFailures: ["lost", "unavailable"] });
    await claimUndecided(test, test.press, "slack");

    await advance(6_000);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");

    await advance(3_000);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
    expect(statusSeconds(test)).toEqual([3, 6, 9]);
  });
});

describe("Sentry's second approval in the same browser trip", () => {
  const WAITING = { kind: "waiting" };
  const APPROVED_ONCE = { kind: "waiting", workspaceLabel: "Acme" };
  const FIRST = "Finish connecting in your browser";
  const SECOND =
    "Finish connecting in your browser · One more approval in your browser · Acme";
  const sentry: EnvironmentConnectorSummary = {
    ...row,
    catalogueId: "sentry",
  };

  function SentryRow() {
    const view = useConnectorReturn(ENVIRONMENT_ID, "sentry", null);
    return view === null ? null : (
      <ConnectorAttempt
        view={view}
        title="Sentry"
        catalogueId="sentry"
        bots={null}
        onCopyRequest={null}
      />
    );
  }

  function line(): string | null {
    return (
      document.querySelector('[data-connector-status="Sentry"]')?.textContent ??
      null
    );
  }

  function expectWaysOn(): void {
    screen.getByRole("button", { name: "Having trouble?" });
    screen.getByRole("button", { name: "Cancel" });
  }

  /** Picks one of the other ways on, and lets what it sends be answered. */
  async function fromTroubleMenu(item: string): Promise<void> {
    fireEvent.keyDown(screen.getByRole("button", { name: "Having trouble?" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
    await advance(0);
  }

  /** A started Sentry attempt and its row, with the clock at zero. */
  async function startedSentry(
    wire: { -readonly [K in keyof HarnessOptions]?: HarnessOptions[K] },
    copyLaunch: ConnectorRuntime["copyLaunch"] | null,
  ) {
    vi.useFakeTimers({ now: 0 });
    wire.row = sentry;
    wire.capabilities = { ...DEFAULT_CAPABILITIES, providers: ["sentry"] };
    const test = harness(wire);
    await beginConnector(
      { ...test.press, name: "Sentry" },
      copyLaunch === null ? test.runtime : { ...test.runtime, copyLaunch },
    );
    render(<SentryRow />);
    return test;
  }

  it("says one more approval once a read by itself names the workspace, until the phase moves on", async () => {
    const wire: { -readonly [K in keyof HarnessOptions]?: HarnessOptions[K] } =
      { statusResult: WAITING };
    const test = await startedSentry(wire, null);

    await advance(3_000);
    expect(line()).toBe(FIRST);
    expectWaysOn();

    wire.statusResult = APPROVED_ONCE;
    await advance(3_000);
    expect(line()).toBe(SECOND);
    expectWaysOn();
    expect(statusSeconds(test)).toEqual([3, 6]);

    // A status that names a new phase and no workspace.
    wire.statusResult = WAITING;
    wire.statusPhaseId = "99999999-9999-4999-8999-999999999999";
    await advance(3_000);
    expect(line()).toBe(FIRST);
  });

  it("keeps the second approval's line when Open the page again names a new phase", async () => {
    const test = await startedSentry({ statusResult: APPROVED_ONCE }, null);
    await advance(3_000);
    expect(line()).toBe(SECOND);

    fireEvent.click(
      screen.getByRole("button", { name: "Open the page again" }),
    );
    await advance(0);

    expect(line()).toBe(SECOND);
    expect(
      test.writes.filter((write) => write.startsWith("open:")),
    ).toHaveLength(2);
    // No read has followed the one before the press.
    expect(statusSeconds(test)).toEqual([3]);
  });

  it("keeps the line through a status read that fails, and reads again", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = await startedSentry(
      { statusResult: APPROVED_ONCE, statusFailures },
      null,
    );
    await advance(3_000);
    expect(line()).toBe(SECOND);

    statusFailures.push("lost", "unavailable");
    await advance(3_000);
    expect(line()).toBe(SECOND);
    await advance(3_000);
    expect(line()).toBe(SECOND);
    await advance(3_000);

    expect(statusSeconds(test)).toEqual([3, 6, 9, 12]);
    expectWaysOn();
  });

  it("reads nothing by itself while the line about a failed copy stands", async () => {
    const test = await startedSentry(
      { statusResult: APPROVED_ONCE },
      async (nonce) => {
        await nonce;
        throw new Error("The clipboard refused.");
      },
    );

    await fromTroubleMenu("Copy link");
    const failed = "Couldn't connect. Try again.";
    expect(screen.getByRole("alert").textContent).toBe(failed);
    await advance(60_000);

    expect(screen.getByRole("alert").textContent).toBe(failed);
    expect(statusSeconds(test)).toEqual([]);
  });

  it("shows the second approval at once on a trip restored after a restart", async () => {
    const test = harness({ row: sentry, statusResult: APPROVED_ONCE });
    const saved = slackRecord(ATTEMPT_ID, expiry());
    test.store.records.set(ATTEMPT_ID, {
      ...saved,
      provider: "sentry",
      selection: { ...saved.selection, catalogueId: "sentry" },
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);
    render(<SentryRow />);

    expect(line()).toBe(SECOND);
  });
});

describe("a wait nothing tells the app about", () => {
  async function waitingRow(test: Harness): Promise<void> {
    vi.useFakeTimers({ now: 0 });
    await beginConnector(test.press, test.runtime);
    render(<ReturnPanel catalogueId="slack" />);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
  }

  it("ends the row once the server cancelled the attempt", async () => {
    const test = harness({ statusResult: { kind: "cancelled" } });
    await waitingRow(test);

    await advance(5_000);

    expect(returnView(key)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the refusal once the server refused the attempt", async () => {
    const test = harness({ statusResult: DENIED });
    await waitingRow(test);

    await advance(5_000);

    expect(screen.getByRole("alert").textContent).toBe(
      "The connection wasn’t approved. Start again and approve access in the service.",
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  const enterCode = async () => {
    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });
    await advance(0);
  };
  const connect = () => screen.getByRole("button", { name: "Connect" });
  const sentTo = (test: Harness, end: string) =>
    test.requests.filter(({ path }) => path.endsWith(end));

  it("keeps a recognised code, ready to send, through a read", async () => {
    const test = harness({});
    await waitingRow(test);
    await enterCode();

    await advance(5_000);

    // The first read is the preview's own.
    expect(statusSeconds(test)).toEqual([0, 5]);
    expect(screen.getByLabelText("Return code")).toHaveProperty(
      "value",
      "ABCD-EFGH",
    );
    expect(connect()).toHaveProperty("disabled", false);
    expect(sentTo(test, "/preview")).toHaveLength(1);
    fireEvent.click(connect());
    await advance(0);
    expect(sentTo(test, "/redeem").map(({ body }) => body)).toEqual([
      {
        verifier: [...test.store.records.values()].at(0)?.verifier,
        proof: { kind: "code", code: "ABCDEFGH", phaseId: PHASE_ID },
      },
    ]);
  });

  it("keeps a half-typed code when the browser goes on to its next approval", async () => {
    const movedPhase = "55555555-5555-4555-8555-555555555555";
    const options: { statusPhaseId?: string } = {};
    const test = harness(options);
    await waitingRow(test);
    fireEvent.click(troubleItem("Enter return code"));
    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd" },
    });

    options.statusPhaseId = movedPhase;
    await advance(5_000);

    expect(statusSeconds(test)).toEqual([5]);
    expect([...test.store.records.values()].at(0)?.phaseId).toBe(movedPhase);
    expect(screen.getByLabelText("Return code")).toHaveProperty(
      "value",
      "ABCD",
    );

    fireEvent.change(screen.getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });
    await advance(0);
    fireEvent.click(connect());
    await advance(0);
    expect(sentTo(test, "/redeem").map(({ body }) => body)).toEqual([
      {
        verifier: [...test.store.records.values()].at(0)?.verifier,
        proof: { kind: "code", code: "ABCDEFGH", phaseId: movedPhase },
      },
    ]);
  });

  it("keeps the refusal of a code that was turned down through a read", async () => {
    const test = harness({
      redeemRefusal: {
        statusCode: 409,
        code: "connector_return_invalid",
        reason: "wrong_code",
      },
    });
    await waitingRow(test);
    await enterCode();
    fireEvent.click(connect());
    await advance(0);

    await advance(5_000);

    expect(statusSeconds(test)).toEqual([0, 5]);
    expect(codeLine(screen.getByLabelText("Return code")).textContent).toBe(
      CONNECTOR_LIST_COPY.wrongCode,
    );
  });

  it("keeps saying where to finish through a read after a refused Copy link", async () => {
    const test = harness({
      relaunchAnswer: {
        status: 409,
        body: { statusCode: 409, code: "revision_conflict", error: "refused" },
      },
    });
    await waitingRow(test);
    fireEvent.click(troubleItem("Copy link"));
    await advance(0);

    await advance(5_000);

    // The first read is the one the refusal asks for.
    expect(statusSeconds(test)).toEqual([0, 5]);
    expect(screen.getByRole("alert").textContent).toBe(
      "Finish connecting in the browser where you started.",
    );
  });

  it.each([
    { approval: "the same approval", movedPhase: undefined },
    {
      approval: "the next approval",
      movedPhase: "55555555-5555-4555-8555-555555555555",
    },
  ])(
    "keeps saying the link was copied through a read of $approval",
    async ({ movedPhase }) => {
      const options: { statusPhaseId?: string } = {};
      const test = harness(options);
      await waitingRow(test);
      fireEvent.click(troubleItem("Copy link"));
      await advance(0);

      options.statusPhaseId = movedPhase;
      await advance(5_000);

      expect(statusSeconds(test)).toEqual([5]);
      expect(screen.getByRole("status").textContent).toContain("Link copied");
    },
  );

  it("reads an open attempt every 5 s, and an undecided claim faster and then slower", async () => {
    const statusResults = new Map<string, unknown>();
    const test = harness({ statusResults, expiresAtMs: 600_000 });
    await waitingRow(test);
    const open = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];

    await advance(60_000);
    expect(statusSeconds(test)).toEqual(open);

    statusResults.set(ownedAttempts().at(0) ?? "", { kind: "pending" });
    await advance(60_000);

    expect(statusSeconds(test).slice(open.length)).toEqual([
      65, 68, 71, 74, 77, 80, 83, 86, 89, 92, 95, 110,
    ]);
  });

  it("stays on the row through a lost and an unavailable read, and reads again", async () => {
    const test = harness({ statusFailures: ["lost", "unavailable"] });
    await waitingRow(test);

    await advance(5_000);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
    await advance(5_000);
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser",
    );
    await advance(5_000);

    expect(statusSeconds(test)).toEqual([5, 10, 15]);
  });

  it("says it is checking once a read fails after the attempt's deadline", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = harness({ statusFailures, expiresAtMs: 10_000 });
    await waitingRow(test);
    await advance(9_000);

    statusFailures.push("lost");
    await advance(2_000);

    expect(statusSeconds(test)).toEqual([5, 11]);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("goes on checking when the read a pressed Refresh asked for is lost", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = ["lost"];
    const test = harness({ statusFailures, expiresAtMs: 2_000 });
    await waitingRow(test);
    await advance(4_000);
    const refresh = screen.getByRole("button", { name: "Refresh" });

    statusFailures.push("lost");
    fireEvent.click(refresh);
    await advance(0);

    expect(statusSeconds(test)).toEqual([3, 4]);
    expect(screen.getByRole("status").textContent).toContain("Checking Slack");
    expect(refresh).toHaveProperty("disabled", false);

    await advance(15_000);

    expect(statusSeconds(test)).toEqual([3, 4, 19]);
  });
});
