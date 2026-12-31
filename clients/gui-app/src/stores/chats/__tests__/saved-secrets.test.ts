import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  OWNER_ACCESS,
  openRequestSession,
  REQUEST_IDS,
  seatRequests,
  type RequestSession,
} from "./request-test-support";

const REQUEST: ChatRequest = {
  id: "secret-1",
  blockId: "block-secret-1",
  kind: "secret",
  responders: "owner",
  settlement: null,
  payload: { name: "STRIPE_KEY" },
};
const SAVED = { environmentId: "env-1", name: "STRIPE_KEY" };
const ANSWERED = "STRIPE_KEY is saved. This request was already answered.";

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  session = openRequestSession(true);
  session.line.secretSaved = true;
});

afterEach(() => {
  session.handle.dispose();
  vi.useRealTimers();
});

function secrets() {
  const controller = session.handle.savedSecrets;
  if (controller === undefined) throw new Error("Expected saved secrets");
  return controller;
}

function view() {
  return secrets().view.getState();
}

function frames() {
  return session.sent.filter((frame) => frame.kind === "requestSecretSaved");
}

function notices() {
  return session.handle.store
    .getState()
    .errorNotices.map((notice) => notice.message);
}

/**
 * The host's answer to the latest `requestSecretSaved` frame, or `actionId`. A
 * refusal is two frames, as the host sends it: the ack, and a notice.
 */
function answer(code: string | null, actionId: string | null): void {
  const clientActionId = actionId ?? frames().at(-1)?.clientActionId;
  if (clientActionId === undefined) throw new Error("Expected a frame");
  session.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    ...REQUEST_IDS,
    clientActionId,
    action: "requestSecretSaved",
    status: code === null ? "accepted" : "rejected",
    reason: code === null ? null : "The host's words.",
    code,
    backgroundStopTaskIds: [],
    token: null,
  });
  if (code === null) return;
  session.callbacks().onErrorNotice({
    kind: "errorNotice",
    hasBinaryPayload: false,
    ...REQUEST_IDS,
    notice: {
      code,
      message: "The host's words.",
      severity: "warning",
      clientActionId,
    },
  });
}

function disconnect(continuity: "held" | null): void {
  session
    .callbacks()
    .onConnectionStatus("reconnecting", null, null, continuity);
}

describe("a secret saved in the environment, told to the host", () => {
  beforeEach(() => {
    seatRequests(session, OWNER_ACCESS, [REQUEST]);
  });

  it("sends one frame with the request and the environment, and no value", () => {
    secrets().tell(REQUEST.id, SAVED);
    secrets().tell(REQUEST.id, SAVED);

    expect(frames()).toEqual([
      {
        kind: "requestSecretSaved",
        hasBinaryPayload: false,
        epicId: REQUEST_IDS.epicId,
        chatId: REQUEST_IDS.chatId,
        clientActionId: frames()[0]?.clientActionId,
        requestId: REQUEST.id,
        environmentId: "env-1",
      },
    ]);
    expect(view().telling).toEqual(new Set([REQUEST.id]));
  });

  it("leaves nothing behind once the host accepts", () => {
    secrets().tell(REQUEST.id, SAVED);

    answer(null, null);

    expect(view().telling.size).toBe(0);
    vi.advanceTimersByTime(120_000);
    expect(frames()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it("asks a host that isn't ready again after 3 seconds, as a new action and with no notice", () => {
    secrets().tell(REQUEST.id, SAVED);

    answer("SECRET_NOT_READY", null);
    expect(notices()).toEqual([]);
    vi.advanceTimersByTime(2_999);
    expect(frames()).toHaveLength(1);
    vi.advanceTimersByTime(1);

    expect(frames()).toHaveLength(2);
    expect(frames()[1].clientActionId).not.toBe(frames()[0].clientActionId);
    expect(view().telling.has(REQUEST.id)).toBe(true);
    expect(notices()).toEqual([]);
  });

  it("gives up on a host that stays not ready for 60 seconds", () => {
    secrets().tell(REQUEST.id, SAVED);

    for (let sends = 1; sends < 20; sends += 1) {
      answer("SECRET_NOT_READY", null);
      vi.advanceTimersByTime(3_000);
    }
    expect(frames()).toHaveLength(20);
    expect(view().telling.has(REQUEST.id)).toBe(true);
    answer("SECRET_NOT_READY", null);

    expect(view().telling.size).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(frames()).toHaveLength(20);
    expect(notices()).toEqual([]);
  });

  it("gives up on a host that never answers after 60 seconds", () => {
    secrets().tell(REQUEST.id, SAVED);

    vi.advanceTimersByTime(59_999);
    expect(view().telling.has(REQUEST.id)).toBe(true);
    vi.advanceTimersByTime(1);

    expect(view().telling.size).toBe(0);
  });

  it("ends on a host that saves elsewhere now, and says the place changed", () => {
    secrets().tell(REQUEST.id, SAVED);

    answer("SECRET_PLACE_CHANGED", null);
    vi.advanceTimersByTime(120_000);

    expect(view().placeChanges).toBe(1);
    expect(view().telling.size).toBe(0);
    expect(frames()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it.each(["REQUEST_SETTLED", "REQUEST_NOT_FOUND"])(
    "says a request someone else answered first was still saved (%s)",
    (code) => {
      secrets().tell(REQUEST.id, SAVED);

      answer(code, null);

      expect(notices()).toEqual([ANSWERED]);
      expect(view().telling.size).toBe(0);
    },
  );

  it("reports any other refusal as the chat reports refusals", () => {
    secrets().tell(REQUEST.id, SAVED);

    answer("NOT_AUTHORIZED", null);

    // The ack's notice and the host's own, which the toasts show as one.
    const refusal = {
      code: "NOT_AUTHORIZED",
      message: "The host's words.",
      clientActionId: frames()[0].clientActionId,
    };
    expect(session.handle.store.getState().errorNotices).toMatchObject([
      refusal,
      refusal,
    ]);
    expect(view().telling.size).toBe(0);
  });

  it("sends it again on the next connection when the ack was lost", () => {
    secrets().tell(REQUEST.id, SAVED);
    const lost = frames()[0].clientActionId;

    disconnect(null);
    vi.advanceTimersByTime(120_000);
    expect(view().telling.has(REQUEST.id)).toBe(true);
    expect(frames()).toHaveLength(1);
    seatRequests(session, OWNER_ACCESS, [REQUEST]);

    expect(frames()).toHaveLength(2);
    expect(frames()[1].clientActionId).not.toBe(lost);
    answer("REQUEST_SETTLED", lost);
    expect(view().telling.has(REQUEST.id)).toBe(true);
    answer(null, null);
    expect(view().telling.size).toBe(0);
  });

  it("waits for the ack of a held connection rather than sending again", () => {
    secrets().tell(REQUEST.id, SAVED);

    disconnect("held");
    vi.advanceTimersByTime(120_000);
    session.callbacks().onConnectionStatus("open", null, null, "continued");

    expect(frames()).toHaveLength(1);
    answer(null, null);
    expect(view().telling.size).toBe(0);
  });

  it("gives the request back to the person when the host comes back without the frame", () => {
    secrets().tell(REQUEST.id, SAVED);

    disconnect(null);
    session.line.secretSaved = false;
    seatRequests(session, OWNER_ACCESS, [REQUEST]);

    expect(view().canTell).toBe(false);
    expect(view().telling.size).toBe(0);
    expect(notices()).toEqual([]);
    expect(frames()).toHaveLength(1);
  });

  it("says nothing for a request its own lost frame may have answered", () => {
    secrets().tell(REQUEST.id, SAVED);

    disconnect(null);
    seatRequests(session, OWNER_ACCESS, []);

    expect(view().telling.size).toBe(0);
    expect(notices()).toEqual([]);
    expect(frames()).toHaveLength(1);
  });

  it("says the request was answered when it closed before the frame could go out", () => {
    disconnect(null);
    secrets().tell(REQUEST.id, SAVED);
    expect(frames()).toEqual([]);

    seatRequests(session, OWNER_ACCESS, []);

    expect(notices()).toEqual([ANSWERED]);
    expect(frames()).toEqual([]);
    expect(view().telling.size).toBe(0);
  });

  it("leaves no timer behind once the chat is closed", () => {
    secrets().tell(REQUEST.id, SAVED);
    answer("SECRET_NOT_READY", null);

    session.handle.dispose();

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(120_000);
    expect(frames()).toHaveLength(1);
  });
});

describe("a host below chat.subscribe@1.70", () => {
  it("cannot be told, and is sent nothing", () => {
    session.line.secretSaved = false;
    seatRequests(session, OWNER_ACCESS, [REQUEST]);

    expect(view().canTell).toBe(false);
    secrets().tell(REQUEST.id, SAVED);
    expect(view().telling.size).toBe(0);
    vi.advanceTimersByTime(120_000);

    expect(frames()).toEqual([]);
  });
});

describe("what a snapshot says about saved secrets", () => {
  it("can tell a line that carries the frame", () => {
    seatRequests(session, OWNER_ACCESS, [REQUEST]);

    expect(view().canTell).toBe(true);
  });

  it.each([true, false, null])(
    "keeps the host's word on whether its programs get the secrets: %s",
    (usable) => {
      session.line.secretsUsable = usable;

      seatRequests(session, OWNER_ACCESS, [REQUEST]);

      expect(view().environmentSecretsUsable).toBe(usable);
    },
  );
});
