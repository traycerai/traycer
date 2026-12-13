import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { setLegendListScrollContainerScrollHeightOverride } from "./legend-list-test-environment";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

/**
 * "Open in Detailed view" on a bot's bubble switches the chat to the Detailed
 * view and asks for a jump to the bubble's block. The chat tile keys its list
 * by view, so the switch mounts a fresh transcript list that is handed the
 * request at mount: it has to land the message with no earlier scroll to
 * build on.
 */
describe("the Detailed view's list mounted with a pending block request", () => {
  it("lands the message holding the block at the navigation offset", async () => {
    const target: ChatMessage = {
      ...makeMessageAt(10, "assistant", 510),
      completedAt: 520,
      segments: [sendTool("send-target", "The deploy is done.")],
    };
    const rows: ChatMessage[] = [];
    for (let i = 0; i < 5; i += 1) {
      rows.push(userRow(i * 2, `Question ${String(i)}`, 100 + i * 100));
      rows.push(
        bubbleRow(i * 2 + 1, `Reply ${String(i)}`, 110 + i * 100, false),
      );
    }
    const later: ChatMessage[] = [];
    for (let i = 0; i < 4; i += 1) {
      later.push(userRow(11 + i * 2, `Follow-up ${String(i)}`, 600 + i * 100));
      later.push(
        bubbleRow(
          12 + i * 2,
          `Follow-up reply ${String(i)}`,
          610 + i * 100,
          false,
        ),
      );
    }
    setLegendListScrollContainerScrollHeightOverride(2_400);

    mount({
      ...scene(null, [...rows, target, ...later]),
      courierSkin: false,
      scrollRequest: {
        kind: "message",
        messageId: "message-10",
        blockId: "send-target",
        requestId: 1,
      },
    });
    await settle();

    const row = rowOf("message-10");
    if (row === null) throw new Error("the target message is not mounted");
    expect(row.getBoundingClientRect().top).toBe(
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
  });
});
