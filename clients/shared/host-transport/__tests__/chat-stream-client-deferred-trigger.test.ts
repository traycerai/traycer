import { describe, expect, it, vi } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { StreamFrameEnvelope } from "../i-stream-session";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "../chat-stream-client";
import {
  IDS,
  noopCallbacks,
  StubStreamSession,
} from "./chat-stream-client-test-support";

/**
 * `chat.subscribe@1.68`: what the real `ChatStreamClient` receives and sends
 * for the waiting-trigger frames on each negotiated line. The schemas, the
 * projector and the accumulator are pinned beside the protocol.
 */

function clientAt(
  version: SchemaVersion | null,
  callbacks: Partial<ChatStreamCallbacks>,
): { readonly client: ChatStreamClient; readonly session: StubStreamSession } {
  const session = new StubStreamSession(version);
  const client = new ChatStreamClient({
    wsStreamClient: {
      subscribe: () => session,
      subscribeWithParamsProvider: () => session,
      getMethodSchemaVersion: () => version,
    },
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks(callbacks),
  });
  return { client, session };
}

function status(
  value: string,
  extra: Record<string, unknown>,
): StreamFrameEnvelope {
  return {
    kind: "waitingTriggerStatus",
    hasBinaryPayload: false,
    ...IDS,
    blockId: "deferred-1",
    status: value,
    ...extra,
  };
}

describe("the line the client negotiated", () => {
  it("supports waiting triggers from 1.68 on a major 1 session only", () => {
    const supported = (version: SchemaVersion | null) =>
      clientAt(version, {}).client.deferredTriggerProtocolSupported();
    expect(supported(null)).toBe(false);
    expect(supported({ major: 1, minor: 67 })).toBe(false);
    expect(supported({ major: 2, minor: 68 })).toBe(false);
    expect(supported({ major: 1, minor: 68 })).toBe(true);
    expect(supported({ major: 1, minor: 69 })).toBe(true);
  });
});

describe("the private waitingTriggerStatus frame", () => {
  it.each(["checking", "refused", "failed"])(
    "reaches onWaitingTriggerStatus on 1.68 with status %s",
    (value) => {
      const onWaitingTriggerStatus = vi.fn();
      const { session } = clientAt(
        { major: 1, minor: 68 },
        { onWaitingTriggerStatus },
      );

      session.deliver(status(value, {}));

      expect(onWaitingTriggerStatus).toHaveBeenCalledExactlyOnceWith({
        kind: "waitingTriggerStatus",
        hasBinaryPayload: false,
        ...IDS,
        blockId: "deferred-1",
        status: value,
      });
    },
  );

  it.each([[67], [66], [62], [8], [5]])(
    "never reaches a callback on a 1.%i session",
    (minor) => {
      const onWaitingTriggerStatus = vi.fn();
      const { session } = clientAt(
        { major: 1, minor },
        { onWaitingTriggerStatus },
      );

      session.deliver(status("checking", {}));

      expect(onWaitingTriggerStatus).not.toHaveBeenCalled();
    },
  );

  it("drops a frame that is not exactly the private shape", () => {
    const onWaitingTriggerStatus = vi.fn();
    const { session } = clientAt(
      { major: 1, minor: 68 },
      { onWaitingTriggerStatus },
    );

    session.deliver(status("checking", { actor: "user-2" }));
    session.deliver(status("unavailable", {}));
    session.deliver({ ...status("checking", {}), blockId: "" });

    expect(onWaitingTriggerStatus).not.toHaveBeenCalled();
  });

  it("keeps each status in the order it arrived", () => {
    const seen: string[] = [];
    const { session } = clientAt(
      { major: 1, minor: 68 },
      { onWaitingTriggerStatus: (frame) => seen.push(frame.status) },
    );

    for (const value of ["checking", "refused", "failed", "checking"]) {
      session.deliver(status(value, {}));
    }

    expect(seen).toEqual(["checking", "refused", "failed", "checking"]);
  });
});

describe("what the client sends for a waiting trigger", () => {
  const resolve = {
    kind: "resolveWaitingTriggers",
    hasBinaryPayload: false,
    ...IDS,
  } as const;
  const dismiss = {
    kind: "dismissWaitingTrigger",
    hasBinaryPayload: false,
    ...IDS,
    blockId: "deferred-1",
    clientActionId: "action-1",
  } as const;

  it("sends both frames exactly as built on 1.68", () => {
    const { client, session } = clientAt({ major: 1, minor: 68 }, {});

    client.sendAction(resolve);
    client.sendAction(dismiss);

    expect(session.sent).toEqual([resolve, dismiss]);
  });

  it.each([[67], [66], [62], [8], [null]])(
    "sends nothing on a 1.%s session, which could not read them",
    (minor) => {
      const { client, session } = clientAt(
        minor === null ? null : { major: 1, minor },
        {},
      );

      client.sendAction(resolve);
      client.sendAction(dismiss);

      expect(session.sent).toEqual([]);
    },
  );
});

describe("the dismissal acknowledgement", () => {
  it("reaches a 1.68 client when accepted and when rejected as stale", () => {
    const onActionAck = vi.fn();
    const { session } = clientAt({ major: 1, minor: 68 }, { onActionAck });
    const ack = (fields: Record<string, unknown>): StreamFrameEnvelope => ({
      kind: "actionAck",
      hasBinaryPayload: false,
      ...IDS,
      clientActionId: "action-1",
      action: "dismissWaitingTrigger",
      status: "accepted",
      reason: null,
      code: null,
      ...fields,
    });

    session.deliver(ack({}));
    session.deliver(ack({ status: "rejected", code: "WAITING_TRIGGER_STALE" }));

    expect(onActionAck.mock.calls.map(([frame]) => frame)).toMatchObject([
      { action: "dismissWaitingTrigger", status: "accepted" },
      {
        action: "dismissWaitingTrigger",
        status: "rejected",
        code: "WAITING_TRIGGER_STALE",
        reason: null,
      },
    ]);
  });
});
