import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  rowPaintsNothing,
  withholdPersonReactionRows,
  withholdUnpaintedRows,
} from "@/components/chat/chat-special-segment";
import type { ChatMessage } from "@/stores/composer/chat-store";

const REACTION = {
  onMessageId: "record-1",
  onBlockId: "block-1",
  emoji: "👍",
} as const;

function reactionRow(index: number): ChatMessage {
  return {
    ...makeMessage(index, "user"),
    structuredContent: personReactionContent(REACTION),
  };
}

function typedRow(index: number): ChatMessage {
  return {
    ...makeMessage(index, "user"),
    structuredContent: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
      ],
    },
  };
}

describe("rowPaintsNothing", () => {
  it("is true for a person's reaction row, whatever its status", () => {
    expect(rowPaintsNothing(reactionRow(1))).toBe(true);
    expect(
      rowPaintsNothing({ ...reactionRow(2), statusLabel: "Sending" }),
    ).toBe(true);
  });

  it("is true for a cleared reaction", () => {
    expect(
      rowPaintsNothing({
        ...makeMessage(1, "user"),
        structuredContent: personReactionContent({ ...REACTION, emoji: null }),
      }),
    ).toBe(true);
  });

  it("is false for a reaction-shaped row an agent sent: it is drawn as its row", () => {
    expect(
      rowPaintsNothing({
        ...reactionRow(1),
        agentSenderInfo: {
          agentId: "agent-1",
          senderTitle: "Another agent",
          expectReply: false,
          responseId: null,
        },
      }),
    ).toBe(false);
  });

  it("is false for a typed user row, a user row with no content and an assistant row", () => {
    expect(rowPaintsNothing(typedRow(1))).toBe(false);
    expect(rowPaintsNothing(makeMessage(2, "user"))).toBe(false);
    expect(rowPaintsNothing(makeMessage(3, "assistant"))).toBe(false);
  });
});

describe("withholdUnpaintedRows", () => {
  it("keeps a person's reaction row: it still ends a turn for the bots view's projection", () => {
    const rows = [typedRow(1), reactionRow(2), makeMessage(3, "assistant")];

    expect(withholdUnpaintedRows(rows)).toBe(rows);
  });

  it("returns the same array when no row is a reaction", () => {
    const rows = [typedRow(1), makeMessage(2, "assistant")];

    expect(withholdUnpaintedRows(rows)).toBe(rows);
  });
});

describe("withholdPersonReactionRows", () => {
  it("drops a person's reaction row and keeps the rows around it, in order", () => {
    const before = typedRow(1);
    const after = makeMessage(3, "assistant");

    expect(
      withholdPersonReactionRows([before, reactionRow(2), after]),
    ).toEqual([before, after]);
  });

  it("keeps a reaction-shaped row an agent sent", () => {
    const fromAgent: ChatMessage = {
      ...reactionRow(1),
      agentSenderInfo: {
        agentId: "agent-1",
        senderTitle: "Another agent",
        expectReply: false,
        responseId: null,
      },
    };
    const rows = [fromAgent];

    expect(withholdPersonReactionRows(rows)).toBe(rows);
  });

  it("returns the same array when no row is a reaction", () => {
    const rows = [typedRow(1), makeMessage(2, "assistant")];

    expect(withholdPersonReactionRows(rows)).toBe(rows);
  });
});
