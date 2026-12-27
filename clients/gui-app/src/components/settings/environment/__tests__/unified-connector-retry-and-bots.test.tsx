import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { teamsConnectionKey } from "@/hooks/environment/use-teams-connection";
import {
  beginConnector,
  connectorKey,
  deliverConnectorReturn,
  dismissFailedReturn,
  refreshConnectorReturns,
  restoreConnectorReturns,
  returnActions,
  ownedAttempts,
  retireSignedOutConnections,
  returnView,
  type ConnectorPress,
  type ConnectorRuntime,
  type ReturnView,
} from "../connector-return-broker";
import {
  ENVIRONMENT_ID,
  VIEWER_ID,
  ATTEMPT_ID,
  SERVER_ID,
  LAUNCH_NONCE,
  expiry,
  key,
  row,
  DEFAULT_CAPABILITIES,
  bodyField,
  type Harness,
  harness,
  slackRecord,
  watchServiceReads,
  installRow,
  advance,
  sentTo,
  preparedAttempt,
  waitForBroker,
  settled,
  DENIED,
  held,
  startedSlack,
} from "./unified-connector-test-support";

describe("a service that changed before its start", () => {
  interface Offer {
    readonly toolsStatus: "connected" | "disconnected";
    readonly serverId: string;
    readonly updatedAt: string;
    readonly eventsStatus: "awaiting_approval" | "disconnected";
    readonly installId: string;
    readonly generation: string;
    readonly revision: number;
  }

  const OFFERED: Offer = {
    toolsStatus: "disconnected",
    serverId: SERVER_ID,
    updatedAt: "2026-12-19T00:00:00.000Z",
    eventsStatus: "disconnected",
    installId: "77777777-7777-4777-8777-777777777777",
    generation: "88888888-8888-4888-8888-888888888888",
    revision: 3,
  };
  const OTHER_ID = "99999999-9999-4999-8999-999999999999";
  const target = connectorKey(ENVIRONMENT_ID, "atlassian", null);

  function offerRow(offer: Offer): EnvironmentConnectorSummary {
    const { serverId, installId } = offer;
    return {
      catalogueId: "atlassian",
      tools: { status: offer.toolsStatus, serverId },
      events: {
        status: offer.eventsStatus,
        installs: [
          {
            id: installId,
            environmentId: ENVIRONMENT_ID,
            provider: "jira",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: offer.eventsStatus,
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: { serverId, updatedAt: offer.updatedAt },
        install: {
          installKey: installId,
          ownershipGeneration: offer.generation,
          credentialRevision: offer.revision,
        },
      },
    };
  }

  const offered = offerRow(OFFERED);
  const moved = (change: Partial<Offer>) => [
    offerRow({ ...OFFERED, ...change }),
  ];

  /** Presses Connect on the offered row while the start's own read finds `admittedRows`. */
  async function pressOver(
    admittedRows: readonly EnvironmentConnectorSummary[],
  ) {
    const test = harness({ row: offered, admittedRows });
    await beginConnector({ ...test.press, name: "Atlassian" }, test.runtime);
    return test;
  }

  it("starts when its own read finds it unchanged", async () => {
    const test = await pressOver([offered]);

    expect(returnView(target)?.state.kind).toBe("waiting");
    expect(test.writes).toContain(`open:${LAUNCH_NONCE}`);
  });

  it.each([
    { change: "the service was removed", admittedRows: [] },
    {
      change: "tools are no longer offered",
      admittedRows: [{ ...offered, tools: null }],
    },
    {
      change: "events are no longer offered",
      admittedRows: [
        {
          ...offered,
          events: null,
        },
      ],
    },
    {
      change: "the tools status moved",
      admittedRows: moved({ toolsStatus: "connected" }),
    },
    {
      change: "the events status moved",
      admittedRows: moved({ eventsStatus: "awaiting_approval" }),
    },
    {
      change: "the tools server moved",
      admittedRows: moved({ serverId: OTHER_ID }),
    },
    {
      change: "the tools revision moved",
      admittedRows: moved({ updatedAt: "2026-12-19T00:05:00.000Z" }),
    },
    {
      change: "the install moved",
      admittedRows: moved({ installId: OTHER_ID }),
    },
    {
      change: "the install's ownership moved",
      admittedRows: moved({ generation: OTHER_ID }),
    },
    {
      change: "the install's revision moved",
      admittedRows: moved({ revision: 4 }),
    },
  ])(
    "refuses with the changed line and sends nothing when $change",
    async ({ admittedRows }) => {
      const test = await pressOver(admittedRows);

      await waitForBroker(() =>
        expect(returnView(target)?.line).toBe(
          "This connector changed. Try again.",
        ),
      );
      expect(test.requests.map(({ path }) => path.split("/").at(-1))).toEqual([
        "connector-services",
      ]);
      expect(test.writes).toEqual(["refresh:false"]);
    },
  );
});

describe("the reread before a Try again line", () => {
  const refusedWith = (code: string) => ({
    status: 409,
    body: { statusCode: 409, error: "refused", code },
  });

  it.each([
    { code: "revision_conflict", line: "This connector changed. Try again." },
    {
      code: "connector_not_ready",
      line: "This connector isn’t ready to connect. Try again.",
    },
  ])(
    "ignores a Cancel, a late return and a second press for $code, then shows its line",
    async ({ code, line }) => {
      const gate = Promise.withResolvers<void>();
      const test = harness({
        prepareAnswer: refusedWith(code),
        rereadGate: gate.promise,
      });
      const refused = vi.fn<ConnectorPress["refused"]>();
      const press = { ...test.press, refused };
      await beginConnector(press, test.runtime);
      const sent = test.requests.length;

      const rereading = returnView(key);
      if (rereading === null) throw new Error("The attempt is gone.");
      expect(rereading.state.kind).toBe("rereading");
      expect(rereading.line).toBeNull();
      returnActions(rereading).cancel();
      const attemptId = test.requests
        .map(({ body }) => bodyField(body, "attemptId"))
        .find((id) => id !== null);
      // The window knows the ended attempt, and its late return does nothing.
      expect(
        deliverConnectorReturn({
          attemptId: attemptId ?? "",
          receipt: "R".repeat(43),
        }),
      ).toBe(true);
      await beginConnector(press, test.runtime);
      expect(returnView(key)).toBe(rereading);
      expect(refused).not.toHaveBeenCalled();

      gate.resolve();
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("failed"),
      );
      expect(returnView(key)?.line).toBe(line);
      expect(refused).toHaveBeenCalledExactlyOnceWith(
        code,
        null,
        returnView(key),
      );
      expect(test.requests).toHaveLength(sent);
    },
  );

  it("shows the line when the reread itself fails", async () => {
    const test = harness({
      prepareAnswer: refusedWith("revision_conflict"),
      get rereadGate() {
        return Promise.reject(new Error("The reread failed."));
      },
    });
    await beginConnector(test.press, test.runtime);

    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
    expect(returnView(key)?.line).toBe("This connector changed. Try again.");
  });

  it("hands Copy link back while the reread is still held", async () => {
    const gate = Promise.withResolvers<void>();
    const test = harness({
      relaunchAnswer: refusedWith("connector_state_expired"),
      statusResult: {
        kind: "refused",
        code: "revision_conflict",
        reason: null,
      },
      rereadGate: gate.promise,
    });
    const copied = vi.fn<(nonce: string | null) => void>();
    await beginConnector(test.press, {
      ...test.runtime,
      copyLaunch: async (nonce) => copied(await nonce),
    });
    const waiting = returnView(key);
    if (waiting === null) throw new Error("The attempt is gone.");

    returnActions(waiting).submit({ kind: "copy" });

    await waitForBroker(() => expect(copied).toHaveBeenCalledWith(null));
    expect(returnView(key)?.state.kind).toBe("rereading");
    gate.resolve();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
  });

  it("still reports a start refused after its press went stale", async () => {
    let current = true;
    const test = harness({
      onStart: () => {
        current = false;
      },
      startAnswer: refusedWith("revision_conflict"),
    });
    await beginConnector(
      { ...test.press, current: () => current },
      test.runtime,
    );

    await waitForBroker(() =>
      expect(returnView(key)?.line).toBe("This connector changed. Try again."),
    );
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });
});

// Any web page can open the link this comes from.
describe("the return page's Try again", () => {
  const tryAgain = (attemptId: string) =>
    deliverConnectorReturn({ attemptId, receipt: null });

  function retryable() {
    const options: {
      statusResult: unknown;
      otherAttemptIds: readonly string[];
    } = { statusResult: { kind: "waiting" }, otherAttemptIds: [] };
    const test = harness(options);
    /** The server ends the open attempt, and a read finds that out. */
    const end = async () => {
      options.statusResult = DENIED;
      refreshConnectorReturns();
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("failed"),
      );
      await settled(test);
      options.statusResult = { kind: "waiting" };
    };
    const startedAgain = async (prepares: number) => {
      await waitForBroker(() =>
        expect(returnView(key)?.state.kind).toBe("waiting"),
      );
      await settled(test);
      expect(sentTo(test, "/prepare")).toHaveLength(prepares);
      expect(sentTo(test, "/start")).toHaveLength(prepares);
    };
    return { test, options, end, startedAgain };
  }

  async function ended() {
    const fixture = retryable();
    await beginConnector(fixture.test.press, fixture.test.runtime);
    const attemptId = preparedAttempt(fixture.test);
    await fixture.end();
    return { ...fixture, attemptId };
  }

  it("starts nothing for an attempt this window never started", async () => {
    const { test } = await ended();
    const sent = test.requests.length;

    expect(tryAgain("99999999-9999-4999-8999-999999999999")).toBe(false);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
    expect(returnView(key)?.state.kind).toBe("failed");
  });

  it("starts the same connector again once, even after that attempt ends too", async () => {
    const { test, attemptId, end, startedAgain } = await ended();

    expect(tryAgain(attemptId)).toBe(true);
    await startedAgain(2);
    const second = preparedAttempt(test);
    expect(second).not.toBe(attemptId);
    expect(sentTo(test, "/prepare").at(-1)?.body).toMatchObject({
      selection: { catalogueId: "slack" },
    });

    await end();
    const sent = test.requests.length;
    expect(tryAgain(attemptId)).toBe(true);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
    expect(returnView(key)?.state.kind).toBe("failed");

    // The second attempt's own page still has its one try.
    expect(tryAgain(second)).toBe(true);
    await startedAgain(3);
  });

  it("is used up by any later attempt for the connector", async () => {
    const { test, attemptId, end } = await ended();
    await beginConnector(test.press, test.runtime);
    await end();
    const sent = test.requests.length;

    expect(tryAgain(attemptId)).toBe(true);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
  });

  it("still works after the failed row is dismissed", async () => {
    const { attemptId, startedAgain } = await ended();
    const view = returnView(key);
    if (view === null) throw new Error("The attempt is gone.");
    dismissFailedReturn(view);
    expect(returnView(key)).toBeNull();

    expect(tryAgain(attemptId)).toBe(true);
    await startedAgain(2);
  });

  it("starts nothing for a connector connected since", async () => {
    const options: { startResult: unknown; readbackRow?: typeof row } = {
      startResult: DENIED,
    };
    const test = harness(options);
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);
    options.readbackRow = installRow("77777777-7777-4777-8777-777777777777", 3);
    const written = test.writes.length;

    expect(tryAgain(attemptId)).toBe(true);
    await settled(test);
    expect(sentTo(test, "/prepare")).toHaveLength(1);
    expect(sentTo(test, "/start")).toHaveLength(1);
    expect(returnView(key)).toBeNull();
    // The list reads the connector again, so its row says it is connected.
    expect(test.writes.slice(written)).toEqual(["refresh:true"]);
  });

  it("starts nothing for a receipt of an ended attempt", async () => {
    const { test, attemptId } = await ended();
    const sent = test.requests.length;

    expect(deliverConnectorReturn({ attemptId, receipt: "A".repeat(43) })).toBe(
      true,
    );
    await settled(test);
    expect(test.requests).toHaveLength(sent);
  });

  it("starts nothing once the sign-in that started the attempt ends", async () => {
    const { test, attemptId } = await ended();
    const sent = test.requests.length;
    test.live.value = false;

    expect(tryAgain(attemptId)).toBe(false);
    retireSignedOutConnections();
    expect(ownedAttempts()).toEqual([]);
    test.live.value = true;
    expect(tryAgain(attemptId)).toBe(false);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
  });

  it("forgets an ended attempt a day after its deadline", async () => {
    vi.useFakeTimers({ now: 0 });
    const test = harness({ startResult: DENIED, expiresAtMs: 60_000 });
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);
    expect(returnView(key)?.state.kind).toBe("failed");
    const sent = test.requests.length;

    await advance(86_400_000 + 59_000);
    expect(ownedAttempts()).toEqual([attemptId]);
    await advance(2_000);
    expect(ownedAttempts()).toEqual([]);
    expect(tryAgain(attemptId)).toBe(false);
    await advance(0);
    expect(test.requests).toHaveLength(sent);
  });

  it("reads an open attempt first and leaves it alone while the server has it", async () => {
    const { test, end } = retryable();
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);
    const sent = test.requests.length;

    expect(tryAgain(attemptId)).toBe(true);
    await waitForBroker(() => expect(sentTo(test, "/status")).toHaveLength(1));
    await settled(test);
    expect(test.requests).toHaveLength(sent + 1);
    expect(returnView(key)?.state.kind).toBe("waiting");

    // The press is spent: an end found later starts nothing by itself.
    await end();
    expect(sentTo(test, "/prepare")).toHaveLength(1);
  });

  it.each([{ kind: "cancelled" }, DENIED])(
    "starts an open attempt again once the server says it ended: $kind",
    async (result) => {
      const { test, options, startedAgain } = retryable();
      await beginConnector(test.press, test.runtime);
      const attemptId = preparedAttempt(test);
      const sent = test.requests.length;
      options.statusResult = result;

      expect(tryAgain(attemptId)).toBe(true);
      await startedAgain(2);
      expect(test.requests.at(sent)?.path).toMatch(
        new RegExp(`/${attemptId}/status$`),
      );
      expect(preparedAttempt(test)).not.toBe(attemptId);
      expect(sentTo(test, "/cancel")).toEqual([]);
    },
  );

  it("starts nothing while another attempt for the connector is open", async () => {
    const earlier = "66666666-6666-4666-8666-666666666666";
    const test = harness({
      statusResults: new Map([[earlier, DENIED]]),
      otherAttemptIds: [earlier],
    });
    for (const attemptId of [earlier, ATTEMPT_ID])
      test.store.records.set(attemptId, slackRecord(attemptId, expiry()));
    await restoreConnectorReturns(test.runtime, test.press.cloud);
    await settled(test);
    const waiting = returnView(key);
    expect(waiting?.state.kind).toBe("waiting");
    const sent = test.requests.length;

    expect(tryAgain(earlier)).toBe(true);
    await settled(test);
    expect(test.requests).toHaveLength(sent);
    expect(returnView(key)).toBe(waiting);
  });
});

describe("Open the page again and Copy link", () => {
  function viewNow(): ReturnView {
    const view = returnView(key);
    if (view === null) throw new Error("The attempt is gone.");
    return view;
  }

  const press = {
    copy: () => returnActions(viewNow()).submit({ kind: "copy" }),
    open: () => returnActions(viewNow()).openAgain(),
  };

  it("gets a new link for the same attempt, five times between the two", async () => {
    const test = harness({});
    await beginConnector(test.press, test.runtime);
    const attemptId = preparedAttempt(test);

    const presses = ["open", "copy", "open", "copy", "open"] as const;
    for (const [index, kind] of presses.entries()) {
      press[kind]();
      await settled(test);
      expect(sentTo(test, "/relaunch")).toHaveLength(index + 1);
    }
    expect(
      test.writes.filter((write) => write.startsWith("open:")),
    ).toHaveLength(4);
    expect(
      test.writes.filter((write) => write.startsWith("copy:")),
    ).toHaveLength(2);
    expect(viewNow().copyLimit).toBe(true);
    press.open();
    press.copy();
    await settled(test);

    expect(
      sentTo(test, "/relaunch").map(({ path }) => path.split("/").at(-2)),
    ).toEqual(presses.map(() => attemptId));
    expect(sentTo(test, "/prepare")).toHaveLength(1);
    expect(sentTo(test, "/start")).toHaveLength(1);
  });

  it.each([
    {
      kind: "open",
      code: "connector_return_limited",
      line: "Connecting is temporarily unavailable. Try again in a few minutes.",
    },
    {
      kind: "copy",
      code: "revision_conflict",
      line: "Finish connecting in the browser where you started.",
    },
    {
      kind: "open",
      code: "revision_conflict",
      line: "Finish connecting in the browser where you started.",
    },
  ] as const)(
    "leaves the attempt waiting when $kind is refused with $code",
    async ({ kind, code, line }) => {
      const test = harness({
        relaunchAnswer: {
          status: 409,
          body: { statusCode: 409, error: "refused", code },
        },
      });
      await beginConnector(test.press, test.runtime);

      press[kind]();
      await settled(test);

      expect(viewNow()).toMatchObject({
        state: { kind: "waiting" },
        busy: false,
        line,
      });
      expect(sentTo(test, "/cancel")).toEqual([]);
      expect(test.store.records.size).toBe(1);
    },
  );

  it("says the browser didn't open until a later open does", async () => {
    const test = harness({});
    let opens = false;
    const runtime: ConnectorRuntime = {
      ...test.runtime,
      openLaunch: () =>
        opens ? Promise.resolve(true) : Promise.reject(new Error("no browser")),
    };
    await beginConnector(test.press, runtime);
    expect(viewNow()).toMatchObject({
      state: { kind: "waiting" },
      browserFailed: true,
    });

    opens = true;
    press.open();
    await settled(test);
    expect(viewNow()).toMatchObject({
      state: { kind: "waiting" },
      browserFailed: false,
    });
    expect(sentTo(test, "/prepare")).toHaveLength(1);
  });
});

describe("Start again", () => {
  it("cancels this attempt and starts exactly one new one", async () => {
    const { test, view, startedOnce } = await startedSlack({});

    returnActions(view()).restart();
    await startedOnce();

    expect(sentTo(test, "/cancel")).toHaveLength(1);
    expect(view().state.kind).toBe("waiting");
  });

  it("starts one new attempt though a status read was on its way", async () => {
    const read = held();
    const cancel = held();
    const { test, view, startedOnce } = await startedSlack({
      statusGate: read.promise,
      cancelGate: cancel.promise,
    });
    refreshConnectorReturns();
    await waitForBroker(() => expect(sentTo(test, "/status")).toHaveLength(1));

    returnActions(view()).restart();
    await waitForBroker(() => expect(sentTo(test, "/cancel")).toHaveLength(1));
    read.resolve();
    // The app has taken the read's answer in: only the cancel is still out.
    await waitForBroker(() => expect(test.runtime.client.isMutating()).toBe(1));
    cancel.resolve();
    await startedOnce();

    expect(sentTo(test, "/cancel")).toHaveLength(1);
  });
});

describe("a Try again that arrives while the app can't act on it", () => {
  const tryAgain = (attemptId: string) =>
    deliverConnectorReturn({ attemptId, receipt: null });

  it("waits for a Copy link on its way, then reads and starts once", async () => {
    const link = held();
    const { test, wire, attemptId, view, startedOnce } = await startedSlack({
      relaunchGate: link.promise,
    });
    returnActions(view()).submit({ kind: "copy" });
    await waitForBroker(() =>
      expect(sentTo(test, "/relaunch")).toHaveLength(1),
    );

    expect(tryAgain(attemptId)).toBe(true);
    expect(sentTo(test, "/status")).toEqual([]);
    wire.statusResult = DENIED;
    link.resolve();
    await startedOnce();
  });

  it("waits for a typed code being checked, then reads and starts once", async () => {
    const checking = held();
    const { test, wire, attemptId, view, startedOnce } = await startedSlack({
      previewGate: checking.promise,
    });
    returnActions(view()).preview(
      "ABCDEFGH",
      () => true,
      () => undefined,
    );
    await waitForBroker(() => expect(sentTo(test, "/preview")).toHaveLength(1));

    expect(tryAgain(attemptId)).toBe(true);
    wire.statusResult = DENIED;
    checking.resolve();
    await startedOnce();
  });

  it.each(["the automatic read", "Refresh"])(
    "holds over a lost status read until %s says it ended",
    async (by) => {
      vi.useFakeTimers({ now: 0 });
      const { test, attemptId, view } = await startedSlack({
        statusFailures: ["lost"],
        statusResult: DENIED,
      });

      expect(tryAgain(attemptId)).toBe(true);
      await advance(0);
      expect(view().state.kind).toBe("pending");
      expect(sentTo(test, "/prepare")).toHaveLength(1);

      if (by === "Refresh") {
        returnActions(view()).refresh();
        await advance(0);
      } else {
        await advance(3_000);
      }
      await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
      expect(sentTo(test, "/status")).toHaveLength(2);
      expect(sentTo(test, "/prepare")).toHaveLength(2);
    },
  );

  it("holds over a read that finds the claim undecided, and starts once when it ended", async () => {
    vi.useFakeTimers({ now: 0 });
    const { test, wire, attemptId, view } = await startedSlack({
      statusResult: { kind: "pending" },
    });

    expect(tryAgain(attemptId)).toBe(true);
    await advance(0);
    expect(view().state.kind).toBe("pending");
    expect(sentTo(test, "/prepare")).toHaveLength(1);

    wire.statusResult = { kind: "cancelled" };
    await advance(3_000);
    await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
    expect(sentTo(test, "/prepare")).toHaveLength(2);
  });

  it("starts once after the reread that follows a changed connector", async () => {
    const reread = held();
    const { test, wire, attemptId, view, startedOnce } = await startedSlack({
      rereadGate: reread.promise,
    });
    wire.statusResult = {
      kind: "refused",
      code: "revision_conflict",
      reason: null,
    };
    refreshConnectorReturns();
    await waitForBroker(() => expect(view().state.kind).toBe("rereading"));

    expect(tryAgain(attemptId)).toBe(true);
    expect(sentTo(test, "/prepare")).toHaveLength(1);
    wire.statusResult = { kind: "waiting" };
    reread.resolve();
    await startedOnce();
  });

  it("is dropped by Cancel", async () => {
    const link = held();
    const { test, attemptId, view } = await startedSlack({
      relaunchGate: link.promise,
    });
    returnActions(view()).submit({ kind: "copy" });
    await waitForBroker(() =>
      expect(sentTo(test, "/relaunch")).toHaveLength(1),
    );
    expect(tryAgain(attemptId)).toBe(true);

    returnActions(view()).cancel();
    link.resolve();
    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await settled(test);

    expect(sentTo(test, "/cancel")).toHaveLength(1);
    expect(sentTo(test, "/prepare")).toHaveLength(1);
  });
});

describe("Try again after the app restarted", () => {
  const BOTS = installRow("77777777-7777-4777-8777-777777777777", 3);
  const WITH_TOOLS: EnvironmentConnectorSummary = {
    ...BOTS,
    tools: { status: "connected", serverId: SERVER_ID },
    actionSnapshot: {
      ...BOTS.actionSnapshot,
      tools: { serverId: SERVER_ID, updatedAt: "2026-12-12T08:30:00.000Z" },
    },
  };

  /** A saved attempt the server has since refused, then its page's Try again. */
  async function retried(
    service: EnvironmentConnectorSummary,
    part: "events" | "combined",
    events: "connected" | "disconnected",
    statusResult: unknown,
  ) {
    const test = harness({ row: service, statusResult });
    const saved = slackRecord(ATTEMPT_ID, expiry());
    test.store.records.set(ATTEMPT_ID, {
      ...saved,
      selection: {
        ...saved.selection,
        part,
        offer: { tools: service.tools?.status ?? null, events },
        actionSnapshot: service.actionSnapshot,
      },
    });
    await restoreConnectorReturns(test.runtime, test.press.cloud);
    await settled(test);
    expect(
      deliverConnectorReturn({ attemptId: ATTEMPT_ID, receipt: null }),
    ).toBe(true);
    await settled(test);
    return test;
  }

  it.each([
    { part: "events", service: BOTS },
    { part: "combined", service: WITH_TOOLS },
  ] as const)(
    "starts a reconnect again though Slack reads as connected: $part",
    async ({ part, service }) => {
      const test = await retried(service, part, "connected", DENIED);

      await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(1));
      expect(sentTo(test, "/prepare")).toHaveLength(1);
    },
  );

  it.each([
    { name: "failed", result: DENIED },
    {
      name: "expired",
      result: {
        kind: "refused",
        code: "connector_state_expired",
        reason: null,
      },
    },
  ])(
    "lets a fresh first connection replace a $name plain attempt",
    async ({ result }) => {
      const test = await retried(BOTS, "events", "disconnected", result);

      expect(sentTo(test, "/prepare")).toEqual([]);
      expect(sentTo(test, "/start")).toEqual([]);
      expect(returnView(key)).toBeNull();
    },
  );
});

describe("waiting bots and followers on an open attempt", () => {
  const BOT_A: ConnectorBotKey = {
    taskId: "task-1",
    botOwnerKey: "owner-1",
    botChatId: "chat-1",
  };
  const BOT_B: ConnectorBotKey = {
    taskId: "task-1",
    botOwnerKey: "owner-2",
    botChatId: "chat-2",
  };
  const COMMITTED = installRow("77777777-7777-4777-8777-777777777777", 3);

  const offered = { ...row, catalogueId: "gitlab" } as const;
  const alreadyConnected: EnvironmentConnectorSummary = {
    ...offered,
    events: {
      status: "connected",
      installs: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          environmentId: ENVIRONMENT_ID,
          provider: "gitlab",
          vendorAccountId: "another-gitlab-account",
          vendorAccountLabel: "Another account",
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: COMMITTED.actionSnapshot,
  };
  const gitlabKey = connectorKey(ENVIRONMENT_ID, "gitlab", null);
  const capabilities = {
    ...DEFAULT_CAPABILITIES,
    providers: ["gitlab"],
    fixedMcpCatalogueIds: [],
  };

  it.each(["direct", "following Settings"])(
    "keeps a GitLab bot waiting through another account's fresh connected read (%s)",
    async (way) => {
      const active = watchServiceReads();
      const test = harness({ row: offered, capabilities });
      const press = { ...test.press, name: "GitLab" };
      const ended = vi.fn<NonNullable<ConnectorPress["ended"]>>();
      if (way === "following Settings") {
        await beginConnector(press, test.runtime);
        expect(active.size).toBe(1);
      }
      await beginConnector({ ...press, bot: BOT_A, ended }, test.runtime);
      await settled(test);
      expect(returnView(gitlabKey)?.state.kind).toBe("waiting");
      for (const listener of active)
        listener(test.runtime.client, ENVIRONMENT_ID, VIEWER_ID, {
          connectors: [alreadyConnected],
        });
      expect(ended).not.toHaveBeenCalled();
      expect(returnView(gitlabKey)?.state.kind).toBe("waiting");
      expect(returnView(gitlabKey)?.bots).toEqual([BOT_A]);
    },
  );

  it("refuses initial GitLab admission when the fresh row is already connected, without ending the bot as connected", async () => {
    const test = harness({ row: alreadyConnected, capabilities });
    const ended = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const refused = vi.fn<ConnectorPress["refused"]>();

    await beginConnector(
      {
        ...test.press,
        name: "GitLab",
        bot: BOT_A,
        ended,
        refused,
      },
      test.runtime,
    );

    await settled(test);
    expect(refused).toHaveBeenCalledWith(
      "revision_conflict",
      null,
      expect.objectContaining({ state: { kind: "failed" } }),
    );
    expect(ended).not.toHaveBeenCalled();
    expect(sentTo(test, "/prepare")).toEqual([]);
    expect(sentTo(test, "/start")).toEqual([]);
  });

  it.each(["direct", "following Settings"])(
    "does not end a GitLab bot as connected when Try again finds another account (%s)",
    async (way) => {
      const liveOptions: {
        statusResult?: unknown;
        readbackRow?: EnvironmentConnectorSummary;
        row: EnvironmentConnectorSummary;
        capabilities: unknown;
      } = { row: offered, capabilities };
      const test = harness(liveOptions);
      const ended = vi.fn<NonNullable<ConnectorPress["ended"]>>();
      const refused = vi.fn<ConnectorPress["refused"]>();
      if (way === "following Settings")
        await beginConnector({ ...test.press, name: "GitLab" }, test.runtime);
      await beginConnector(
        { ...test.press, name: "GitLab", bot: BOT_A, ended, refused },
        test.runtime,
      );
      // Joining the Settings attempt starts a status read. Let it finish so
      // the refresh below is not folded into that earlier read.
      await settled(test);
      liveOptions.statusResult = DENIED;
      act(() => refreshConnectorReturns());
      await waitForBroker(() =>
        expect(returnView(gitlabKey)?.state.kind).toBe("failed"),
      );
      const failed = returnView(gitlabKey);
      if (failed === null) throw new Error("The failed GitLab attempt is gone");

      liveOptions.readbackRow = alreadyConnected;
      const preparesBefore = sentTo(test, "/prepare").length;
      const startsBefore = sentTo(test, "/start").length;

      returnActions(failed).again();
      await settled(test);
      expect(ended).not.toHaveBeenCalled();
      expect(refused).toHaveBeenLastCalledWith(
        "revision_conflict",
        null,
        expect.objectContaining({ state: { kind: "failed" } }),
      );
      expect(sentTo(test, "/prepare")).toHaveLength(preparesBefore);
      expect(sentTo(test, "/start")).toHaveLength(startsBefore);
    },
  );

  async function finishConnected(
    test: Harness,
    wire: {
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    },
  ): Promise<void> {
    await settled(test);
    wire.readbackRow = COMMITTED;
    wire.redeemResult = {
      kind: "connected",
      actionSnapshot: COMMITTED.actionSnapshot,
      githubLink: null,
    };
    expect(
      deliverConnectorReturn({
        attemptId: preparedAttempt(test),
        receipt: "A".repeat(43),
      }),
    ).toBe(true);
    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await settled(test);
  }

  it("tells a bot press it connected after its settings closed, and not a closed press without a bot", async () => {
    const wire: {
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    } = {};
    const test = harness(wire);
    let open = true;
    const botEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const pageEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_A,
        ended: botEnded,
      },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        ended: pageEnded,
      },
      test.runtime,
    );
    open = false;

    await finishConnected(test, wire);

    expect(botEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
    expect(pageEnded).not.toHaveBeenCalled();
  });

  it("joins a second bot onto the open attempt with one browser launch, and tells both when connected", async () => {
    const wire: {
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    } = {};
    const test = harness(wire);
    const firstEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const secondEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      { ...test.press, bot: BOT_A, ended: firstEnded },
      test.runtime,
    );
    await beginConnector(
      { ...test.press, bot: BOT_B, ended: secondEnded },
      test.runtime,
    );

    expect(returnView(key)?.bots).toEqual([BOT_A, BOT_B]);
    expect(
      test.writes.filter((write) => write.startsWith("open:")),
    ).toHaveLength(1);
    expect(sentTo(test, "/start")).toHaveLength(1);

    await finishConnected(test, wire);

    expect(firstEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
    expect(secondEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
  });

  it("tells every waiting bot when the open attempt is cancelled after settings closed", async () => {
    const test = harness({});
    let open = true;
    const firstEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const secondEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_A,
        ended: firstEnded,
      },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_B,
        ended: secondEnded,
      },
      test.runtime,
    );
    await settled(test);
    open = false;
    const waiting = returnView(key);
    if (waiting === null) throw new Error("The attempt is gone.");

    returnActions(waiting).cancel();
    await waitForBroker(() => expect(returnView(key)).toBeNull());
    await settled(test);

    expect(firstEnded).toHaveBeenCalledExactlyOnceWith("cancelled", true);
    expect(secondEnded).toHaveBeenCalledExactlyOnceWith("cancelled", true);
  });

  it("tells a live follower why the attempt failed, and skips a closed follower", async () => {
    const { test, wire } = await startedSlack({});
    let closedFollowerOpen = true;
    const openRefused = vi.fn<ConnectorPress["refused"]>();
    const closedRefused = vi.fn<ConnectorPress["refused"]>();
    await beginConnector(
      { ...test.press, lifetime: () => true, refused: openRefused },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => closedFollowerOpen,
        refused: closedRefused,
      },
      test.runtime,
    );
    await settled(test);
    closedFollowerOpen = false;

    wire.statusResult = DENIED;
    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
    await settled(test);

    expect(openRefused).toHaveBeenCalledExactlyOnceWith(
      "connector_access_denied",
      null,
      returnView(key),
    );
    expect(closedRefused).not.toHaveBeenCalled();
  });

  it("keeps the waiting bots across Try again on a failed attempt and tells them when the retry connects", async () => {
    const wire: {
      statusResult?: unknown;
      readbackRow?: EnvironmentConnectorSummary;
      redeemResult?: unknown;
    } = {};
    const test = harness(wire);
    let open = true;
    const firstEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    const secondEnded = vi.fn<NonNullable<ConnectorPress["ended"]>>();
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_A,
        ended: firstEnded,
      },
      test.runtime,
    );
    await beginConnector(
      {
        ...test.press,
        lifetime: () => open,
        bot: BOT_B,
        ended: secondEnded,
      },
      test.runtime,
    );
    await settled(test);
    open = false;

    wire.statusResult = DENIED;
    refreshConnectorReturns();
    await waitForBroker(() =>
      expect(returnView(key)?.state.kind).toBe("failed"),
    );
    await settled(test);
    const failed = returnView(key);
    if (failed === null) throw new Error("The failed attempt is gone.");

    wire.statusResult = { kind: "waiting" };
    returnActions(failed).again();
    await waitForBroker(() => expect(sentTo(test, "/start")).toHaveLength(2));
    await settled(test);
    expect(returnView(key)?.bots).toEqual([BOT_A, BOT_B]);

    await finishConnected(test, wire);

    expect(firstEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
    expect(secondEnded).toHaveBeenCalledExactlyOnceWith("connected", false);
  });
});

describe("adding a bot to another Discord server", () => {
  const firstKey = "77777777-7777-4777-8777-777777777777";
  const secondKey = "99999999-9999-4999-8999-999999999999";
  const trip = {
    bot: { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "chat-1" },
    waitingId: "55555555-5555-4555-8555-555555555555",
    botName: "Triage Bot",
    serverId: null,
  };
  const capabilities = {
    version: 1,
    providers: ["discord"],
    fixedMcpCatalogueIds: [],
  };

  function install(installKey: string) {
    return {
      installKey,
      ownershipGeneration: "88888888-8888-4888-8888-888888888888",
      credentialRevision: 1,
    };
  }

  /** Discord's row, which names one of the servers connected. */
  function discordRow(installKey: string): EnvironmentConnectorSummary {
    return {
      catalogueId: "discord",
      tools: null,
      events: {
        status: "connected",
        installs: [
          {
            id: installKey,
            environmentId: ENVIRONMENT_ID,
            provider: "discord",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "connected",
            statusReason: null,
          },
        ],
      },
      actionSnapshot: { tools: null, install: install(installKey) },
    };
  }

  function anotherServer(
    test: Harness,
    server: {
      readonly install: DiscordServer["install"];
      readonly state: "connected" | "removed";
    } | null,
  ): ConnectorPress {
    return {
      ...test.press,
      name: "Discord",
      target: {
        kind: "service",
        row: discordRow(firstKey),
        reconnect: true,
        discord: { server, trip },
      },
    };
  }

  function preparedBody(test: Harness): unknown {
    return test.requests.find(({ path }) => path.endsWith("/discord/prepare"))
      ?.body;
  }

  // The row says "connected" about the first server throughout.
  it.each([
    { page: "a new server", server: null, events: "disconnected" },
    {
      page: "a removed server",
      server: { install: install(secondKey), state: "removed" as const },
      events: "disconnected",
    },
    {
      page: "a connected server",
      server: { install: install(secondKey), state: "connected" as const },
      events: "connected",
    },
  ])(
    "tells Discord's page the bot and how $page stands, and saves neither the bot",
    async ({ server, events }) => {
      const test = harness({
        row: discordRow(firstKey),
        capabilities: { ...capabilities, discordBots: true },
      });

      await beginConnector(anotherServer(test, server), test.runtime);

      expect(preparedBody(test)).toMatchObject({
        selection: {
          catalogueId: "discord",
          part: "events",
          offer: { tools: null, events },
          actionSnapshot: { tools: null, install: server?.install ?? null },
          discord: { waitingId: trip.waitingId, botName: trip.botName },
        },
      });
      const saved = [...test.store.records.values()].at(0);
      expect(saved?.selection.catalogueId).toBe("discord");
      expect(saved?.selection).not.toHaveProperty("discord");
    },
  );

  it.each([
    { page: "a new server", install: null, events: "disconnected" as const },
    {
      page: "a removed server",
      install: install(secondKey),
      events: "disconnected" as const,
    },
    {
      page: "a connected server",
      install: install(secondKey),
      events: "connected" as const,
    },
  ])(
    "starts the page for $page again after a restart found it failed",
    async ({ install: saved, events }) => {
      const test = harness({
        row: discordRow(firstKey),
        capabilities: { ...capabilities, discordBots: true },
        statusResult: {
          kind: "refused",
          code: "connector_access_denied",
          reason: null,
        },
      });
      test.store.records.set(ATTEMPT_ID, {
        ...slackRecord(ATTEMPT_ID, expiry()),
        provider: "discord",
        selection: {
          catalogueId: "discord",
          part: "events",
          serverId: null,
          offer: { tools: null, events },
          actionSnapshot: { tools: null, install: saved },
        },
      });
      const discordKey = connectorKey(ENVIRONMENT_ID, "discord", null);
      await restoreConnectorReturns(test.runtime, test.press.cloud);
      await waitForBroker(() =>
        expect(returnView(discordKey)?.state.kind).toBe("failed"),
      );
      const failed = returnView(discordKey);
      if (failed === null) throw new Error("the attempt has no view");
      // Which of the environment's servers the row to show it in is.
      expect(failed.discordInstall).toBe(saved?.installKey ?? null);

      act(() => returnActions(failed).again());

      await waitForBroker(() =>
        expect(preparedBody(test)).toMatchObject({
          selection: {
            catalogueId: "discord",
            offer: { tools: null, events },
            actionSnapshot: { tools: null, install: saved },
          },
        }),
      );
    },
  );

  it("opens nothing on a service that would replace the first server", async () => {
    const test = harness({ row: discordRow(firstKey), capabilities });
    const refused = vi.fn();

    await beginConnector(
      { ...anotherServer(test, null), refused },
      test.runtime,
    );

    // With the failed view, which the row draws.
    expect(refused).toHaveBeenCalledWith(
      "connector_return_unavailable",
      null,
      expect.objectContaining({ state: { kind: "failed" } }),
    );
    expect(
      test.requests.filter(({ path }) => path.endsWith("/prepare")),
    ).toEqual([]);
    expect(test.writes.filter((write) => write.startsWith("open:"))).toEqual(
      [],
    );
  });

  it("ends the trip on a server the row does not name", async () => {
    const test = harness({
      row: discordRow(firstKey),
      // The row read back names one server, which needn't be the new one.
      readbackRow: discordRow(firstKey),
      capabilities: { ...capabilities, discordBots: true },
      startResult: {
        kind: "connected",
        actionSnapshot: { tools: null, install: install(secondKey) },
        githubLink: null,
      },
    });
    const ended = vi.fn();

    await beginConnector({ ...anotherServer(test, null), ended }, test.runtime);

    expect(ended).toHaveBeenCalledWith("connected", false);
    expect(
      returnView(connectorKey(ENVIRONMENT_ID, "discord", null)),
    ).toBeNull();
  });

  it("reads the servers before the trip ends, whichever page it began on", async () => {
    const test = harness({
      row: discordRow(firstKey),
      readbackRow: discordRow(firstKey),
      capabilities: { ...capabilities, discordBots: true },
      startResult: {
        kind: "connected",
        actionSnapshot: { tools: null, install: install(secondKey) },
        githubLink: null,
      },
    });

    await beginConnector(
      { ...anotherServer(test, null), needsBots: false },
      test.runtime,
    );

    expect(test.writes).toContain("refresh:true");
    expect(test.writes).not.toContain("refresh:started");
  });
});

describe("a trip for bots' own Teams apps", () => {
  const TEAMS_KEY = connectorKey(ENVIRONMENT_ID, "teams", null);
  const TEAMS_ROW: EnvironmentConnectorSummary = {
    catalogueId: "teams",
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: { tools: null, install: null },
  };
  const BOT_ADDRESS = "bot-address-1";

  function teamsTrip(
    teamsOwnApps: boolean,
    statusResult: { readonly kind: string } | undefined,
  ) {
    const test = harness({
      row: TEAMS_ROW,
      capabilities: {
        version: 1,
        providers: ["teams"],
        fixedMcpCatalogueIds: [],
        teamsOwnApps,
      },
      statusResult,
    });
    const press: ConnectorPress = {
      ...test.press,
      name: "Teams",
      target: { kind: "teams", approval: "full", botAddress: BOT_ADDRESS },
      // As Settings presses it. The row there is drawn from the bots anyway.
      needsBots: false,
    };
    return { test, press };
  }

  async function readConnectedTeams(test: Harness): Promise<void> {
    await test.runtime.client.fetchQuery({
      queryKey: teamsConnectionKey(ENVIRONMENT_ID, VIEWER_ID),
      queryFn: () =>
        Promise.resolve({
          state: "connected" as const,
          access: "full" as const,
          organization: "Contoso",
          fullAsked: null,
          signIn: null,
        }),
    });
  }

  it("names the approval and the bot's address to the server, and saves neither", async () => {
    const { test, press } = teamsTrip(true, undefined);

    await beginConnector(press, test.runtime);

    expect(sentTo(test, "/prepare")[0]?.body).toMatchObject({
      selection: { teamsApproval: "full", botAddress: BOT_ADDRESS },
    });
    const selection = [...test.store.records.values()].at(0)?.selection;
    expect(selection).toBeDefined();
    expect(selection).not.toHaveProperty("teamsApproval");
    expect(selection).not.toHaveProperty("botAddress");
  });

  it("starts nothing on a server without bots' own apps", async () => {
    const { test, press } = teamsTrip(false, undefined);

    await beginConnector(press, test.runtime);

    expect(returnView(TEAMS_KEY)?.line).toBe(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    );
    expect(sentTo(test, "/prepare")).toEqual([]);
  });

  it.each([
    { from: "Settings", botAddress: null },
    { from: "a bot", botAddress: BOT_ADDRESS },
  ])(
    "reconciles a fresh Teams connection with the trip from $from",
    async ({ botAddress }) => {
      const { test, press } = teamsTrip(true, { kind: "waiting" });
      await beginConnector(
        { ...press, target: { kind: "teams", approval: "full", botAddress } },
        test.runtime,
      );
      expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");

      await test.runtime.client.fetchQuery({
        queryKey: teamsConnectionKey(ENVIRONMENT_ID, VIEWER_ID),
        queryFn: () =>
          Promise.resolve({
            state: "connected",
            access: "full",
            organization: "Contoso",
            fullAsked: null,
            signIn: null,
          }),
      });

      if (botAddress === null) expect(returnView(TEAMS_KEY)).toBeNull();
      else expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
    },
  );

  async function startedAndRestored(
    botAddress: string | null,
    legacy: boolean,
  ) {
    const { test, press } = teamsTrip(true, { kind: "waiting" });
    await beginConnector(
      { ...press, target: { kind: "teams", approval: "full", botAddress } },
      test.runtime,
    );
    const saved = [...test.store.records.values()].at(0);
    if (saved === undefined) throw new Error("the Teams attempt was not saved");
    test.live.value = false;
    retireSignedOutConnections();
    if (legacy) localStorage.clear();
    const restarted = harness({
      row: TEAMS_ROW,
      otherAttemptIds: [saved.attemptId],
    });
    restarted.store.records.set(saved.attemptId, saved);
    await restoreConnectorReturns(restarted.runtime, restarted.press.cloud);
    expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
    return restarted;
  }

  it("keeps a restored named Teams bot attempt waiting after Teams connects", async () => {
    const restarted = await startedAndRestored(BOT_ADDRESS, false);
    await readConnectedTeams(restarted);
    expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
  });

  it.each(["receipt", "restored status"])(
    "keeps the Teams refusal from its own %s after a connected Teams read",
    async (source) => {
      const test = harness({
        row: TEAMS_ROW,
        capabilities: {
          version: 1,
          providers: ["teams"],
          fixedMcpCatalogueIds: [],
          teamsOwnApps: true,
        },
        redeemResult: DENIED,
      });
      await beginConnector(
        {
          ...test.press,
          name: "Teams",
          target: { kind: "teams", approval: "full", botAddress: null },
          needsBots: false,
        },
        test.runtime,
      );
      const saved = [...test.store.records.values()].at(0);
      if (!saved) throw new Error("the Teams trip did not start");
      let owner = test;
      if (source === "receipt") {
        deliverConnectorReturn({
          attemptId: saved.attemptId,
          receipt: "A".repeat(43),
        });
      } else {
        test.live.value = false;
        retireSignedOutConnections();
        owner = harness({
          row: TEAMS_ROW,
          otherAttemptIds: [saved.attemptId],
          statusResult: DENIED,
        });
        owner.store.records.set(saved.attemptId, saved);
        await restoreConnectorReturns(owner.runtime, owner.press.cloud);
      }
      await settled(owner);
      expect(returnView(TEAMS_KEY)?.failure?.code).toBe(DENIED.code);

      await readConnectedTeams(owner);

      expect(returnView(TEAMS_KEY)?.failure?.code).toBe(DENIED.code);
    },
  );

  it("uses saved first-connection intent after restore, and leaves legacy intent unknown", async () => {
    const known = await startedAndRestored(null, false);
    await readConnectedTeams(known);
    expect(returnView(TEAMS_KEY)).toBeNull();

    const legacy = await startedAndRestored(null, true);
    await readConnectedTeams(legacy);
    expect(returnView(TEAMS_KEY)?.state.kind).toBe("waiting");
  });

  it.each([
    {
      end: "is connected without an install",
      result: {
        kind: "connected",
        actionSnapshot: { tools: null, install: null },
        githubLink: null,
      },
      left: null,
    },
    {
      end: "waits for an approval",
      result: { kind: "awaiting_approval" },
      left: null,
    },
    { end: "fails", result: DENIED, left: "failed" },
    { end: "is cancelled", result: { kind: "cancelled" }, left: null },
  ])("has the bots read again when it $end", async ({ result, left }) => {
    const { test, press } = teamsTrip(true, result);
    await beginConnector(press, test.runtime);
    expect(test.writes).not.toContain("refresh:true");

    refreshConnectorReturns();

    await waitForBroker(() => expect(test.writes).toContain("refresh:true"));
    await settled(test);
    expect(returnView(TEAMS_KEY)?.state.kind ?? null).toBe(left);
  });
});
