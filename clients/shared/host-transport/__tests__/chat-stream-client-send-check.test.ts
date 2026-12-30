import { expect, it, vi } from "vitest";
import { ChatStreamClient } from "../chat-stream-client";
import {
  IDS,
  noopCallbacks,
  stubClientAtVersion,
} from "./chat-stream-client-test-support";

const identity = {
  ...IDS,
  hasBinaryPayload: false,
  requestId: "request",
  target: { messageId: "message", clientActionId: "action" },
} as const;
const check = {
  ...identity,
  kind: "checkSend",
} as const;
const reply = { ...identity, kind: "sendStatus", status: "changed" } as const;

it("passes only well-formed send answers on the negotiated chat stream", () => {
  const { wsStreamClient, session } = stubClientAtVersion({
    major: 1,
    minor: 80,
  });
  const onSendStatus = vi.fn();
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({ onSendStatus }),
  });
  client.sendAction(check);
  expect(session.sent).toEqual([check]);
  session.deliver({ ...reply, clientActionId: "unexpected" });
  session.deliver(reply);
  expect(onSendStatus.mock.calls).toEqual([[reply]]);
  expect(client.sendCheckProtocolSupported()).toBe(true);
  const version = vi.spyOn(session, "getNegotiatedSchemaVersion");
  for (const line of [
    { major: 1, minor: 79 },
    { major: 1, minor: 78 },
    { major: 1, minor: 70 },
    null,
  ]) {
    version.mockReturnValue(line);
    client.sendAction(check);
    expect(session.sent, "no receipt request on minor " + line?.minor).toEqual([
      check,
    ]);
    expect(client.sendCheckProtocolSupported()).toBe(false);
    session.deliver(reply);
  }
  expect(onSendStatus).toHaveBeenCalledOnce();
  client.close();
});
