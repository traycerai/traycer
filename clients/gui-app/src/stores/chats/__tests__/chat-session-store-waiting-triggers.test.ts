import { afterEach, describe, expect, it } from "vitest";
import {
  ACCEPTED,
  attend,
  blur,
  changeAccess,
  completeProposal,
  connect,
  disposeNow,
  disposeOpened,
  dropConnection,
  EDITOR,
  FULL_LINE,
  NOT_OWNER,
  ALLOWED,
  openWaitingSession,
  register,
  RESOLVE_FRAME,
  resolveFrames,
  settle,
  snapshot,
  startTurn,
  SURFACE,
  VIEWER_ACCESS,
  WAITING_STAMP,
  rowWith,
  waitingTriggersOf,
  type WaitingSession,
} from "./waiting-trigger-test-support";

/**
 * The foreground request an attending editor's stream makes for the chat's
 * waiting triggers (`chat.subscribe@1.68`). The frame names only the chat; the
 * host picks the work from its own queue.
 */

afterEach(disposeOpened);

/** Opens an eligible chat: registered, attending, accepted snapshot. */
async function eligible(): Promise<WaitingSession> {
  const session = openWaitingSession(FULL_LINE);
  register(session);
  attend(session, SURFACE);
  connect(session, ACCEPTED);
  await settle();
  return session;
}

describe("the first request", () => {
  it("asks once, after the microtask, naming only the chat, with no waiting card in the window", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    attend(session, SURFACE);
    connect(session, ACCEPTED);
    expect(resolveFrames(session)).toEqual([]);

    await settle();

    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
    expect(
      session.sent
        .filter(
          (f) => f.kind === "attention" || f.kind === "resolveWaitingTriggers",
        )
        .map((f) =>
          f.kind === "attention" ? `attention:${String(f.attending)}` : f.kind,
        ),
    ).toEqual(["attention:true", "resolveWaitingTriggers"]);
  });

  const tile = { registered: true, attending: true };
  it.each([
    ["a viewer", FULL_LINE, { ...ACCEPTED, access: VIEWER_ACCESS }, tile],
    [
      "a stream without the deferred line",
      { requests: true, deferred: false },
      ACCEPTED,
      tile,
    ],
    [
      "a stream without requests",
      { requests: false, deferred: true },
      ACCEPTED,
      tile,
    ],
    [
      "a tile that never registered",
      FULL_LINE,
      ACCEPTED,
      { ...tile, registered: false },
    ],
    [
      "a tile that is not attending",
      FULL_LINE,
      ACCEPTED,
      { ...tile, attending: false },
    ],
  ] as const)(
    "sends nothing for %s",
    async (_name, line, shape, { registered, attending }) => {
      const session = openWaitingSession(line);
      if (registered) register(session);
      if (attending) attend(session, SURFACE);
      connect(session, shape);
      await settle();

      expect(resolveFrames(session)).toEqual([]);
    },
  );

  it.each([
    ["host", { hostId: "host-other" }],
    ["task", { epicId: "epic-other" }],
    ["chat", { chatId: "chat-other" }],
    ["owner", { ownerUserId: "someone-else" }],
  ] as const)(
    "sends nothing when the registered %s is not this chat's",
    async (_name, wrong) => {
      const session = openWaitingSession(FULL_LINE);
      waitingTriggersOf(session).setEditor(SURFACE, { ...EDITOR, ...wrong });
      attend(session, SURFACE);
      connect(session, ACCEPTED);
      await settle();

      expect(resolveFrames(session)).toEqual([]);
    },
  );

  it.each([
    ["names another host", { chatHostId: "host-other" }],
    ["names another person as the chat's user", { chatUserId: "someone-else" }],
    ["names another owner in its access", { ownerUserId: "someone-else" }],
  ] as const)(
    "sends nothing when the accepted snapshot %s",
    async (_name, wrong) => {
      const session = openWaitingSession(FULL_LINE);
      register(session);
      attend(session, SURFACE);
      connect(session, { ...ACCEPTED, ...wrong });
      await settle();

      expect(resolveFrames(session)).toEqual([]);
    },
  );

  it("does not count a surface that only attends, such as a parent's requests bar", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    attend(session, "child-requests:another");
    connect(session, ACCEPTED);
    await settle();
    expect(resolveFrames(session)).toEqual([]);

    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });

  it.each([
    ["snapshot", "attention", "registration"],
    ["registration", "snapshot", "attention"],
    ["attention", "registration", "snapshot"],
  ] as const)(
    "starts on the last of %s, %s and %s, in that order",
    async (...order) => {
      const session = openWaitingSession(FULL_LINE);
      const steps = {
        snapshot: () => connect(session, ACCEPTED),
        attention: () => attend(session, SURFACE),
        registration: () => register(session),
      };
      for (const step of order.slice(0, 2)) {
        steps[step]();
        await settle();
        expect(resolveFrames(session)).toEqual([]);
      }

      steps[order[2]]();
      await settle();

      expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
    },
  );

  it("asks when a viewer gains permission on the open connection", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    attend(session, SURFACE);
    connect(session, { ...ACCEPTED, access: VIEWER_ACCESS });
    await settle();
    expect(resolveFrames(session)).toEqual([]);

    snapshot(session, ACCEPTED);
    await settle();

    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });
});

describe("a pass that is already running", () => {
  it("stays quiet when nothing about it changed", async () => {
    const session = await eligible();

    attend(session, SURFACE);
    register(session);
    waitingTriggersOf(session).setEditor("second-tile", EDITOR);
    attend(session, "second-tile");
    snapshot(session, ACCEPTED);
    await settle();

    expect(resolveFrames(session)).toHaveLength(1);
  });

  it("starts a new pass after attention is lost and regained, and after a reconnect", async () => {
    const session = await eligible();

    blur(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);

    dropConnection(session);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
    connect(session, ACCEPTED);
    await settle();
    expect(resolveFrames(session)).toHaveLength(3);
  });

  it("starts a new pass when the person is refused and then allowed again", async () => {
    const session = await eligible();

    changeAccess(session, NOT_OWNER);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    changeAccess(session, ALLOWED);
    await settle();

    expect(resolveFrames(session)).toHaveLength(2);
  });

  it("stops once the tile withdraws as editor", async () => {
    const session = await eligible();
    startTurn(session);

    waitingTriggersOf(session).setEditor(SURFACE, null);
    blur(session, SURFACE);
    attend(session, SURFACE);
    completeProposal(session, "block-1", WAITING_STAMP);
    await settle();

    expect(resolveFrames(session)).toHaveLength(1);
  });

  it("drops a request still queued when the store is disposed", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    attend(session, SURFACE);
    connect(session, ACCEPTED);

    disposeNow(session);
    await settle();

    expect(resolveFrames(session)).toEqual([]);
  });
});

describe("a waiting card that arrives later", () => {
  it("asks once more for a burst of completions on the live stream", async () => {
    const session = await eligible();
    startTurn(session);

    completeProposal(session, "block-1", WAITING_STAMP);
    completeProposal(session, "block-2", WAITING_STAMP);
    await settle();

    expect(resolveFrames(session)).toHaveLength(2);
  });

  it.each(["disconnected", "unavailable", "dismissed"] as const)(
    "does not ask for a %s completion",
    async (state) => {
      const session = await eligible();
      startTurn(session);

      completeProposal(session, "block-1", { ...WAITING_STAMP, state });
      await settle();

      expect(resolveFrames(session)).toHaveLength(1);
    },
  );

  it("asks once for each new waiting row in an accepted snapshot, and never for the same snapshot again", async () => {
    const session = await eligible();

    snapshot(session, {
      ...ACCEPTED,
      messages: [rowWith("block-1", WAITING_STAMP)],
    });
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);

    snapshot(session, {
      ...ACCEPTED,
      messages: [rowWith("block-1", WAITING_STAMP)],
    });
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);

    snapshot(session, {
      ...ACCEPTED,
      messages: [
        rowWith("block-1", WAITING_STAMP),
        rowWith("block-2", WAITING_STAMP),
      ],
    });
    await settle();
    expect(resolveFrames(session)).toHaveLength(3);
  });

  it("holds a card that arrived while ineligible until the person is eligible", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    connect(session, { ...ACCEPTED, access: VIEWER_ACCESS });
    startTurn(session);
    completeProposal(session, "block-1", WAITING_STAMP);
    await settle();
    expect(resolveFrames(session)).toEqual([]);

    snapshot(session, ACCEPTED);
    attend(session, SURFACE);
    await settle();

    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });
});
