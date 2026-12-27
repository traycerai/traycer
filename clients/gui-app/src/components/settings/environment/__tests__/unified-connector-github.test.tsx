import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  GITHUB_AWAITING_RESULT,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_LINKED_RESULT,
  githubAccount,
  githubConnectedResult,
  githubRow,
  githubSelection,
} from "./environment-connectors-support";
import {
  beginConnector,
  connectorKey,
  deliverConnectorReturn,
  refreshConnectorReturns,
  restoreConnectorReturns,
  returnActions,
  ownedAttempts,
  returnView,
  type ConnectorPress,
  type ReturnView,
} from "../connector-return-broker";
import type { GithubChoice } from "../connector-selection";
import {
  ENVIRONMENT_ID,
  ATTEMPT_ID,
  PHASE_ID,
  SERVER_ID,
  LAUNCH_NONCE,
  expiry,
  type HarnessOptions,
  bodyField,
  type Harness,
  harness,
  ReturnPanel,
  codeLine,
  troubleItem,
  waitForBroker,
} from "./unified-connector-test-support";

describe("GitHub through the unified return broker", () => {
  const OWN_ROW = githubRow([githubAccount(1, {})], false);
  const COMMITTED = githubAccount(2, { revision: 6 });
  const INSTALL_KEY = connectorKey(ENVIRONMENT_ID, "github", null);
  const GITHUB_CAPABILITIES = {
    version: 1,
    providers: ["github"],
    fixedMcpCatalogueIds: [],
  };

  function githubPress(
    test: Harness,
    connected: (choice: GithubChoice) => void,
  ): ConnectorPress {
    return {
      ...test.press,
      name: "GitHub",
      target: {
        kind: "github",
        row: OWN_ROW,
        trip: { trip: "connect" },
        askers: [connected],
        fromList: false,
      },
    };
  }

  function githubHarness(options: Partial<HarnessOptions>) {
    return harness({
      row: OWN_ROW,
      capabilities: GITHUB_CAPABILITIES,
      ...options,
    });
  }

  const posts = (test: Harness, suffix: string) =>
    test.requests.filter(
      ({ method, path }) => method === "POST" && path.endsWith(suffix),
    );

  it("prepares one install attempt from the fresh row with the github-connect capability, and saves only its own fields", async () => {
    const test = githubHarness({});
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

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
    for (const sent of [
      test.requests[0],
      ...posts(test, "/prepare"),
      ...posts(test, "/start"),
    ])
      expect(sent.headers[GITHUB_CAPABILITY_HEADER.name] ?? "").toContain(
        GITHUB_CAPABILITY_HEADER.value,
      );
    expect(posts(test, "/prepare")[0].body).toMatchObject({
      purpose: "install",
      selection: githubSelection(OWN_ROW),
    });
    expect(test.writes).toEqual([`open:${LAUNCH_NONCE}`]);
    const saved = [...test.store.records.values()].at(0);
    expect(saved).toMatchObject({ provider: "github", phaseId: PHASE_ID });
    // Older apps refuse a saved attempt that names its GitHub trip.
    expect(saved?.selection).not.toHaveProperty("github");
    expect({ ...saved?.selection, github: { trip: "connect" } }).toEqual(
      githubSelection(OWN_ROW),
    );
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
    expect(returnView(INSTALL_KEY)?.state).toEqual({
      kind: "waiting",
      copied: false,
    });
  });

  it.each([
    { title: "an unanswered start", options: { lostStart: true } },
    {
      title: "a bare HTTP 503",
      options: { startAnswer: { status: 503, body: {} } },
    },
    {
      title: "a coded internal_error 503",
      options: {
        startAnswer: { status: 503, body: { code: "internal_error" } },
      },
    },
    {
      title: "a fully typed internal_error 503",
      options: {
        startAnswer: {
          status: 503,
          body: {
            statusCode: 503,
            error: "unavailable",
            code: "internal_error",
          },
        },
      },
    },
  ] as const)(
    "reads the attempt's status, cancels it, and never starts twice after $title",
    async ({ options }) => {
      const test = githubHarness(options);
      await beginConnector(githubPress(test, vi.fn()), test.runtime);

      await waitForBroker(() => expect(posts(test, "/cancel")).toHaveLength(1));
      const steps = test.requests.map(
        ({ method, path }) => `${method} ${path.split("/").at(-1)}`,
      );
      expect(steps.slice(-3)).toEqual([
        "POST start",
        "POST status",
        "POST cancel",
      ]);
      act(() => {
        refreshConnectorReturns();
      });
      expect(posts(test, "/prepare")).toHaveLength(1);
      expect(posts(test, "/start")).toHaveLength(1);
      // The status read and the cancel name the attempt that was prepared.
      const attemptId = bodyField(posts(test, "/prepare")[0].body, "attemptId");
      expect(
        posts(test, "/status").map(({ path }) => path.split("/").at(-2)),
      ).toEqual([attemptId]);
      expect(
        posts(test, "/cancel").map(({ path }) => path.split("/").at(-2)),
      ).toEqual([attemptId]);
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
        [],
      );
      expect(["failed", undefined]).toContain(
        returnView(INSTALL_KEY)?.state.kind,
      );
      expect(test.store.records.size).toBe(0);
    },
  );

  it.each([
    { title: "an unanswered prepare", options: { lostPrepare: true } },
    {
      title: "a bare HTTP 503",
      options: { prepareAnswer: { status: 503, body: {} } },
    },
    {
      title: "a fully typed internal_error 503",
      options: {
        prepareAnswer: {
          status: 503,
          body: {
            statusCode: 503,
            error: "unavailable",
            code: "internal_error",
          },
        },
      },
    },
  ] as const)(
    "sends no start, opens nothing and never prepares twice after $title",
    async ({ options }) => {
      const test = githubHarness(options);
      await beginConnector(githubPress(test, vi.fn()), test.runtime);

      await waitForBroker(() =>
        expect(posts(test, "/prepare")).toHaveLength(1),
      );
      act(() => {
        refreshConnectorReturns();
      });
      expect(posts(test, "/prepare")).toHaveLength(1);
      expect(posts(test, "/start")).toEqual([]);
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
        [],
      );
    },
  );

  it("starts nothing and opens nothing when the person cancels while the prepare is held", async () => {
    const gate = Promise.withResolvers<void>();
    const test = githubHarness({ prepareGate: gate.promise });
    const started = beginConnector(githubPress(test, vi.fn()), test.runtime);
    await waitForBroker(() => expect(posts(test, "/prepare")).toHaveLength(1));
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view yet.");

    returnActions(view).cancel();
    gate.resolve();
    await started;

    expect(posts(test, "/start")).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
    await waitForBroker(() => expect(test.store.records.size).toBe(0));
  });

  it("restores a stored GitHub record with a status read and no start", async () => {
    const test = githubHarness({ statusResult: { kind: "waiting" } });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: githubSelection(OWN_ROW),
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(
      test.requests.filter(({ path }) => /\/(prepare|start)$/u.test(path)),
    ).toEqual([]);
    expect(
      test.requests
        .filter(({ path }) => path.endsWith("/status"))
        .map(({ path }) => path.split("/").at(-2)),
    ).toEqual([ATTEMPT_ID]);
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
  });

  it("finishes an older app's saved own-account attempt apart from GitHub's row, which stays free for a Connect", async () => {
    const test = githubHarness({
      statusResult: { kind: "waiting" },
      redeemResult: GITHUB_LINKED_RESULT,
      otherAttemptIds: [ATTEMPT_ID],
    });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: { ...githubSelection(OWN_ROW), part: "person" },
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);
    expect(ownedAttempts()).toEqual([ATTEMPT_ID]);
    expect(returnView(INSTALL_KEY)).toBeNull();

    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    expect(posts(test, "/start")).toHaveLength(1);
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
    const writesBefore = test.writes.length;

    expect(
      deliverConnectorReturn({
        attemptId: ATTEMPT_ID,
        receipt: "E".repeat(43),
      }),
    ).toBe(true);
    await waitForBroker(() =>
      expect(test.store.records.has(ATTEMPT_ID)).toBe(false),
    );

    expect(posts(test, "/redeem")).toHaveLength(1);
    await waitForBroker(() =>
      expect(test.writes.slice(writesBefore)).toEqual([
        "refresh:true",
        "grants",
      ]),
    );
    expect(returnView(INSTALL_KEY)?.state.kind).toBe("waiting");
  });

  it("accepts a connected result once, only when the read after it holds the link, then refreshes bot reads and sandbox grants", async () => {
    const connected = vi.fn();
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow(
        [githubAccount(1, {}), { ...COMMITTED, revision: 7 }],
        false,
      ),
    });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).toHaveBeenCalledTimes(1);
    expect(connected).toHaveBeenCalledWith({
      kind: "connected",
      linkId: COMMITTED.linkId,
      ownershipGeneration: COMMITTED.ownershipGeneration,
      revision: COMMITTED.revision,
      installKey: COMMITTED.installKey,
    });
    expect(test.writes).toContain("refresh:true");
    expect(test.writes).toContain("grants");
    expect(returnView(INSTALL_KEY)).toBeNull();
    expect(test.store.records.size).toBe(0);
  });

  it("does not accept a connected result when the read after it lacks the link", async () => {
    const connected = vi.fn();
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {})], false),
    });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(test.writes).not.toContain("refresh:true");
    expect(returnView(INSTALL_KEY)?.line).toBe(
      "The GitHub connection changed. Try again.",
    );
  });

  it("refuses a linked result for an install attempt", async () => {
    const connected = vi.fn();
    const test = githubHarness({ startResult: GITHUB_LINKED_RESULT });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(returnView(INSTALL_KEY)?.line).toBe("Couldn't connect");
  });

  it("records a request awaiting approval without connecting it", async () => {
    const connected = vi.fn();
    const test = githubHarness({ startResult: GITHUB_AWAITING_RESULT });

    await beginConnector(githubPress(test, connected), test.runtime);

    expect(connected).not.toHaveBeenCalled();
    expect(test.writes).toContain("refresh:false");
    expect(test.writes).not.toContain("refresh:true");
    expect(returnView(INSTALL_KEY)).toBeNull();
  });

  const SWITCH_QUESTION = {
    kind: "github-switch",
    from: "octo-1",
    to: "octo-2",
    loss: {
      accounts: ["octo-org"],
      partial: [],
      requests: [],
      recognition: false,
    },
  } as const;

  const hasRedeemed = async (test: Harness) => {
    const attemptId = ownedAttempts().at(0) ?? "";
    expect(deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) })).toBe(
      true,
    );
    await waitForBroker(() => expect(posts(test, "/redeem")).toHaveLength(1));
  };

  it.each([
    { title: "a connect trip", trip: { trip: "connect" } },
    {
      title: "a connect trip for one account's lost sign-in",
      trip: { trip: "connect", linkId: githubAccount(1, {}).linkId },
    },
    {
      title: "an install trip for a named account",
      trip: {
        trip: "install",
        accountLogin: "octo-1",
        linkId: githubAccount(1, {}).linkId,
      },
    },
    { title: "a switch trip", trip: { trip: "switch" } },
  ] as const)("asks the server for $title", async ({ trip }) => {
    const test = githubHarness({});

    await beginConnector(
      {
        ...githubPress(test, vi.fn()),
        target: {
          kind: "github",
          row: OWN_ROW,
          trip,
          askers: [],
          fromList: false,
        },
      },
      test.runtime,
    );

    expect(posts(test, "/prepare")[0].body).toMatchObject({
      selection: { github: trip },
    });
    expect(posts(test, "/start")).toHaveLength(1);
  });

  it("tells everyone who waits once when a trip with two of them connects", async () => {
    const waiting = [vi.fn(), vi.fn()];
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });

    await beginConnector(
      {
        ...githubPress(test, vi.fn()),
        target: {
          kind: "github",
          row: OWN_ROW,
          trip: { trip: "connect" },
          askers: waiting,
          fromList: false,
        },
      },
      test.runtime,
    );

    for (const tell of waiting) expect(tell).toHaveBeenCalledTimes(1);
  });

  it("ends the attempt on github-accounts and opens the list for everyone who waits, also once the pressed view is gone", async () => {
    const waiting = [vi.fn(), vi.fn()];
    const test = githubHarness({ redeemResult: { kind: "github-accounts" } });
    let lives = true;
    await beginConnector(
      {
        ...githubPress(test, vi.fn()),
        target: {
          kind: "github",
          row: OWN_ROW,
          trip: { trip: "connect" },
          askers: waiting,
          fromList: false,
        },
        lifetime: () => lives,
      },
      test.runtime,
    );
    lives = false;

    await hasRedeemed(test);

    await waitForBroker(() => expect(test.lists).toHaveLength(1));
    expect(test.lists[0]).toEqual({
      environmentId: ENVIRONMENT_ID,
      askers: waiting,
    });
    expect(returnView(INSTALL_KEY)).toBeNull();
    expect(test.store.records.size).toBe(0);
    expect(test.writes).toContain("grants");
    for (const tell of waiting) expect(tell).not.toHaveBeenCalled();
  });

  it("keeps the attempt open on github-switch, brings the row into sight and sends Switch once", async () => {
    const test = githubHarness({ redeemResult: SWITCH_QUESTION });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION),
    );
    expect(test.writes).toContain(`show:${ENVIRONMENT_ID}`);
    expect(test.store.records.size).toBe(1);

    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");
    returnActions(view).submit({ kind: "github-switch" });
    returnActions(view).submit({ kind: "github-switch" });

    await waitForBroker(() => expect(posts(test, "/choose")).toHaveLength(1));
    expect(posts(test, "/choose")[0].body).toMatchObject({
      phaseId: PHASE_ID,
      choice: { kind: "github-switch" },
    });
    expect(posts(test, "/start")).toHaveLength(1);
  });

  it("cancels the attempt and sends no choice on Keep", async () => {
    const test = githubHarness({ redeemResult: SWITCH_QUESTION });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state.kind).toBe("github-switch"),
    );
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).cancel();

    await waitForBroker(() => expect(returnView(INSTALL_KEY)).toBeNull());
    expect(posts(test, "/cancel")).toHaveLength(1);
    expect(posts(test, "/choose")).toEqual([]);
  });

  const shows = (test: Harness) =>
    test.writes.filter((write) => write === `show:${ENVIRONMENT_ID}`);

  /**
   * Reads the status `times` over. A read goes out only once the one before it
   * was taken, so every answer but the last is in when this settles.
   */
  async function readStatus(test: Harness, times: number): Promise<void> {
    for (let read = 0; read < times; read += 1) {
      const reads = posts(test, "/status").length;
      await waitForBroker(() => {
        act(() => {
          refreshConnectorReturns();
        });
        expect(posts(test, "/status").length).toBeGreaterThan(reads);
      });
    }
  }

  it("doesn't bring the row into sight again after a status read that failed", async () => {
    const statusFailures: Array<"lost" | "unavailable"> = [];
    const test = githubHarness({
      statusResult: SWITCH_QUESTION,
      statusFailures,
    });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: githubSelection(OWN_ROW),
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });
    await restoreConnectorReturns(test.runtime, test.press.cloud);
    expect(shows(test)).toHaveLength(1);

    statusFailures.push("lost");
    // The one that fails, the one that asks again, and one to see that in.
    await readStatus(test, 3);

    expect(statusFailures).toEqual([]);
    expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION);
    expect(shows(test)).toHaveLength(1);
  });

  it("brings the row into sight once when a status read brings the question for a lost claim", async () => {
    const test = githubHarness({
      lostRedeem: true,
      statusResult: SWITCH_QUESTION,
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION),
    );
    await readStatus(test, 2);

    expect(shows(test)).toHaveLength(1);
  });

  it("asks the question again after the app restarted, and brings the row into sight", async () => {
    const test = githubHarness({ statusResult: SWITCH_QUESTION });
    test.store.records.set(ATTEMPT_ID, {
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      attemptId: ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: githubSelection(OWN_ROW),
      phaseId: PHASE_ID,
      expiresAtMs: expiry(),
      copies: 0,
    });

    await restoreConnectorReturns(test.runtime, test.press.cloud);

    expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION);
    expect(test.writes).toContain(`show:${ENVIRONMENT_ID}`);
    expect(posts(test, "/start")).toEqual([]);
  });

  it("says a wrong return code in GitHub's words", async () => {
    const test = githubHarness({
      previewError: {
        statusCode: 400,
        code: "connector_return_invalid",
        reason: "wrong_code",
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    render(<ReturnPanel catalogueId="github" />);

    fireEvent.click(troubleItem("Enter return code"));
    const input = screen.getByLabelText("Return code");
    fireEvent.change(input, { target: { value: "ABCD-EFGH" } });

    await waitFor(() =>
      expect(codeLine(input).textContent).toBe(
        "This code doesn’t match this connection. Check the code in your browser.",
      ),
    );
  });

  it("ends the attempt with the update line and reads no status after a redeem refused with 409 connector_app_update_required", async () => {
    const test = githubHarness({
      redeemRefusal: {
        statusCode: 409,
        code: "connector_app_update_required",
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    const attemptId = ownedAttempts().at(0) ?? "";

    expect(deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) })).toBe(
      true,
    );

    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.line).toBe(
        "Update Traycer to connect GitHub.",
      ),
    );
    const reads = posts(test, "/status").length;
    act(() => {
      refreshConnectorReturns();
    });
    expect(posts(test, "/status")).toHaveLength(reads);
    expect(posts(test, "/redeem")).toHaveLength(1);
    expect(test.store.records.size).toBe(0);
  });

  it.each([
    { title: "the account list", result: { kind: "github-accounts" } },
    { title: "a connection", result: githubConnectedResult(COMMITTED) },
    { title: "a request sent to an owner", result: GITHUB_AWAITING_RESULT },
    {
      title: "a refusal",
      result: {
        kind: "refused",
        code: "connector_access_denied",
        reason: null,
      },
    },
    { title: "the question about another user", result: SWITCH_QUESTION },
  ])("says once that the person is back, with $title", async ({ result }) => {
    const test = githubHarness({
      redeemResult: result,
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    expect(test.returned).toEqual([]);

    await hasRedeemed(test);

    await waitForBroker(() => expect(test.returned).toEqual([ENVIRONMENT_ID]));
  });

  it("says nobody is back when the trip ran out", async () => {
    const test = githubHarness({
      redeemResult: {
        kind: "refused",
        code: "connector_state_expired",
        reason: null,
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);

    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state.kind).toBe("failed"),
    );
    expect(test.returned).toEqual([]);
  });

  it("says nobody is back for the person's own cancel, though it finds the account connected", async () => {
    const test = githubHarness({
      cancelResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).cancel();

    await waitForBroker(() => expect(returnView(INSTALL_KEY)).toBeNull());
    expect(test.writes).toContain("refresh:true");
    expect(test.returned).toEqual([]);
  });

  it("says once that the person is back, also for an answer in a new phase", async () => {
    let phaseId = PHASE_ID;
    // Not `githubHarness`, whose copy of the options would read the phase once.
    const test = harness({
      row: OWN_ROW,
      capabilities: GITHUB_CAPABILITIES,
      lostRedeem: true,
      statusResult: SWITCH_QUESTION,
      get statusPhaseId() {
        return phaseId;
      },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    await hasRedeemed(test);
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.state).toEqual(SWITCH_QUESTION),
    );

    await readStatus(test, 3);
    expect(test.returned).toEqual([ENVIRONMENT_ID]);

    phaseId = "55555555-5555-4555-8555-555555555555";
    await readStatus(test, 3);

    expect(test.returned).toEqual([ENVIRONMENT_ID]);
  });

  it("says the person is back again once the browser was opened again", async () => {
    const test = githubHarness({
      redeemRefusal: { statusCode: 409, code: "connector_return_invalid" },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);
    await hasRedeemed(test);
    await waitForBroker(() => expect(posts(test, "/status")).toHaveLength(1));
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)).toMatchObject({
        busy: false,
        state: { kind: "waiting" },
      }),
    );
    expect(test.returned).toEqual([ENVIRONMENT_ID]);
    const view = returnView(INSTALL_KEY);
    if (view === null) throw new Error("The press owns no view.");

    returnActions(view).submit({ kind: "open" });
    await waitForBroker(() => expect(test.writes).toHaveLength(2));
    await waitForBroker(() =>
      expect(returnView(INSTALL_KEY)?.busy).toBe(false),
    );
    deliverConnectorReturn({
      attemptId: ownedAttempts().at(0) ?? "",
      receipt: "I".repeat(43),
    });

    await waitForBroker(() =>
      expect(test.returned).toEqual([ENVIRONMENT_ID, ENVIRONMENT_ID]),
    );
  });

  it.each([
    { title: "gets no answer", options: { lostRedeem: true } },
    {
      title: "is refused as expired",
      options: {
        redeemRefusal: { statusCode: 409, code: "connector_state_expired" },
      },
    },
  ])("says nobody is back for a claim that $title", async ({ options }) => {
    const test = githubHarness(options);
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);
    await readStatus(test, 2);

    expect(test.returned).toEqual([]);
  });

  it.each([
    "connector_app_update_required",
    "github_connect_required",
    "connector_callback_forbidden",
  ])("counts a return for a claim that is refused with %s", async (code) => {
    const test = githubHarness({
      redeemRefusal: { statusCode: 409, code },
    });
    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    await hasRedeemed(test);

    await waitForBroker(() => expect(test.returned).toEqual([ENVIRONMENT_ID]));
  });

  it("says nobody is back for an answer to the start itself", async () => {
    const test = githubHarness({
      startResult: githubConnectedResult(COMMITTED),
      readbackRow: githubRow([githubAccount(1, {}), COMMITTED], false),
    });

    await beginConnector(githubPress(test, vi.fn()), test.runtime);

    expect(test.writes).toContain("refresh:true");
    expect(test.returned).toEqual([]);
  });

  describe("a refused GitHub install claim", () => {
    const MISMATCH = {
      kind: "refused",
      code: "github_identity_mismatch",
      reason: null,
    } as const;

    /** Presses, and hands the test the exact view the failure publishes. */
    async function failingPress(test: Harness) {
      const { promise, resolve } = Promise.withResolvers<ReturnView>();
      await beginConnector(
        {
          ...githubPress(test, vi.fn()),
          refused: (_code, _serverId, failed) => {
            if (failed !== null) resolve(failed);
          },
        },
        test.runtime,
      );
      return { failed: promise };
    }

    /** Hands the browser's receipt to the one attempt the press owns. */
    function claim() {
      const attemptId = ownedAttempts().at(0) ?? "";
      expect(
        deliverConnectorReturn({ attemptId, receipt: "E".repeat(43) }),
      ).toBe(true);
    }

    it.each([
      {
        title: "names the linked login when the refusal carries it",
        result: { ...MISMATCH, linkedLogin: "octo-1" },
        line: "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.",
      },
      {
        title: "says an owner is required",
        result: {
          kind: "refused",
          code: "github_owner_required",
          reason: null,
        } as const,
        line: "Only an owner of this account on GitHub can connect it here.",
      },
    ])("$title", async ({ result, line }) => {
      const test = githubHarness({ redeemResult: result });
      const press = await failingPress(test);

      claim();

      expect((await press.failed).line).toBe(line);
    });

    it("starts nothing when the prepare is refused with the mismatch code", async () => {
      const test = githubHarness({
        prepareAnswer: {
          status: 409,
          body: {
            statusCode: 409,
            error: "refused",
            code: "github_identity_mismatch",
          },
        },
      });

      const press = await failingPress(test);

      expect((await press.failed).line).toBe("Couldn't connect");
      expect(posts(test, "/start")).toEqual([]);
    });
  });

  it("never starts a native GitHub row through the generic service path", async () => {
    const test = githubHarness({});

    await beginConnector(
      {
        ...test.press,
        name: "GitHub",
        target: { kind: "service", row: OWN_ROW },
      },
      test.runtime,
    );

    expect(test.requests.filter(({ method }) => method === "POST")).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });

  it.each([
    {
      title: "a GitHub toolset address",
      url: "https://api.githubcopilot.com/mcp/",
    },
    {
      title: "a custom toolset address",
      url: "https://api.githubcopilot.com/mcp/x/repos/readonly",
    },
  ])(
    "refuses a custom server on $title before it reads capabilities",
    async ({ url }) => {
      const test = harness({
        customServer: {
          serverId: SERVER_ID,
          url,
          updatedAt: Date.parse("2026-12-19T00:00:00.000Z"),
        },
      });

      await beginConnector(
        {
          ...test.press,
          name: "Custom MCP",
          target: {
            kind: "custom",
            serverId: SERVER_ID,
            updatedAt: "2026-12-19T00:00:00.000Z",
          },
        },
        test.runtime,
      );

      expect(
        test.requests.filter(({ path }) => path.endsWith("/capabilities")),
      ).toEqual([]);
      expect(test.requests.filter(({ method }) => method === "POST")).toEqual(
        [],
      );
      expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
        [],
      );
    },
  );
});
