import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import { createsLiveGreetings } from "@/lib/bots-in-tasks/live-greeting";
import { liveGreetingState } from "@/lib/bots-in-tasks/bot-greeting-row";

type Row = Parameters<typeof liveGreetingState>[0]["messages"][number];

function senderOf(agentId: string): Row["agentSenderInfo"] {
  return { agentId, senderTitle: null, expectReply: false, responseId: null };
}

const GREETING: Row = {
  id: botGreetingMessageId("chat-1"),
  role: "user",
  runState: null,
  agentSenderInfo: senderOf(TRAYCER_SYSTEM_SENDER_AGENT_ID),
};
const PERSON: Row = {
  id: "person-1",
  role: "user",
  runState: null,
  agentSenderInfo: null,
};
const ENDED_TURN: Row = {
  id: "turn-1",
  role: "assistant",
  runState: null,
  agentSenderInfo: null,
};
const RUNNING_TURN: Row = {
  id: "turn-2",
  role: "assistant",
  runState: "running",
  agentSenderInfo: null,
};

describe("liveGreetingState", () => {
  it.each([
    ["no greeting row", [PERSON, ENDED_TURN], false, "absent"],
    ["the greeting row alone", [GREETING], false, "working"],
    ["a turn flagged as working", [GREETING, ENDED_TURN], true, "working"],
    ["a turn still running", [GREETING, RUNNING_TURN], false, "working"],
    ["only ended turns", [GREETING, ENDED_TURN], false, "ended"],
    [
      "the person's message after it",
      [GREETING, ENDED_TURN, PERSON],
      false,
      "answered",
    ],
    [
      "the person's answer right after it",
      [GREETING, PERSON],
      true,
      "answered",
    ],
  ] as const)("%s reads as %s", (_case, messages, working, expected) => {
    expect(liveGreetingState({ messages, working })).toBe(expected);
  });
});

const PEER_ROW: Row = {
  id: "peer-1",
  role: "user",
  runState: null,
  agentSenderInfo: senderOf("agent-7"),
};
const TRAYCER_NOTE: Row = {
  id: "note-1",
  role: "user",
  runState: null,
  agentSenderInfo: senderOf(TRAYCER_SYSTEM_SENDER_AGENT_ID),
};
const PERSON_ANSWER: Row = {
  id: "request-answer:request-1",
  role: "user",
  runState: null,
  agentSenderInfo: senderOf(TRAYCER_SYSTEM_SENDER_AGENT_ID),
};

describe("whose word ends a greeting's waiting", () => {
  it.each([
    [
      "a peer's row and a running turn",
      [GREETING, PEER_ROW, RUNNING_TURN],
      false,
      "working",
    ],
    [
      "a peer's row while a turn is queued",
      [GREETING, PEER_ROW],
      true,
      "working",
    ],
    [
      "a Traycer note that is not an answer",
      [GREETING, TRAYCER_NOTE, ENDED_TURN],
      false,
      "ended",
    ],
    [
      "the person's answer to a question, which Traycer delivers",
      [GREETING, ENDED_TURN, PERSON_ANSWER],
      false,
      "answered",
    ],
  ] as const)("%s reads as %s", (_case, messages, working, expected) => {
    expect(liveGreetingState({ messages, working })).toBe(expected);
  });

  it("a greeting row that is not the chat's first row reads as absent", () => {
    expect(
      liveGreetingState({ messages: [PERSON, GREETING], working: true }),
    ).toBe("absent");
  });
});

describe("a row under the greeting's reserved id", () => {
  it.each([
    ["another agent", senderOf("agent-7")],
    ["no sender", null],
  ] as const)(
    "from %s is an ordinary row: the greeting is absent",
    (_who, sender) => {
      const forged: Row = { ...GREETING, agentSenderInfo: sender };
      expect(liveGreetingState({ messages: [forged], working: false })).toBe(
        "absent",
      );
    },
  );
});

describe("createsLiveGreetings", () => {
  it.each([
    ["an unknown version", null, false],
    ["a method the computer lacks", false, false],
    ["1.6", { major: 1, minor: 6 }, false],
    ["1.7", { major: 1, minor: 7 }, true],
  ] as const)("%s: %s", (_case, version, expected) => {
    expect(createsLiveGreetings(version)).toBe(expected);
  });
});
