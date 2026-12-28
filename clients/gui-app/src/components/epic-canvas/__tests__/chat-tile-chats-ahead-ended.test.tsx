import "./chat-tile-queue-edit-stubs";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { listChatRecords } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { emitPaged } from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  loadingState,
  NEWEST,
  rowId,
  rowsOnScreen,
} from "./chat-tile-paged-scene";
import { resetOpeningTile, task } from "./chat-tile-opening-text-scene";
import {
  TAIL_FROM,
  CHAT_ROWS,
  asThread,
  chatsShown,
  taskShown,
  openOnText,
  sayState,
  cleanUpChatsAhead,
} from "./chat-tile-chats-ahead-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpChatsAhead);

describe("before the task says which chats it has", () => {
  it.each([
    {
      list: "without its bot",
      rows: () => asThread(undefined).slice(1),
      opens: true,
    },
    { list: "without either", rows: () => [], opens: false },
  ])(
    "says no more whose thread it was once the host ended it, nor when the chat opens to a list $list",
    async ({ rows, opens }) => {
      const stream = await openOnText(() => asThread(undefined));
      const drawnHere = () => document.body.textContent;
      expect(drawnHere()).toContain("Release bot");

      sayState(stream, "ended");
      await settleLegendList();
      expect(drawnHere()).not.toContain("Release bot");

      // The chat is there to be opened all the same, and waits for the list.
      emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
      await answerAll(stream, CHAT_ROWS);
      expect(drawnHere()).not.toContain("Release bot");
      expect(loadingState()).not.toBeNull();

      act(() => {
        listChatRecords(task(), rows());
      });
      await answerAll(stream, CHAT_ROWS);
      expect(loadingState() === null).toBe(opens);
      expect(drawnHere()).not.toContain("Release bot");
    },
  );

  it("keeps an opened thread's view, and not its bot's name, when the host ends what it showed", async () => {
    const stream = await openOnText(() => asThread(undefined));
    emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
    await answerAll(stream, CHAT_ROWS);
    expect(screen.getByTestId("courier-thread-header").textContent).toContain(
      "Release bot",
    );

    sayState(stream, "ended");
    await settleLegendList();

    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(
      document.querySelector('[data-row-key] [aria-label="Reply"]'),
    ).not.toBeNull();
    expect(
      screen.getByTestId("courier-thread-header").textContent,
    ).not.toContain("Release bot");
    expect(chatsShown()).toEqual([]);
    expect(taskShown()).toBe(true);
  });
});
