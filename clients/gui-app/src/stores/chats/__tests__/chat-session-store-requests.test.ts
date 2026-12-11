import { describe, expect, it } from "vitest";
import { emitLegacySnapshot } from "./chat-session-test-support";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  permissionRequest,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  VIEWER_ACCESS,
  type RequestSession,
} from "./request-test-support";

const FIRST = inputRequest(
  "req-1",
  questionInput("First", [choiceField("f1", {})]),
  { responders: "owner" },
);
const SECOND = inputRequest(
  "req-2",
  questionInput("Second", [choiceField("f1", {})]),
  { responders: "members" },
);

function ackRequestAction(
  session: RequestSession,
  clientActionId: string,
  ack: {
    readonly action: "requestAnswer" | "requestInterruptNow";
    readonly status: "accepted" | "rejected";
    readonly code: string | null;
  },
): void {
  session.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    ...REQUEST_IDS,
    clientActionId,
    ...ack,
    reason: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function attentionSent(session: RequestSession): boolean[] {
  return session.sent.flatMap((frame) =>
    frame.kind === "attention" ? [frame.attending] : [],
  );
}

describe("chat-session-store requests an agent raised", () => {
  it("seats the snapshot's open requests, replaces one in place and drops a closed one", () => {
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, [FIRST]);
    expect(session.handle.store.getState().pendingRequests).toEqual([FIRST]);

    session.callbacks().onRequestFrame({
      kind: "requestOpened",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      request: SECOND,
    });
    const widened = { ...FIRST, responders: "members" } as const;
    session.callbacks().onRequestFrame({
      kind: "requestChanged",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      request: widened,
    });
    expect(session.handle.store.getState().pendingRequests).toEqual([
      widened,
      SECOND,
    ]);

    session.callbacks().onRequestFrame({
      kind: "requestClosed",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      requestId: FIRST.id,
    });
    expect(session.handle.store.getState().pendingRequests).toEqual([SECOND]);
    session.handle.dispose();
  });

  it("sends one answer per request, for a viewer too, and sends nothing to a host without requests", () => {
    const session = openRequestSession(true);
    seatRequests(session, VIEWER_ACCESS, [SECOND]);
    const answers = [
      { fieldId: "f1", value: { optionIds: ["b"], text: null } },
    ];

    const id = session.handle.store
      .getState()
      .requestAnswer(SECOND.id, answers);
    const again = session.handle.store
      .getState()
      .requestAnswer(SECOND.id, null);

    expect(id).not.toBeNull();
    expect(again).toBe(id);
    expect(
      session.sent.filter((frame) => frame.kind === "requestAnswer"),
    ).toEqual([
      expect.objectContaining({
        kind: "requestAnswer",
        clientActionId: id,
        requestId: SECOND.id,
        answers,
      }),
    ]);
    session.handle.dispose();

    const oldHost = openRequestSession(false);
    seatRequests(oldHost, OWNER_ACCESS, []);
    expect(
      oldHost.handle.store.getState().requestAnswer("req-x", null),
    ).toBeNull();
    expect(oldHost.sent).toEqual([]);
    oldHost.handle.dispose();
  });

  it("sends one decision per request with its note, only for an owner on a host with requests", () => {
    const permission = permissionRequest("perm-1", {});
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, [permission]);
    const store = session.handle.store;

    const id = store
      .getState()
      .decideRequest(permission.id, "deny", "not on prod");
    const again = store
      .getState()
      .decideRequest(permission.id, "allowOnce", null);

    expect(id).not.toBeNull();
    expect(again).toBe(id);
    expect(
      session.sent.filter((frame) => frame.kind === "requestDecide"),
    ).toEqual([
      expect.objectContaining({
        clientActionId: id,
        requestId: permission.id,
        decision: "deny",
        note: "not on prod",
      }),
    ]);
    session.handle.dispose();

    const viewer = openRequestSession(true);
    seatRequests(viewer, VIEWER_ACCESS, [permission]);
    expect(
      viewer.handle.store
        .getState()
        .decideRequest(permission.id, "allowOnce", null),
    ).toBeNull();
    viewer.handle.dispose();

    const oldHost = openRequestSession(false);
    seatRequests(oldHost, OWNER_ACCESS, []);
    expect(
      oldHost.handle.store
        .getState()
        .decideRequest("perm-x", "allowOnce", null),
    ).toBeNull();
    expect(oldHost.sent).toEqual([]);
    oldHost.handle.dispose();
  });

  it("interrupts for an answered request one at a time and says nothing when the host refuses", () => {
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, [FIRST]);
    const store = session.handle.store;
    const answerId = store.getState().requestAnswer(FIRST.id, null);
    if (answerId === null) throw new Error("the answer was refused");
    ackRequestAction(session, answerId, {
      action: "requestAnswer",
      status: "accepted",
      code: null,
    });

    const id = store.getState().interruptRequestNow(FIRST.id);
    const again = store.getState().interruptRequestNow(FIRST.id);

    expect(id).not.toBeNull();
    expect(again).toBe(id);
    expect(
      session.sent.filter((frame) => frame.kind === "requestInterruptNow"),
    ).toEqual([
      expect.objectContaining({ clientActionId: id, requestId: FIRST.id }),
    ]);

    if (id === null) return;
    ackRequestAction(session, id, {
      action: "requestInterruptNow",
      status: "rejected",
      code: null,
    });
    session.callbacks().onErrorNotice({
      kind: "errorNotice",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      notice: {
        code: "NOTHING_TO_INTERRUPT",
        message: "Nothing is running.",
        severity: "warning",
        clientActionId: id,
      },
    });
    expect(store.getState().errorNotices).toEqual([]);
    session.handle.dispose();
  });

  it("records a refused interrupt against its request, and an accepted one not", () => {
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, [FIRST, SECOND]);
    const store = session.handle.store;
    const accepted = store.getState().interruptRequestNow(SECOND.id);
    const refused = store.getState().interruptRequestNow(FIRST.id);
    if (accepted === null || refused === null) {
      throw new Error("the interrupt was not sent");
    }

    ackRequestAction(session, accepted, {
      action: "requestInterruptNow",
      status: "accepted",
      code: null,
    });
    expect(store.getState().refusedInterruptRequestIds).toEqual([]);

    ackRequestAction(session, refused, {
      action: "requestInterruptNow",
      status: "rejected",
      code: null,
    });
    expect(store.getState().refusedInterruptRequestIds).toEqual([FIRST.id]);
    session.handle.dispose();
  });

  it("says calmly that an answer another window sent first already answered it", () => {
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, [FIRST]);
    const store = session.handle.store;
    const id = store.getState().requestAnswer(FIRST.id, null);
    if (id === null) throw new Error("the answer was refused");

    ackRequestAction(session, id, {
      action: "requestAnswer",
      status: "rejected",
      code: "REQUEST_SETTLED",
    });
    session.callbacks().onErrorNotice({
      kind: "errorNotice",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      notice: {
        code: "REQUEST_SETTLED",
        message: "This request was already settled.",
        severity: "warning",
        clientActionId: id,
      },
    });

    expect(store.getState().errorNotices).toEqual([
      {
        code: "REQUEST_ALREADY_ANSWERED",
        message: "This was already answered.",
        severity: "info",
        clientActionId: id,
      },
    ]);
    session.handle.dispose();
  });

  it("drops open requests when a reconnect lands on a line without them", () => {
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, [FIRST]);
    expect(session.handle.store.getState().pendingRequests).toEqual([FIRST]);

    emitLegacySnapshot(
      session.callbacks(),
      { ...REQUEST_IDS, hostId: "host-a", snapshotHostId: "host-a" },
      { pendingFallback: undefined, pendingReturn: undefined },
    );
    expect(session.handle.store.getState().pendingRequests).toEqual([]);
    session.handle.dispose();
  });

  it("tells the host about attention on change only, again on a new connection, never below the request line", () => {
    const session = openRequestSession(true);
    seatRequests(session, OWNER_ACCESS, []);
    expect(attentionSent(session)).toEqual([false]);

    session.handle.setSurfaceAttending("tile-a", true);
    session.handle.setSurfaceAttending("tile-a", true);
    session.handle.setSurfaceAttending("tile-b", true);
    session.handle.setSurfaceAttending("tile-a", false);
    expect(attentionSent(session)).toEqual([false, true]);

    session.callbacks().onConnectionStatus("reconnecting", null, null, null);
    session.callbacks().onConnectionStatus("open", null, null, null);
    expect(attentionSent(session)).toEqual([false, true, true]);

    // A replaced client opens without a status in between.
    session.handle.store.getState().retry();
    session.callbacks().onConnectionStatus("open", null, null, null);
    expect(attentionSent(session)).toEqual([false, true, true, true]);
    session.handle.dispose();

    const oldHost = openRequestSession(false);
    seatRequests(oldHost, OWNER_ACCESS, []);
    oldHost.handle.setSurfaceAttending("tile-a", true);
    expect(attentionSent(oldHost)).toEqual([]);
    oldHost.handle.dispose();
  });
});
