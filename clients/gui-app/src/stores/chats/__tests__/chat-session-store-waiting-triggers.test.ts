import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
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
  VIEWER,
  continueConnection,
  emitStatus,
  dismissFrames,
  EPIC_ID,
  CHAT_ID,
  holdConnection,
  changeAccessAs,
  type SnapshotShape,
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

/** Registers an editor surface and supplies the initial snapshot. */
async function armed(shape: SnapshotShape): Promise<WaitingSession> {
  const session = openWaitingSession(FULL_LINE);
  register(session);
  attend(session, SURFACE);
  connect(session, shape);
  await settle();
  return session;
}

function wire(session: WaitingSession): string[] {
  return session.sent
    .filter(
      (f) => f.kind === "attention" || f.kind === "resolveWaitingTriggers",
    )
    .map((f) =>
      f.kind === "attention" ? `attention:${String(f.attending)}` : f.kind,
    );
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
    expect(wire(session)).toEqual(["attention:true", "resolveWaitingTriggers"]);
  });

  const tile = { registered: true, attending: true };
  it.each([
    ["a viewer", FULL_LINE, VIEWER, tile],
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
      changeAccess(session, ALLOWED);
      holdConnection(session);
      continueConnection(session);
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
    connect(session, VIEWER);
    await settle();
    expect(resolveFrames(session)).toEqual([]);

    snapshot(session, ACCEPTED);
    await settle();

    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });
});

describe("a pass that is already running", () => {
  it("stays quiet when nothing about it changed", async () => {
    const session = await armed(ACCEPTED);

    attend(session, SURFACE);
    register(session);
    waitingTriggersOf(session).setEditor("second-tile", EDITOR);
    attend(session, "second-tile");
    snapshot(session, ACCEPTED);
    await settle();

    expect(resolveFrames(session)).toHaveLength(1);
  });

  it("starts a new pass after attention is lost and regained, and after a reconnect", async () => {
    const session = await armed(ACCEPTED);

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
    const session = await armed(ACCEPTED);

    changeAccess(session, NOT_OWNER);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    changeAccess(session, ALLOWED);
    await settle();

    expect(resolveFrames(session)).toHaveLength(2);
  });

  it("stops once the tile withdraws as editor", async () => {
    const session = await armed(ACCEPTED);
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
    const session = await armed(ACCEPTED);
    startTurn(session);

    completeProposal(session, "block-1", WAITING_STAMP);
    completeProposal(session, "block-2", WAITING_STAMP);
    await settle();

    expect(resolveFrames(session)).toHaveLength(2);
  });

  it.each(["disconnected", "unavailable", "dismissed"] as const)(
    "does not ask for a %s completion",
    async (state) => {
      const session = await armed(ACCEPTED);
      startTurn(session);

      completeProposal(session, "block-1", { ...WAITING_STAMP, state });
      await settle();

      expect(resolveFrames(session)).toHaveLength(1);
    },
  );

  it("asks once for each new waiting row in an accepted snapshot, and never for the same snapshot again", async () => {
    const session = await armed(ACCEPTED);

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
    connect(session, VIEWER);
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

// Deliver events in separate tasks so a replay cannot hide behind the
// previous event's coalesced request.
function nextTask(): Promise<void> {
  return new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

describe("waiting proposals on a replacement subscription", () => {
  const request = "resolveWaitingTriggers";
  const card = { ...ACCEPTED, messages: [rowWith("block-1", WAITING_STAMP)] };

  async function replacement() {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    attend(session, SURFACE);
    const first = session.nextRequest();
    connect(session, card);
    await first;
    const previous = session.callbacks();
    session.handle.store.getState().retry();
    expect(session.callbacks()).not.toBe(previous);
    blur(session, SURFACE);
    await nextTask();
    session.sent.length = 0;
    connect(session, ACCEPTED);
    await nextTask();
    startTurn(session);
    return session;
  }

  it.each(["completion", "attention"])(
    "asks once for the proposal with %s first, ignoring its later snapshot",
    async (first) => {
      const session = await replacement();
      const complete = () =>
        completeProposal(session, "block-1", WAITING_STAMP);
      const focus = () => attend(session, SURFACE);
      const expected = ["attention:false", "attention:true"];
      if (first === "attention") {
        const opening = session.nextRequest();
        focus();
        await opening;
        expected.push(request);
        expect(wire(session)).toEqual(expected);
      } else {
        complete();
      }
      await nextTask();
      if (first === "completion")
        expect(wire(session)).toEqual(["attention:false"]);

      const proposal = session.nextRequest();
      if (first === "attention") complete();
      else focus();
      await proposal;
      await nextTask();
      snapshot(session, card);
      await nextTask();
      expect(wire(session)).toEqual([...expected, request]);
    },
  );

  it("stays quiet in the background until a later editor opens the waiting card", async () => {
    const session = await replacement();
    completeProposal(session, "block-1", WAITING_STAMP);
    await nextTask();
    snapshot(session, card);
    await nextTask();
    expect(wire(session)).toEqual(["attention:false"]);
    disposeNow(session);

    const editor = openWaitingSession(FULL_LINE);
    register(editor);
    attend(editor, SURFACE);
    const opening = editor.nextRequest();
    connect(editor, card);
    await opening;
    await nextTask();
    snapshot(editor, card);
    await nextTask();
    expect(wire(editor)).toEqual(["attention:true", request]);
  });

  it("covers an unattended snapshot on activation and forgets the id on replacement", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    connect(session, card);
    await nextTask();
    const opening = session.nextRequest();
    attend(session, SURFACE);
    await opening;
    await nextTask();
    snapshot(session, card);
    await nextTask();
    changeAccess(session, NOT_OWNER);
    snapshot(session, { ...VIEWER, messages: [rowWith("block-1", null)] });
    await nextTask();
    expect(wire(session)).toEqual([
      "attention:false",
      "attention:true",
      request,
    ]);

    const resumed = session.nextRequest();
    changeAccess(session, ALLOWED);
    await resumed;
    await nextTask();
    const next = session.nextRequest();
    snapshot(session, card);
    await next;
    expect(resolveFrames(session)).toHaveLength(3);
  });

  it.each(["editor withdrawal", "access loss"])(
    "checks once on reactivation after %s, then ignores the same row",
    async (loss) => {
      const session = openWaitingSession(FULL_LINE);
      connect(session, card);
      await nextTask();
      const opening = session.nextRequest();
      register(session);
      attend(session, SURFACE);
      await opening;
      await nextTask();
      snapshot(session, card);
      await nextTask();
      expect(resolveFrames(session)).toHaveLength(1);

      if (loss === "editor withdrawal")
        waitingTriggersOf(session).setEditor(SURFACE, null);
      else changeAccess(session, NOT_OWNER);
      await nextTask();
      const resumed = session.nextRequest();
      if (loss === "editor withdrawal") register(session);
      else changeAccess(session, ALLOWED);
      await resumed;
      await nextTask();
      snapshot(session, card);
      await nextTask();
      expect(resolveFrames(session)).toHaveLength(2);
    },
  );

  it("keeps the accepted tail beyond 256 ids and evicts older off-tail ids without rotating on replay", async () => {
    const session = openWaitingSession(FULL_LINE);
    const messages = Array.from({ length: 257 }, (_, i) =>
      rowWith(`w-${i}`, WAITING_STAMP),
    );
    const wide = { ...ACCEPTED, messages };
    register(session);
    connect(session, wide);
    await nextTask();
    const opening = session.nextRequest();
    attend(session, SURFACE);
    await opening;
    await nextTask();
    snapshot(session, wide);
    await nextTask();
    expect(resolveFrames(session)).toHaveLength(1);

    snapshot(session, ACCEPTED);
    await nextTask();
    startTurn(session);
    // w-1 is the oldest remaining id. Replaying it must not move it
    // behind w-2 when the next distinct proposal arrives.
    completeProposal(session, "w-1", WAITING_STAMP);
    await nextTask();
    expect(resolveFrames(session)).toHaveLength(1);
    completeProposal(session, "w-257", WAITING_STAMP);
    await nextTask();
    expect(resolveFrames(session)).toHaveLength(2);
    completeProposal(session, "w-2", WAITING_STAMP);
    await nextTask();
    expect(resolveFrames(session)).toHaveLength(2);
    completeProposal(session, "w-1", WAITING_STAMP);
    await nextTask();
    expect(resolveFrames(session)).toHaveLength(3);
  });

  it("does not count a paged row as a waiting arrival", async () => {
    const session = await replacement();
    const waiting = waitingTriggersOf(session);
    waiting.observe(card.messages, false);
    await nextTask();
    const opening = session.nextRequest();
    attend(session, SURFACE);
    await opening;
    await nextTask();
    waiting.observe(card.messages, false);
    await nextTask();
    expect(resolveFrames(session)).toHaveLength(1);
    const proposal = session.nextRequest();
    completeProposal(session, "block-1", WAITING_STAMP);
    await proposal;
    expect(resolveFrames(session)).toHaveLength(2);
  });
});

describe("subscription continuity and access changes", () => {
  it("re-arms on continued open without a snapshot, never during the hold", async () => {
    const session = await armed(ACCEPTED);
    startTurn(session);
    holdConnection(session);
    completeProposal(session, "block-1", WAITING_STAMP);
    blur(session, SURFACE);
    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
    continueConnection(session);
    await settle();
    expect(wire(session)).toEqual([
      "attention:true",
      "resolveWaitingTriggers",
      "attention:true",
      "resolveWaitingTriggers",
    ]);
  });

  it("waits for attention lost during a hold to return", async () => {
    const session = await armed(ACCEPTED);
    holdConnection(session);
    blur(session, SURFACE);
    continueConnection(session);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
  });

  it.each(["plain", "expired hold"])(
    "requires a fresh snapshot after a %s reconnect despite a grant",
    async (kind) => {
      const session = await armed(ACCEPTED);
      if (kind === "expired hold") holdConnection(session);
      dropConnection(session);
      session.callbacks().onConnectionStatus("open", null, null, null);
      changeAccess(session, ALLOWED);
      await settle();
      expect(resolveFrames(session)).toHaveLength(1);
      snapshot(session, ACCEPTED);
      await settle();
      expect(resolveFrames(session)).toHaveLength(2);
    },
  );

  it("applies a refusal delivered while held before rearming", async () => {
    const session = await armed(ACCEPTED);
    holdConnection(session);
    changeAccess(session, NOT_OWNER);
    continueConnection(session);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
  });

  it("cancels the queued pass when a refusal follows continuation in the same task", async () => {
    const session = await armed(ACCEPTED);
    holdConnection(session);
    continueConnection(session);
    changeAccess(session, NOT_OWNER);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
  });

  it("ignores late status and acknowledgement after a continued pass loses permission", async () => {
    const session = await armed(ACCEPTED);
    const waiting = waitingTriggersOf(session);
    waiting.dismiss("block-1");
    const [dismissal] = dismissFrames(session);
    holdConnection(session);
    continueConnection(session);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
    changeAccess(session, NOT_OWNER);
    emitStatus(session, "block-1", "checking");
    session.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: dismissal.clientActionId,
      action: "dismissWaitingTrigger",
      status: "rejected",
      code: "WAITING_TRIGGER_STALE",
      reason: null,
      backgroundStopTaskIds: [],
      token: null,
    });
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
    expect(dismissFrames(session)).toEqual([dismissal]);
    expect(waiting.view.getState().statuses.size).toBe(0);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toHaveLength(3);
  });

  it("uses a grant delivered after continuation without another snapshot", async () => {
    const session = await armed(VIEWER);
    holdConnection(session);
    continueConnection(session);
    await settle();
    expect(resolveFrames(session)).toEqual([]);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });

  it("takes a grant while held but waits for continued open to send", async () => {
    const session = await armed(VIEWER);
    holdConnection(session);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toEqual([]);
    continueConnection(session);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });

  it.each([
    ["a viewer", VIEWER],
    [
      "an allowed verdict without snapshot action rights",
      { ...ACCEPTED, access: VIEWER_ACCESS },
    ],
    ["a pending verdict", { ...ACCEPTED, accessVerdict: { kind: "pending" } }],
    [
      "an unknown verdict",
      {
        ...ACCEPTED,
        accessVerdict: { kind: "unavailable", reason: "missing-chat-facts" },
      },
    ],
    ["missing access facts", { ...ACCEPTED, accessVerdict: null }],
    [
      "an owner-control refusal",
      { ...ACCEPTED, accessVerdict: { kind: "refused", code: "agent" } },
    ],
  ] as const)(
    "waits for an explicit grant after %s and asks once without a new snapshot",
    async (_name, shape) => {
      const session = await armed(shape);
      expect(resolveFrames(session)).toEqual([]);
      changeAccess(session, ALLOWED);
      await settle();
      changeAccess(session, ALLOWED);
      await settle();
      expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
    },
  );

  it("does not grant from an older snapshot rejected by the transcript window", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    connect(session, {
      ...ACCEPTED,
      accessVerdict: { kind: "pending" },
      indexRevision: 3,
    });
    snapshot(session, { ...ACCEPTED, indexRevision: 2 });
    const state = session.handle.store.getState();
    expect(state.transcriptWindow.indexRevision).toBe(3);
    // The access publication still lands for other controls.
    expect(state.accessVerdict).toEqual(ALLOWED);
    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toEqual([]);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });

  const current = { ...ACCEPTED, indexRevision: 3 };
  const older = { ...ACCEPTED, indexRevision: 2 };

  it("keeps the active pass and ignores replacement and waiting rows in an older allowed window", async () => {
    const session = await armed(current);
    emitStatus(session, "block-1", "failed");

    snapshot(session, {
      ...older,
      messages: [rowWith("block-1", null), rowWith("block-2", WAITING_STAMP)],
    });
    await settle();

    expect(
      waitingTriggersOf(session).view.getState().statuses.get("block-1"),
    ).toBe("failed");
    expect(resolveFrames(session)).toHaveLength(1);

    blur(session, SURFACE);
    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
  });

  it.each([
    ["a refusal", { accessVerdict: NOT_OWNER }],
    ["lost action rights", { access: VIEWER_ACCESS }],
    ["a pending verdict", { accessVerdict: { kind: "pending" } }],
    ["a non-bot role", { chatRole: { kind: "thread" } }],
  ] as const)(
    "cancels the queued request on %s in an older window",
    async (_name, loss) => {
      const session = openWaitingSession(FULL_LINE);
      register(session);
      attend(session, SURFACE);
      connect(session, current);
      const waiting = waitingTriggersOf(session);
      emitStatus(session, "block-1", "failed");
      expect(waiting.view.getState().statuses.get("block-1")).toBe("failed");
      snapshot(session, { ...older, ...loss });
      expect(
        session.handle.store.getState().transcriptWindow.indexRevision,
      ).toBe(3);
      expect(waiting.view.getState().statuses.size).toBe(0);
      snapshot(session, older);
      waiting.dismiss("block-1");
      await settle();
      expect(resolveFrames(session)).toEqual([]);
      expect(dismissFrames(session)).toEqual([]);

      changeAccess(session, ALLOWED);
      await settle();
      expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
    },
  );

  it.each([
    ["another host", { chatHostId: "host-other" }],
    ["another chat user", { chatUserId: "someone-else" }],
    ["another access owner", { ownerUserId: "someone-else" }],
    ["another matching pair", { chatUserId: "other", ownerUserId: "other" }],
  ] as const)("ignores an older refusal naming %s", async (_name, wrong) => {
    const session = await armed(current);
    snapshot(session, { ...VIEWER, indexRevision: 2, ...wrong });
    blur(session, SURFACE);
    attend(session, SURFACE);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
  });

  it.each(["publication", "older snapshot", "accepted snapshot"])(
    "drops the outstanding dismissal on loss by %s while held and waits for a new grant",
    async (source) => {
      const session = await armed(current);
      const waiting = waitingTriggersOf(session);
      waiting.dismiss("block-1");
      const [dismissal] = dismissFrames(session);
      expect(hostDispatchIsCurrent(dismissal)).toBe(true);
      holdConnection(session);
      if (source === "publication") changeAccess(session, NOT_OWNER);
      else
        snapshot(session, {
          ...VIEWER,
          indexRevision: source === "older snapshot" ? 2 : 4,
        });
      expect(waiting.view.getState().dismissals.size).toBe(0);

      continueConnection(session);
      snapshot(session, older);
      await settle();
      expect(resolveFrames(session)).toHaveLength(1);
      changeAccess(session, ALLOWED);
      await settle();
      expect(resolveFrames(session)).toHaveLength(2);
      expect(dismissFrames(session)).toHaveLength(1);
      expect(hostDispatchIsCurrent(dismissal)).toBe(false);
    },
  );

  it("waits for the first snapshot if the stream was held before its first frame", async () => {
    const session = openWaitingSession(FULL_LINE);
    register(session);
    attend(session, SURFACE);
    holdConnection(session);
    session.callbacks().onConnectionStatus("open", null, null, null);
    await settle();
    expect(resolveFrames(session)).toEqual([]);
    snapshot(session, ACCEPTED);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });

  it("does not treat retained owner controls as permission in a new epoch", async () => {
    const session = await armed(ACCEPTED);
    dropConnection(session);
    connect(session, { ...VIEWER, accessVerdict: { kind: "pending" } });
    await settle();
    expect(session.handle.store.getState().subscriberMayAct).toBe(true);
    expect(resolveFrames(session)).toHaveLength(1);
    changeAccess(session, { kind: "refused", code: "agent" });
    holdConnection(session);
    continueConnection(session);
    await settle();
    expect(resolveFrames(session)).toHaveLength(1);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toHaveLength(2);
  });

  it("requires the bot role on the snapshot and on a later grant", async () => {
    const session = await armed({ ...ACCEPTED, chatRole: { kind: "thread" } });
    changeAccessAs(session, ALLOWED, { kind: "agent" });
    await settle();
    expect(resolveFrames(session)).toEqual([]);
    changeAccess(session, ALLOWED);
    await settle();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
  });
});
