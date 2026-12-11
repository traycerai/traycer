import { describe, expect, it } from "vitest";
import type { StreamFrameEnvelope } from "../i-stream-session";
import { ChatStreamClient } from "../chat-stream-client";
import {
  noopCallbacks,
  stubClientAtVersion,
} from "./chat-stream-client-test-support";

/**
 * `personWriteChanged` (`chat.subscribe@1.52`): the chat's own host restates
 * its answer to a person's write. The client hands it to
 * `onPersonWriteChanged` and to no other callback, on the windowed line and on
 * the legacy one.
 */

function personWriteFrame(
  chatKind: "bot" | "agent" | null,
  personWriteRefusal: { code: string; reason: string } | null,
): StreamFrameEnvelope {
  return {
    kind: "personWriteChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    chatKind,
    personWriteRefusal,
  };
}

const REFUSAL = {
  code: "CHAT_BEING_UPDATED",
  reason: "This chat is read-only until its update finishes.",
};

it("delivers a 1.53 retirement hold and its clear to turn-state consumers", () => {
  const { wsStreamClient, session } = stubClientAtVersion({
    major: 1,
    minor: 53,
  });
  const calls: Array<{ name: string; frame: unknown }> = [];
  const client = new ChatStreamClient({
    wsStreamClient,
    epicId: "epic-1",
    chatId: "chat-1",
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: recordedCallbacks(calls),
  });
  for (const retirementHold of [{ kind: "previous_run" }, null]) {
    session.deliver({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      runStatus: "running",
      activeTurn: null,
      retirementHold,
    });
  }
  expect(calls.map((call) => call.name)).toEqual([
    "onTurnStateChanged",
    "onTurnStateChanged",
  ]);
  expect(calls[0]?.frame).toMatchObject({
    retirementHold: { kind: "previous_run" },
  });
  expect(calls[1]?.frame).toMatchObject({ retirementHold: null });
  client.close();
});

/** Every callback records its own name; `readSkeletonResume` is a read, not a frame. */
function recordedCallbacks(calls: Array<{ name: string; frame: unknown }>) {
  const base = noopCallbacks({});
  const recorded = Object.fromEntries(
    Object.keys(base).flatMap((name) =>
      name === "readSkeletonResume"
        ? []
        : [
            [
              name,
              (frame: unknown) => {
                calls.push({ name, frame });
              },
            ],
          ],
    ),
  );
  return { ...base, ...recorded };
}

describe.each([
  ["the windowed line (1.52)", { major: 1, minor: 52 }],
  ["the legacy line (1.7)", { major: 1, minor: 7 }],
] as const)("ChatStreamClient personWriteChanged on %s", (_line, version) => {
  it("reaches onPersonWriteChanged with the frame, and no other callback", () => {
    const { wsStreamClient, session } = stubClientAtVersion(version);
    const calls: Array<{ name: string; frame: unknown }> = [];
    const client = new ChatStreamClient({
      wsStreamClient,
      epicId: "epic-1",
      chatId: "chat-1",
      expected: null,
      expectationChecked: false,
      onExpectationChecked: () => undefined,
      callbacks: recordedCallbacks(calls),
    });

    session.deliver(personWriteFrame("agent", REFUSAL));
    session.deliver(personWriteFrame("bot", null));

    expect(calls.map((call) => call.name)).toEqual([
      "onPersonWriteChanged",
      "onPersonWriteChanged",
    ]);
    expect(calls[0]?.frame).toMatchObject({
      kind: "personWriteChanged",
      chatKind: "agent",
      personWriteRefusal: REFUSAL,
    });
    expect(calls[1]?.frame).toMatchObject({
      chatKind: "bot",
      personWriteRefusal: null,
    });
    client.close();
  });
});
