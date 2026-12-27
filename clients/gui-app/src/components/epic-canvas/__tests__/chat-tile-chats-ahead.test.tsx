/**
 * The chat tile of a task that has not said yet which chats it has, over a host
 * that sends them beside the chat's text while it asks the cloud.
 */
import "./chat-tile-queue-edit-stubs";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type { ChatRowsAhead } from "@/stores/epics/open-epic/chats-ahead";
import { listChatRecords } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { emitPaged } from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  loadingState,
  NEWEST,
  rowId,
  rowsOnScreen,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT } from "./chat-tile-queue-edit-harness";
import { resetOpeningTile, task } from "./chat-tile-opening-text-scene";
import {
  TAIL_FROM,
  CHAT_ROWS,
  row,
  asBot,
  chatsShown,
  taskShown,
  openOnText,
  sayState,
  cleanUpChatsAhead,
} from "./chat-tile-chats-ahead-scene";

/** The tile's chat as a thread of a bot's, begun from `anchorMessageId`. */
const asThread = (anchorMessageId: string | undefined): ChatRowsAhead => [
  row("bot-7", "Release bot", {}),
  row(CHAT_ARTIFACT.id, "Dates of the release", {
    parentChatId: "bot-7",
    threadOf: "bot-7",
    anchorMessageId,
  }),
];

beforeEach(resetOpeningTile);
afterEach(cleanUpChatsAhead);

describe("before the task says which chats it has", () => {
  it.each([
    { chat: "a bot's chat", rows: asBot, header: null },
    {
      chat: "a thread",
      rows: () => asThread(undefined),
      header: "Release bot",
    },
  ])(
    "draws $chat in its own view, and nothing of it changes with the list or the yes",
    async ({ rows, header }) => {
      const stream = await openOnText(rows);

      expect(loadingState()).toBeNull();
      expect(rowsOnScreen()).toContain(rowId(NEWEST));
      expect(
        document.querySelector('[data-row-key] [aria-label="Reply"]'),
      ).not.toBeNull();
      expect(
        screen.queryByTestId("courier-thread-header")?.textContent ?? null,
      ).toEqual(header === null ? null : expect.stringContaining(header));
      const drawn = screen.getByTestId("chat-messages-scroll").outerHTML;
      const headed = screen.queryByTestId("courier-thread-header")?.outerHTML;

      act(() => {
        listChatRecords(task(), rows());
      });
      await settleLegendList();
      expect(screen.getByTestId("chat-messages-scroll").outerHTML).toBe(drawn);

      emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
      await answerAll(stream, CHAT_ROWS);
      expect(rowsOnScreen()).toContain(rowId(NEWEST));
      expect(screen.queryByTestId("courier-thread-header")?.outerHTML).toBe(
        headed,
      );
    },
  );

  it("waits with a thread that quotes the message it began from, which only the bot's chat has", async () => {
    const stream = await openOnText(() => asThread("message-in-the-bot"));

    expect(loadingState()).not.toBeNull();
    expect(chatsShown()).toEqual([]);

    emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
    await answerAll(stream, CHAT_ROWS);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
  });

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
