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
import { openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  applyWord,
  emitWholeTextWork,
  openAsWorker,
  saysHistory,
  WHOLE_TEXT_WORK,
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
      await openAsWorker();
      await settleLegendList();
      expect(sendBox()).toBeNull();
      await expectWholeText();
      let previousScroll = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      let viewChanges = 0;

      for (const [index, word] of order.entries()) {
        applyWord(word, index + 4);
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

  it("hides bot work in a conversation until history says to show the whole text", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitWholeTextWork();
    await settleLegendList();
    expect(screen.queryByText(WHOLE_TEXT_WORK)).toBeNull();

    saysHistory({ version: 1, state: "unfolded" }, 4);

    await expectWholeText();
  });
});
