import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import {
  offerSegment,
  recentIncidents,
} from "@/components/chat/__tests__/incident-fixtures";
import { buildChatFindRows } from "@/components/chat/chat-find-projection";
import {
  rowPaintsNothing,
  withholdPersonReactionRows,
  withholdUnpaintedRows,
} from "@/components/chat/chat-special-segment";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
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

describe("the PagerDuty Allow note", () => {
  const opening =
    "A person allowed the trigger the bot asked for on PagerDuty.";
  function outsideRow(
    provider: string,
    kind: "told" | "edited",
    content: string,
  ): ChatMessage {
    return {
      ...makeMessage(1, "user"),
      content,
      externalMessage: {
        sender: { displayName: null, provider },
        replyable: false,
        late: false,
        note: { kind },
      },
    };
  }

  it.each([opening, `${opening} It runs now.`])(
    "keeps only the offer in Detailed, Focused and Find after %s",
    (content) => {
      const note = outsideRow("pagerduty", "told", content);
      const past = recentIncidents(1_800_000_000_000);
      const offer = {
        ...makeMessage(2, "assistant"),
        segments: [offerSegment("offer-1", past)],
      };
      const detailed = withholdUnpaintedRows([note, offer]);
      expect(detailed).toEqual([offer]);
      const focused = projectCourierTranscript({
        messages: detailed,
        judgingApprovalIds: new Set(),
        exchangePeers: NO_EXCHANGE_PEERS,
      });
      expect(
        focused.map(({ id, segments }) => [
          id,
          segments.map((segment) => segment.id),
        ]),
      ).toEqual([[offer.id, ["offer-1"]]]);
      const rows = buildChatFindRows(
        [note, offer],
        "tile-1",
        new Set(),
        PLAIN_FIND_RENDERING,
      );
      expect(rows[0]).toMatchObject({ messageId: note.id, units: [] });
      expect(rows[1]?.units).toHaveLength(past.events.length);
    },
  );

  it.each([
    { provider: "slack", kind: "told", content: opening },
    { provider: "pagerduty", kind: "edited", content: opening },
    { provider: "pagerduty", kind: "told", content: `Quoted: ${opening}` },
  ] as const)(
    "keeps other outside notes visible ($provider / $kind)",
    ({ provider, kind, content }) => {
      const rows = [outsideRow(provider, kind, content)];
      expect(withholdUnpaintedRows(rows)).toBe(rows);
    },
  );
});

describe("withholdPersonReactionRows", () => {
  it("drops a person's reaction row and keeps the rows around it, in order", () => {
    const before = typedRow(1);
    const after = makeMessage(3, "assistant");

    expect(withholdPersonReactionRows([before, reactionRow(2), after])).toEqual(
      [before, after],
    );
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
