import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  HOST,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCourierGroupChatStore } from "@/stores/courier/courier-group-chat-store";
import {
  readCourierReply,
  clearCourierReply,
} from "@/stores/courier/courier-reply-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

/**
 * A bot's chat in the bubbles view, through the real list: who each row
 * shows, and what replying to another person's bubble names.
 */

const VIEWER_ID = "user-viewer";

function teammateRow(index: number, content: string, at: number): ChatMessage {
  return {
    ...userRow(index, content, at),
    senderUserId: "user-dana",
    senderLabel: "Dana Okafor",
  };
}

/** The viewer, the bot, a teammate, then the bot again. */
const GROUP_ROWS: ReadonlyArray<ChatMessage> = [
  userRow(0, "Is the deploy green?", 100),
  bubbleRow(1, "Yes, it is green.", 110, false),
  bubbleRow(2, "Rollback is ready.", 120, false),
  teammateRow(3, "Can you also check staging?", 130),
  bubbleRow(4, "Staging is green too.", 140, false),
];

const MASCOT = `[data-testid="bot-mascot-${BOT}"]`;

beforeEach(() => {
  installOldHistoryEnvironment();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: VIEWER_ID,
      userName: "Vera Viewer",
      email: "vera@example.com",
    },
  });
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  useAuthStore.setState({ status: "signed-out", profile: null });
  useCourierGroupChatStore.setState({ chatIds: {} });
  clearCourierReply({ hostId: HOST, chatId: BOT });
});

function rowOfMessage(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-message-id="${id}"][data-row-key]`,
  );
  if (row === null) throw new Error(`row ${id} is not drawn`);
  return row;
}

describe("a bot's chat bubbles when another person writes in it", () => {
  it("draws the mascot once per bot run, the teammate's avatar and name, and no face on the viewer's rows", async () => {
    mount(scene(null, GROUP_ROWS));
    await settle();

    // Two bot runs, each opened with one mascot, though the first holds two rows.
    expect(document.querySelectorAll(MASCOT)).toHaveLength(2);
    expect(rowOfMessage("message-1").querySelector(MASCOT)).not.toBeNull();
    expect(rowOfMessage("message-2").querySelector(MASCOT)).toBeNull();
    expect(rowOfMessage("message-4").querySelector(MASCOT)).not.toBeNull();

    const teammate = rowOfMessage("message-3");
    expect(within(teammate).getByText("Dana Okafor")).toBeTruthy();
    expect(within(teammate).getAllByTestId("person-avatar")).toHaveLength(1);
    expect(
      teammate.querySelector('[data-courier-author="person"]'),
    ).not.toBeNull();

    const mine = rowOfMessage("message-0");
    expect(mine.querySelector("[data-courier-author]")).toBeNull();
    expect(within(mine).queryByTestId("person-avatar")).toBeNull();
  });

  it("shows no mascot or avatar in a chat only the viewer writes in", async () => {
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
      ]),
    );
    await settle();

    expect(document.querySelector("[data-courier-author]")).toBeNull();
    expect(document.querySelector(MASCOT)).toBeNull();
    expect(screen.queryByTestId("person-avatar")).toBeNull();
  });

  it("stays a group chat after the teammate's rows are gone from the list", async () => {
    const mounted = mount(scene(null, GROUP_ROWS));
    await settle();
    expect(useCourierGroupChatStore.getState().chatIds).toHaveProperty(BOT);

    mounted.update({
      messages: GROUP_ROWS.filter((row) => row.senderUserId === undefined),
    });
    await settle();

    expect(screen.queryByTestId("person-avatar")).toBeNull();
    expect(document.querySelectorAll(MASCOT).length).toBeGreaterThan(0);
  });

  it("names the teammate as the author when the viewer replies to their bubble", async () => {
    mount(scene(null, GROUP_ROWS));
    await settle();

    const reply = within(rowOfMessage("message-3")).getByRole("button", {
      name: "Reply",
    });
    fireEvent.click(reply);

    expect(readCourierReply({ hostId: HOST, chatId: BOT })).toMatchObject({
      author: "Dana Okafor",
      text: "Can you also check staging?",
      quoted: { kind: "message", messageId: "message-3" },
    });
  });

  it("names the viewer as the author when they reply to their own bubble", async () => {
    mount(scene(null, GROUP_ROWS));
    await settle();

    fireEvent.click(
      within(rowOfMessage("message-0")).getByRole("button", { name: "Reply" }),
    );

    expect(readCourierReply({ hostId: HOST, chatId: BOT })?.author).toBe("You");
  });
});
