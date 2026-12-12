import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import {
  createsLiveGreetings,
  liveGreetingState,
} from "@/lib/bots-in-tasks/live-greeting";

type Row = Parameters<typeof liveGreetingState>[0]["messages"][number];

const GREETING: Row = {
  id: botGreetingMessageId("chat-1"),
  role: "user",
  runState: null,
};
const PERSON: Row = { id: "person-1", role: "user", runState: null };
const ENDED_TURN: Row = { id: "turn-1", role: "assistant", runState: null };
const RUNNING_TURN: Row = {
  id: "turn-2",
  role: "assistant",
  runState: "running",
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
