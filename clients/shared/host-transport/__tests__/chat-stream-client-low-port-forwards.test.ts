import { expect, it, vi } from "vitest";
import { ChatStreamClient } from "../chat-stream-client";
import type { ChatStreamCallbacks } from "../chat-stream-client";
import {
  IDS,
  noopCallbacks,
  snapshotEnvelope,
  stubClientAtVersion,
  type StubStreamSession,
} from "./chat-stream-client-test-support";

/**
 * `chat.subscribe@1.66`: a forward on a port below 1024 reaches the chat's
 * callbacks instead of being dropped as an unparseable frame.
 */

const LOW_PORT_FORWARD = {
  forwardId: "forward-80",
  description: "80 → laptop:80",
  target: { hostId: "host-b", port: 80 },
  listen: { hostId: "host-a", requestedPort: 80, boundPort: 80 },
  state: "active",
  stateReason: null,
  createdAtMs: 10,
  recentEvents: [],
};

function clientWith(
  callbacks: Partial<ChatStreamCallbacks>,
): StubStreamSession {
  const { wsStreamClient, session } = stubClientAtVersion({
    major: 1,
    minor: 66,
  });
  new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks(callbacks),
  });
  return session;
}

it("hands a portForwardsChanged frame with a forward on port 80 to onPortForwardsChanged", () => {
  const onPortForwardsChanged = vi.fn();
  const session = clientWith({ onPortForwardsChanged });

  session.deliver({
    kind: "portForwardsChanged",
    hasBinaryPayload: false,
    ...IDS,
    portForwards: [LOW_PORT_FORWARD],
  });

  expect(onPortForwardsChanged).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ portForwards: [LOW_PORT_FORWARD] }),
  );
});

it("hands a windowed snapshot carrying a forward on port 80 to onWindowedSnapshot", () => {
  const onWindowedSnapshot = vi.fn();
  const session = clientWith({ onWindowedSnapshot });
  const frame = snapshotEnvelope([], []);
  if (frame.snapshot === null || typeof frame.snapshot !== "object") {
    throw new Error("Expected a windowed snapshot fixture");
  }

  session.deliver({
    ...frame,
    snapshot: { ...frame.snapshot, portForwards: [LOW_PORT_FORWARD] },
  });

  expect(onWindowedSnapshot).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      snapshot: expect.objectContaining({ portForwards: [LOW_PORT_FORWARD] }),
    }),
  );
});
