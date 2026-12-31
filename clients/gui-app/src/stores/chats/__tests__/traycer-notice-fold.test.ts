import { describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { foldTraycerNoticeRows } from "@/stores/chats/traycer-notice-fold";
import type { ChatMessage } from "@/stores/composer/chat-store";

function notice(id: string): ChatMessage {
  return {
    ...makeMessageAt(0, "user", 1_000),
    id,
    content: `text of ${id}`,
    agentSenderInfo: {
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: "Traycer",
      expectReply: false,
      responseId: null,
    },
  };
}

function row(id: string, role: "user" | "assistant"): ChatMessage {
  return { ...makeMessageAt(0, role, 1_000), id };
}

function drawn(rows: ReadonlyArray<ChatMessage>) {
  return rows.map((message) => ({
    id: message.id,
    notices: message.traycerNotices?.map((entry) => entry.id) ?? null,
    close: message.closeToNext === true,
  }));
}

describe("foldTraycerNoticeRows", () => {
  it("folds each run into its newest row, and closes the gaps to the agent's work", () => {
    const rows = [
      row("work-1", "assistant"),
      notice("n-1"),
      notice("n-2"),
      row("work-2", "assistant"),
      notice("n-3"),
      row("ask", "user"),
    ];

    expect(drawn(foldTraycerNoticeRows(rows, null))).toEqual([
      { id: "work-1", notices: null, close: true },
      { id: "n-2", notices: ["n-1", "n-2"], close: true },
      { id: "work-2", notices: null, close: true },
      { id: "n-3", notices: ["n-3"], close: false },
      { id: "ask", notices: null, close: false },
    ]);
  });

  it("leaves a person's answer to a request, which Traycer also sends, a row of its own", () => {
    const rows = [notice("n-1"), notice("request-answer:q1"), notice("n-2")];

    expect(foldTraycerNoticeRows(rows, null).map(({ id }) => id)).toEqual([
      "n-1",
      "request-answer:q1",
      "n-2",
    ]);
  });

  describe("on the windowed line", () => {
    const ids = ["n-1", "n-2", "n-3"];

    it("keeps notices apart across a row the client has not loaded", () => {
      const window = windowOf({
        rowCount: 3,
        spans: [span(0, ["n-1"]), span(2, ["n-3"])],
        skeleton: ids.map(skeletonEntry),
        skeletonComplete: true,
        invalidated: false,
      });

      const folded = foldTraycerNoticeRows(
        [notice("n-1"), notice("n-3")],
        window,
      );

      expect(drawn(folded)).toEqual([
        { id: "n-1", notices: ["n-1"], close: false },
        { id: "n-3", notices: ["n-3"], close: true },
      ]);
    });

    it.each([
      ["a view that draws notices", true, [["hydrated", "n-3"]]],
      ["a view that draws none", false, []],
    ] as const)(
      "leaves no placeholder in %s for a folded notice no span has served",
      (_view, drawsNotices, expected) => {
        const window = windowOf({
          rowCount: 3,
          spans: [span(2, ["n-3"])],
          skeleton: ids.map(skeletonEntry),
          skeletonComplete: true,
          invalidated: false,
        });
        const projected = foldTraycerNoticeRows(ids.map(notice), window);

        const rows = transcriptListRows({
          window,
          rendered: drawsNotices ? projected : [],
          projected,
          splitLongTurns: false,
          oldHistory: null,
        });

        expect(rows.map(({ kind, key }) => [kind, key])).toEqual(expected);
      },
    );
  });
});
