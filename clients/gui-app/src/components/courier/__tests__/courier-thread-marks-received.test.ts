import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

const AT = new Date(2026, 11, 16, 9).getTime();

function listRows(messages: ReadonlyArray<ChatMessage>) {
  const projected = projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers: new Map([["peer-agent", "peer-chat"]]),
  });
  return transcriptListRows({
    window: null,
    rendered: projected,
    splitLongTurns: true,
    oldHistory: null,
  });
}

describe("courierThreadMarks received exchange rows", () => {
  it("closes the bot run on the line without time, face, or unread mark", () => {
    const bot = {
      ...makeMessageAt(1, "assistant", AT - 1_000),
      segments: [
        {
          id: "bubble",
          kind: "text" as const,
          markdown: "sent",
          isStreaming: false,
          externalReply: { sendId: "bot-send", status: "posted" as const },
          sentAt: AT - 500,
        },
      ],
    };
    const received = {
      ...makeMessageAt(2, "user", AT),
      content: "incoming",
      agentSenderInfo: {
        agentId: "peer-agent",
        senderTitle: "Peer bot",
        expectReply: false,
        responseId: null,
      },
    };
    const rows = listRows([bot, received]);
    const line = rows[1];
    if (line.kind !== "hydrated") {
      throw new Error(
        `the received line was not projected into a list row: ${rows.map((row) => row.kind).join(",")}`,
      );
    }
    const key = line.key;
    expect(courierExchangeOf(line.model)?.direction).toBe("received");
    const marks = courierThreadMarks(rows, {
      now: AT,
      unseen: { after: AT - 1, upTo: AT + 1 },
      greetedAt: null,
      teamChat: true,
      group: true,
      viewerUserId: null,
      ownerUserId: null,
      authors: null,
    });

    expect(marks.authorStart.has(key)).toBe(false);
    expect(marks.cardRunTime.has(key)).toBe(false);
    expect(marks.personBubbleTime.has(received.id)).toBe(false);
    expect(marks.unreadFrom).toBeNull();
    expect(marks.afterRunEnd.has(key)).toBe(true);
  });
});
