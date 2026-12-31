import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  rateLimitedRows,
  settledRow,
} from "@/components/courier/__tests__/courier-failure-fixtures";
import {
  localBlockTarget,
  segmentKey,
  setSegmentSource,
} from "@/stores/chats/segment-block-ids";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { makeMessage } from "./chat-message-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mountChat,
  scene,
  sendTool,
  settle,
} from "./chat-messages-old-history-helpers";
import { advanceLegendListTime } from "./legend-list-test-environment";

vi.mock("@/components/courier/use-courier-exchange-peers", () => {
  const peers = new Map([["peer", "peer-chat"]]);
  return { useCourierExchangePeers: () => peers };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

beforeEach(installOldHistoryEnvironment);
afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

async function highlight(
  rows: readonly ChatMessage[],
  focused: boolean,
  blockId: string,
) {
  const chat = mountChat(
    { ...scene(null, rows), courierSkin: focused },
    "agent",
  );
  await settle();
  chat.update({
    scrollRequest: {
      kind: "message",
      messageId: rows[0].id,
      blockId,
      requestId: 1,
    },
  });
  await settle();
  await act(async () => advanceLegendListTime(300));
  await settle();
  const hits = document.querySelectorAll("[data-navigation-highlighted=true]");
  expect(hits).toHaveLength(1);
  return hits[0];
}

function send(index: number): ToolSegment {
  const tool = sendTool("send", "hello");
  const segment = {
    ...tool,
    agentMessageSend: {
      receiverAgentId: "peer",
      message: "hello",
      responseId: null,
      expectReply: false,
    },
  };
  setSegmentSource(segment, String(index));
  return segment;
}

it.each([2, 3])(
  "highlights the first send on a Focused exchange of %i messages",
  async (count) => {
    const first = send(1);
    const rows = [
      {
        ...makeMessage(1, "assistant"),
        segments: [sendTool("person", "Checking"), first],
      },
      {
        ...makeMessage(2, "user"),
        agentSenderInfo: {
          agentId: "peer",
          senderTitle: null,
          expectReply: false,
          responseId: null,
        },
      },
      { ...makeMessage(3, "assistant"), segments: [send(3)] },
    ].slice(0, count);
    const hit = await highlight(rows, true, localBlockTarget(first));
    expect(hit.textContent).toContain(`Exchanged ${String(count)} messages`);
    expect(hit.textContent).not.toContain("Checking");
  },
);

it.each(["Detailed", "Focused"])(
  "highlights the failure that shows a settled notice in %s",
  async (view) => {
    const rows = rateLimitedRows(1, [0, 3]).map((original, index) => {
      const row = settledRow(original, index + 1);
      for (const part of row.segments) setSegmentSource(part, row.id);
      return {
        ...row,
        routingSettledNoticeId: segmentKey(row.segments[0]),
        manualRungAnchorId: segmentKey(row.segments[1]),
      };
    });
    const hit = await highlight(
      rows,
      view === "Focused",
      localBlockTarget(rows[0].segments[0]),
    );
    expect(hit.getAttribute("data-block-id")).toBe("error-1");
  },
);
