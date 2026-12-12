import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unacceptedLocalSend } from "@/stores/chats/__tests__/unaccepted-local-send";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

/**
 * The turn rail in a bot's bubble view, through the real list: its entries are
 * the person's messages the view draws.
 */

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

function agentSent(index: number, content: string, at: number): ChatMessage {
  return {
    ...userRow(index, content, at),
    agentSenderInfo: {
      agentId: "agent-other",
      senderTitle: "Other agent",
      expectReply: false,
      responseId: null,
    },
  };
}

function railEntries(): string[] {
  fireEvent.mouseEnter(
    screen.getByRole("group", { name: "Message minimap controls" }),
  );
  return Array.from(
    screen
      .getByTestId("chat-turn-minimap-card")
      .querySelectorAll("[data-minimap-list-row]"),
    (row) => row.textContent,
  );
}

describe("the turn rail in a bot's bubble view", () => {
  it("lists the person's messages in order, and never a message an agent sent", async () => {
    mount(
      scene(null, [
        agentSent(0, "Hello from the new bot", 90),
        userRow(1, "First question", 100),
        bubbleRow(2, "First answer", 110, false),
        agentSent(3, "Answer to a question", 120),
        userRow(4, "Second question", 130),
        bubbleRow(5, "Second answer", 140, false),
      ]),
    );
    await settle();

    expect(railEntries()).toEqual(["First question", "Second question"]);
  });

  it("lists another person's message in a group chat", async () => {
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
        {
          ...userRow(2, "Can you also check staging?", 120),
          senderUserId: "user-dana",
          senderLabel: "Dana",
        },
        bubbleRow(3, "Staging is green too.", 130, false),
      ]),
    );
    await settle();

    expect(railEntries()).toEqual([
      "Is the deploy green?",
      "Can you also check staging?",
    ]);
  });

  it("keeps the rail and its entries while the bot's turn still streams", async () => {
    mount(
      scene(null, [
        userRow(0, "First question", 100),
        bubbleRow(1, "First answer", 110, false),
        userRow(2, "Second question", 120),
        bubbleRow(3, "Working on it", 130, true),
      ]),
    );
    await settle();

    expect(screen.queryByTestId("chat-turn-minimap")).not.toBeNull();
    expect(railEntries()).toEqual(["First question", "Second question"]);
  });

  it("lists a send still on its way, as the Detailed view does", async () => {
    const sending = unacceptedLocalSend({
      messageId: "message-2",
      text: "Sending now",
      timestamp: 120,
    });
    const rows = [
      userRow(0, "First question", 100),
      bubbleRow(1, "First answer", 110, false),
      sending,
    ];
    mount(scene(null, rows));
    await settle();
    const inBubbles = railEntries();
    cleanup();

    mount({ ...scene(null, rows), courierSkin: false });
    await settle();

    expect(inBubbles).toEqual(["First question", "Sending now"]);
    expect(railEntries()).toEqual(inBubbles);
  });

  it("draws no rail when the minimap is hidden in the layout", async () => {
    useLayoutStore.getState().setRegionValues("minimap", { shown: "hidden" });
    mount(scene(null, [userRow(0, "First question", 100)]));
    await settle();
    await act(async () => undefined);

    expect(screen.queryByTestId("chat-turn-minimap")).toBeNull();
  });
});
