import { expect, it, vi } from "vitest";
import { ChatStreamClient } from "../chat-stream-client";
import {
  IDS,
  noopCallbacks,
  snapshotEnvelope,
  stubClientAtVersion,
} from "./chat-stream-client-test-support";

it.each([46, 47])("delivers old wait-bearing chat frames on 1.%i", (minor) => {
  const { wsStreamClient, session } = stubClientAtVersion({ major: 1, minor });
  const onWindowedSnapshot = vi.fn();
  const onTurnStateChanged = vi.fn();
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({ onWindowedSnapshot, onTurnStateChanged }),
  });
  const accountWait = {
    reason: "needs-sign-in",
    source: { providerId: "claude-code", profileId: "profile-1" },
  };
  const frame = snapshotEnvelope([], []);
  const snapshot = frame.snapshot;
  if (snapshot === null || typeof snapshot !== "object") {
    throw new Error("Expected a windowed snapshot fixture");
  }
  try {
    session.deliver({
      ...frame,
      snapshot: { ...snapshot, accountWait, sendWouldQueue: true },
    });
    session.deliver({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      ...IDS,
      runStatus: "running",
      activeTurn: null,
      sendWouldQueue: true,
      accountWait,
    });

    expect(onWindowedSnapshot).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ...IDS,
        snapshot: expect.objectContaining({
          chat: expect.objectContaining({ id: "chat-1", title: "Chat" }),
          runStatus: "idle",
          sendWouldQueue: true,
        }),
      }),
    );
    expect(onWindowedSnapshot.mock.calls[0]?.[0]).not.toHaveProperty(
      "snapshot.accountWait",
    );
    expect(onTurnStateChanged).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ...IDS,
        runStatus: "running",
        activeTurn: null,
        sendWouldQueue: true,
      }),
    );
    expect(onTurnStateChanged.mock.calls[0]?.[0]).not.toHaveProperty(
      "accountWait",
    );
  } finally {
    client.close();
  }
});
