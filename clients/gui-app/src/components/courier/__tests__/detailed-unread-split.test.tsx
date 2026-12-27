import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  ChatUnreadScope,
  DetailedUnreadReport,
} from "@/components/courier/courier-thread-provider";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { unreadSince } from "./courier-outside-folds-support";

vi.mock("@/components/courier/use-courier-chat", () => ({
  useCourierUnseenOnShow: () => ({
    visit: {},
    interval: { after: 10, upTo: 30 },
  }),
}));

function split(ids: string[]) {
  const turn = {
    ...makeMessageAt(0, "assistant", 20),
    segments: ids.map((id) => ({
      id,
      kind: "text" as const,
      markdown: id,
      isStreaming: false,
      ...(id.startsWith("reply")
        ? { externalReply: { sendId: id, status: "posted" as const } }
        : {}),
    })),
  };
  const rows = transcriptListRows({
    window: null,
    rendered: [turn],
    splitLongTurns: true,
    oldHistory: null,
  });
  const project = () =>
    projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: [turn],
      judgingApprovalIds: new Set(),
    });
  return { rows, project };
}

function reportFor({
  rows,
  project,
}: {
  rows: readonly TranscriptListRow[];
  project: () => readonly ChatMessage[];
}) {
  const report = vi.fn();
  render(
    <ChatUnreadScope chatId="bot" bot>
      <DetailedUnreadReport
        rows={rows}
        project={project}
        onUnreadLineChange={report}
      />
    </ChatUnreadScope>,
  );
  return report;
}

describe("Detailed unread replies before the exact count arrives", () => {
  it("counts a reply even when the Detailed part has no Focused counterpart", () => {
    const input = split(["work", "reply"]);
    expect(reportFor(input)).toHaveBeenLastCalledWith(
      expect.objectContaining({ count: 1, rowKey: input.rows[0].key }),
    );
  });

  it("counts both replies at the first Detailed row of the turn", () => {
    const input = split(["work", "reply-a", "reply-b"]);
    expect(reportFor(input)).toHaveBeenLastCalledWith(
      expect.objectContaining({ count: 2, rowKey: input.rows[0].key }),
    );
  });

  it("counts the whole turn when the only held part exists in both plans but names different text", () => {
    const { rows, project } = split(["work", "reply-a", "reply-b"]);
    expect(reportFor({ rows: [rows[1]], project })).toHaveBeenLastCalledWith(
      expect.objectContaining({ count: 2, rowKey: rows[1].key }),
    );
  });

  it("does not count work steps", () => {
    expect(reportFor(split(["work", "more work"]))).toHaveBeenLastCalledWith(
      null,
    );
  });

  it("does not borrow a reply for a part missing from the current plan", () => {
    const { rows, project } = split(["work", "reply"]);
    const row = rows[1];
    if (row.kind !== "hydrated") throw new Error("Expected a loaded part");
    expect(unreadSince([{ ...row, model: project()[0] }], 10)).toEqual({
      count: 0,
      from: null,
    });
  });
});
