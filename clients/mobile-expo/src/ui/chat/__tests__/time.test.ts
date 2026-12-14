import { expect, it } from "vitest";
import type { Message } from "../../../client";
import { visibleMessages } from "../../../live/transcript";
import { joinBubbles, timeSeparator } from "../time";

const now = new Date(2026, 0, 1, 8, 37).getTime();
const format = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const reply: Message = {
  id: "reply",
  role: "assistant",
  text: "Ready",
  timestamp: now,
};
const question: Message = {
  id: "ask",
  role: "user",
  text: "Is it ready?",
  timestamp: now - 299999,
};

it("shares one time across a question and answer but keeps opposite bubbles separate", () => {
  const rows = [reply, question];
  expect(timeSeparator(rows, 1, now)).toBe(
    "Today " + format.format(now - 299999),
  );
  expect(timeSeparator(rows, 0, now)).toBeNull();
  expect(joinBubbles(question, reply)).toBe(false);
});
it("puts the separator and the bubble break at the same five-minute boundary", () => {
  const before = { ...reply, id: "older", timestamp: now - 300000 };
  expect(timeSeparator([reply, before], 0, now)).toBe(
    "Today " + format.format(now),
  );
  expect(joinBubbles(before, reply)).toBe(false);
  expect(joinBubbles({ ...before, timestamp: now - 299999 }, reply)).toBe(true);
});
it("splits adjacent messages at local midnight even across a new year", () => {
  const midnight = new Date(2026, 0, 1).getTime();
  const first = { ...reply, timestamp: midnight - 1 };
  const second = { ...reply, id: "next", timestamp: midnight };
  const rows = [second, first];
  expect(timeSeparator(rows, 1, now)).toBe(
    "Yesterday " + format.format(midnight - 1),
  );
  expect(timeSeparator(rows, 0, now)).toBe("Today " + format.format(midnight));
  expect(joinBubbles(first, second)).toBe(false);
});
it("does not let hidden work notes fill a pause or repeat a time across a page boundary", () => {
  const rows: Message[] = [
    { ...question, timestamp: now - 360000 },
    { ...reply, id: "note", role: "activity", timestamp: now - 180000 },
    reply,
  ];
  const focused = visibleMessages(rows, true).slice().reverse();
  expect(timeSeparator(focused, 0, now)).toBe("Today " + format.format(now));
  const detailed = visibleMessages(rows, false).slice().reverse();
  expect(timeSeparator(detailed.slice(0, 1), 0, now)).toBeTruthy();
  expect(timeSeparator(detailed, 0, now)).toBeNull();
});
it("skips untimed notices without inventing a new group", () => {
  const rows = [
    reply,
    { ...reply, id: "notice", timestamp: undefined },
    question,
  ];
  expect(timeSeparator(rows, 1, now)).toBeNull();
  expect(timeSeparator(rows, 0, now)).toBeNull();
});
