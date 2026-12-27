import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  CUT_AT,
  openTile,
  NEW_MESSAGE_ID,
  PLAIN,
  publishChats,
  FOLDED_AT_NEW_MESSAGE,
} from "./chat-tile-old-history-harness";
import {
  applyWord,
  emitRoleChangeMessages,
  emitWholeTextWork,
  openAs,
  saysHistory,
  WHOLE_TEXT_WORK,
  wholeTextWorkMessage,
  type RoleChangeWord,
} from "./chat-tile-role-change-harness";

const ORDERS: ReadonlyArray<
  readonly [RoleChangeWord, RoleChangeWord, RoleChangeWord]
> = [
  ["role", "list", "history"],
  ["role", "history", "list"],
  ["list", "role", "history"],
  ["list", "history", "role"],
  ["history", "role", "list"],
  ["history", "list", "role"],
];

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setLegendListScrollContainerScrollHeightOverride(700);
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

function sendBox(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Send" });
}

async function expectWholeText(): Promise<void> {
  expect(await screen.findByText(WHOLE_TEXT_WORK)).not.toBeNull();
}

describe("an open chat follows a role change", () => {
  it.each(ORDERS)(
    "worker to bot keeps the whole text through %s, %s, %s",
    async (...order) => {
      await openAs("worker");
      await settleLegendList();
      expect(sendBox()).toBeNull();
      await expectWholeText();
      let previousScroll = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      let viewChanges = 0;

      for (const [index, word] of order.entries()) {
        applyWord(word, "bot", index + 4);
        await settleLegendList();
        await expectWholeText();
        const nextScroll = document.querySelector(
          '[data-testid="chat-messages-scroll"]',
        );
        if (nextScroll !== previousScroll) viewChanges += 1;
        previousScroll = nextScroll;
      }
      expect(viewChanges).toBe(1);
      expect(sendBox()).not.toBeNull();
    },
  );

  it.each(ORDERS)(
    "bot to worker keeps the whole text through %s, %s, %s",
    async (...order) => {
      await openAs("bot");
      await settleLegendList();
      expect(sendBox()).not.toBeNull();
      await expectWholeText();
      let previousScroll = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      let viewChanges = 0;

      for (const [index, word] of order.entries()) {
        applyWord(word, "worker", index + 4);
        await settleLegendList();
        await expectWholeText();
        const nextScroll = document.querySelector(
          '[data-testid="chat-messages-scroll"]',
        );
        if (nextScroll !== previousScroll) viewChanges += 1;
        previousScroll = nextScroll;
        if (word === "role" || word === "list") expect(sendBox()).toBeNull();
        if (word === "role") {
          expect(
            screen.getByText(
              "Workers take their work from their bot. Message the bot instead.",
            ),
          ).not.toBeNull();
        }
      }
      expect(viewChanges).toBe(1);
      expect(sendBox()).toBeNull();
    },
  );

  it("hides bot work in a conversation until history says to show the whole text", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitWholeTextWork();
    await settleLegendList();
    expect(screen.queryByText(WHOLE_TEXT_WORK)).toBeNull();

    saysHistory({ version: 1, state: "unfolded" }, 4);

    await expectWholeText();
  });

  it("keeps a folded bot's text as a worker, unfolds it with the bot again, and folds at the later work", async () => {
    await openTile(FOLDED_AT_NEW_MESSAGE, { ...PLAIN, newMessage: true });
    emitWholeTextWork();
    expect(await screen.findByTestId("old-history-fold")).not.toBeNull();

    applyWord("role", "worker", 5);
    applyWord("list", "worker", 6);
    emitRoleChangeMessages(
      [
        wholeTextWorkMessage("role-change-work", 101),
        wholeTextWorkMessage("worker-work", 102),
      ],
      {
        chatRole: { kind: "agent" },
        accessVerdict: { kind: "refused", code: "agent" },
        history: {
          value: FOLDED_AT_NEW_MESSAGE,
          revision: 7,
        },
      },
    );

    applyWord("role", "bot", 8);
    await expectWholeText();
    expect(await screen.findByText("Working on worker-work.")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    applyWord("list", "bot", 9);
    await expectWholeText();
    expect(await screen.findByText("Working on worker-work.")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    applyWord("history", "bot", 10);
    await expectWholeText();
    expect(await screen.findByText("Working on worker-work.")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();

    saysHistory(
      {
        version: 1,
        state: "folded",
        messageId: NEW_MESSAGE_ID,
        at: CUT_AT,
      },
      11,
    );
    expect(await screen.findByTestId("old-history-fold")).not.toBeNull();
  });

  it("waits for the list to name the bot before offering Message Bot", async () => {
    await openAs("bot");
    publishChats(
      [
        {
          chatId: "chat-1",
          title: "Migrating chat",
          chatKind: "bot",
        },
        { chatId: "bot-a", title: "Bot A", chatKind: "bot" },
        { chatId: "bot-b", title: "Bot B", chatKind: "bot" },
      ],
      3,
    );
    applyWord("role", "worker", 4);
    expect(
      screen.getByText(
        "Workers take their work from their bot. Message the bot instead.",
      ),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Message / })).toBeNull();

    publishChats(
      [
        {
          chatId: "chat-1",
          title: "Migrating chat",
          chatKind: "agent",
          parentChatId: "bot-b",
          parentKind: "chat",
          oldHistory: { version: 1, state: "new" },
        },
        { chatId: "bot-a", title: "Bot A", chatKind: "bot" },
        { chatId: "bot-b", title: "Bot B", chatKind: "bot" },
      ],
      5,
    );

    expect(
      screen.getByRole("button", { name: /Message Bot B/ }),
    ).not.toBeNull();
  });
});
