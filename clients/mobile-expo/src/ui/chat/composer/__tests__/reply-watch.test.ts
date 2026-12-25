import { markCourierExchange } from "@/components/courier/courier-bot-exchanges";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { describe, expect, it } from "vitest";
import { ReplyWatch, withoutSilentTurns } from "../reply-watch";

function row(id: string, completedAt: number | null): ChatMessage {
  return {
    id,
    role: "assistant",
    content: "",
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 0,
    completedAt,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

const ORIGIN = { epoch: 0, hydration: 0 };
const done = row("assistant:turn-1", 1);
const writing = () => [done, row("assistant:turn-2", null)];

describe("ReplyWatch", () => {
  it("keeps the same rows while a reply only grows", () => {
    const watch = new ReplyWatch();
    const first = watch.read(writing(), ORIGIN);
    expect(watch.read(writing(), ORIGIN)).toBe(first);
  });

  it.each([
    ["a reply ends", [done, row("assistant:turn-2", 2)]],
    ["a row is added", [...writing(), row("assistant:turn-3", null)]],
  ])("reads again when %s", (_what, rows) => {
    const watch = new ReplyWatch();
    const first = watch.read(writing(), ORIGIN);
    const next = watch.read(rows, ORIGIN);
    expect(next).not.toBe(first);
    expect(next.messages).toBe(rows);
  });

  it("never announces the replies a chat opens with", () => {
    const watch = new ReplyWatch();
    const empty = watch.read([], ORIGIN);
    const opened = watch.read(writing(), ORIGIN);
    expect(opened.baselineEpoch).not.toBe(empty.baselineEpoch);
    const settled = watch.read(writing(), ORIGIN);
    expect(settled.baselineEpoch).toBe(opened.baselineEpoch);
  });

  it.each([
    ["epoch", "baselineEpoch", { epoch: 1, hydration: 0 }],
    ["hydration number", "hydrationSequence", { epoch: 0, hydration: 1 }],
  ] as const)(
    "counts a changed %s on this read and the next, then settles",
    (_what, field, origin) => {
      const watch = new ReplyWatch();
      const before = watch.read(writing(), ORIGIN);
      const rows = writing();
      const changed = watch.read(rows, origin);
      expect(changed[field]).not.toBe(before[field]);
      expect(watch.read(rows, origin)).toBe(changed);
      const drawn = watch.read(writing(), origin);
      expect(drawn[field]).not.toBe(changed[field]);
      expect(watch.read(writing(), origin)).toBe(drawn);
    },
  );
});

/** A segment the bot view draws as a quiet line. */
function line(): MessageSegment {
  return markCourierExchange<MessageSegment>(
    { id: "line", kind: "text", markdown: "", isStreaming: false },
    {
      direction: "sent",
      peers: ["chat-2"],
      messages: 1,
      failed: 0,
      failedPeers: [],
      messageId: null,
    },
  );
}

const WORDS: MessageSegment = {
  id: "words",
  kind: "text",
  markdown: "Done",
  isStreaming: false,
};

describe("withoutSilentTurns", () => {
  it("drops a turn whose every row is only lines", () => {
    const rows = [
      { ...row("assistant:turn-1", 1), segments: [line()] },
      { ...row("assistant:turn-1:part:1", 1), segments: [line()] },
      { ...row("assistant:turn-2", 1), segments: [WORDS] },
    ];
    expect(withoutSilentTurns(rows)).toEqual([rows[2]]);
  });

  it("keeps a lines-only row of a turn that also has words", () => {
    const rows = [
      { ...row("assistant:turn-1", 1), segments: [line()] },
      { ...row("assistant:turn-1:part:1", 1), segments: [WORDS] },
    ];
    expect(withoutSilentTurns(rows)).toEqual(rows);
  });
});
