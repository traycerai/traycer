import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { expect, it } from "vitest";
import { saidRows } from "../rows";

const noon = new Date(2026, 5, 15, 12, 0).getTime();
const minute = 60_000;

function event(
  id: number,
  author: string | null,
  timestamp: number,
  messageText: string | null,
): CommGraphEvent {
  return {
    id,
    hostId: "host",
    kind: "a2a_message",
    timestamp,
    senderAgentId: author,
    receiverAgentId: "peer",
    responseId: null,
    inReplyTo: null,
    expectReply: null,
    messageText,
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  };
}

const flags = (rows: ReturnType<typeof saidRows>) =>
  rows.map(({ author, dated, opens, closes }) => ({
    author,
    dated,
    opens,
    closes,
  }));

it("groups one author's messages and breaks on a new author or a pause", () => {
  const rows = saidRows(
    [
      event(1, "a", noon, "one"),
      event(2, "a", noon + minute, "two"),
      event(3, "b", noon + 2 * minute, "three"),
      event(4, "b", noon + 20 * minute, "four"),
    ],
    [],
  );
  expect(flags(rows)).toEqual([
    { author: "a", dated: true, opens: true, closes: false },
    { author: "a", dated: false, opens: false, closes: true },
    { author: "b", dated: false, opens: true, closes: true },
    { author: "b", dated: true, opens: true, closes: true },
  ]);
});

it("leaves out events with no sender or no words", () => {
  const rows = saidRows(
    [
      event(1, null, noon, "notice"),
      event(2, "a", noon, "  "),
      event(3, "a", noon, null),
      event(4, "a", noon, "words"),
    ],
    [],
  );
  expect(rows.map((row) => row.text)).toEqual(["words"]);
});

it("keeps the rows that stay the same and redraws the one that stops closing", () => {
  const first = [event(1, "a", noon, "one"), event(2, "a", noon, "two")];
  const before = saidRows(first, []);
  expect(saidRows(first, before)).toBe(before);
  const after = saidRows([...first, event(3, "a", noon, "three")], before);
  expect(after[0]).toBe(before[0]);
  expect(after[1]).not.toBe(before[1]);
  expect(after[1].closes).toBe(false);
});
