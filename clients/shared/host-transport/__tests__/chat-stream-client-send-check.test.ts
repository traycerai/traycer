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
  journal: { seq: 1, token: "journal" },
} as const;
const reply = { ...identity, kind: "sendStatus", status: "changed" } as const;

it("passes only well-formed send answers on the negotiated chat stream", () => {
  const { wsStreamClient, session } = stubClientAtVersion({
    major: 1,
    minor: 76,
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
  for (const line of [{ major: 1, minor: 75 }, null]) {
    version.mockReturnValue(line);
    expect(client.sendCheckProtocolSupported()).toBe(false);
    client.sendAction(check);
    session.deliver(reply);
  }
  expect(onSendStatus).toHaveBeenCalledOnce();
  expect(session.sent).toEqual([check]);
  client.close();
});
