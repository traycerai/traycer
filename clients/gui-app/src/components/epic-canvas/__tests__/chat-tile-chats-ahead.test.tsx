/**
 * The chat tile of a task that has not said yet which chats it has, over a host
 * that sends them beside the chat's text while it asks the cloud.
 */
import "./chat-tile-queue-edit-stubs";
import type { ReactNode } from "react";
import { createStore, useStore } from "zustand";
import { act, screen, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { useOpeningText } from "../renderers/use-opening-text";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import * as epicSessions from "@/lib/registries/epic-session-registry";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { emitOpeningState } from "@/stores/chats/__tests__/opening-text-frames";
import type { ChatRowsAhead } from "@/stores/epics/open-epic/chats-ahead";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { showsTask } from "@/stores/epics/open-epic/task-reload";
import { BOX_LISTS, watchHostCalls } from "./chat-tile-box-lists";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { emitPaged, jumpTo } from "./chat-tile-focused-jump-scene";
import { laneHostId } from "./chat-tile-old-history-harness";
import {
  answerAll,
  botChat,
  cleanUpPagedTileTest,
  emitTextAhead,
  listRows,
  loadingState,
  NEWEST,
  openPagedTile,
  openUnlistedTile,
  openWrappedTile,
  streams,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
  type TileStream,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { installTilePaint, paintFrame } from "./tile-paint-support";

/** The oldest row the host sends at first: enough for a screen of short rows. */
const TAIL_FROM = NEWEST - 19;
const CHAT = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
const CHAT_ROWS = botChat(true);

function row(
  chatId: string,
  title: string,
  patch: Partial<ChatRowsAhead[number]>,
): ChatRowsAhead[number] {
  return chatRowAhead(
    listedChatRecord({
      chatId,
      title,
      parentChatId: null,
      ownerUserId: "owner-1",
      originHostId: laneHostId(),
      docResident: false,
    }),
    patch,
  );
}

/** The tile's chat as a bot of the task's. */
const asBot = (): ChatRowsAhead => [
  row(CHAT_ARTIFACT.id, CHAT_ARTIFACT.name, {}),
];

/** The tile's chat as a thread of a bot's, begun from `anchorMessageId`. */
const asThread = (anchorMessageId: string | undefined): ChatRowsAhead => [
  row("bot-7", "Release bot", {}),
  row(CHAT_ARTIFACT.id, "Dates of the release", {
    parentChatId: "bot-7",
    threadOf: "bot-7",
    anchorMessageId,
  }),
];

function task(): OpenEpicStoreHandle {
  const handle = epicSessions.__getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected the open task");
  return handle;
}

const chatsShown = (): readonly string[] =>
  task()
    .store.getState()
    .chatsAhead?.flatMap(
      (ahead) => ahead.read(task().store.getState()).chats.allIds,
    ) ?? [];

/** Whether anything of the task is drawn. */
const taskShown = (): boolean => showsTask(task().store.getState());

/** The tile, its host having sent the chat's text beside `rows`. */
async function openOnText(rows: () => ChatRowsAhead): Promise<TileStream> {
  const stream = await openUnlistedTile();
  await sendText(stream, rows());
  return stream;
}

async function sendText(
  stream: TileStream,
  rows: ChatRowsAhead,
): Promise<void> {
  emitTextAhead(stream, CHAT_ROWS, TAIL_FROM, rows);
  await settleLegendList();
  paintFrame();
}

function sayState(stream: TileStream, state: "frozen" | "ended"): void {
  act(() => {
    emitOpeningState(stream.callbacks, CHAT, state);
  });
}

beforeEach(() => {
  resetPagedTileTest();
  watchHostCalls(BOX_LISTS, Promise.resolve());
  installTilePaint();
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanUpPagedTileTest();
});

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

  it.each(["same", "different"])(
    "draws a prewarmed chat only for its host when the task opens on the %s computer",
    async (where) => {
      const show = createStore<boolean>(() => false);
      function Pane({ children }: { children: ReactNode }) {
        if (!useStore(show)) return null;
        const handle = task();
        const current =
          where === "same" ? handle : { ...handle, hostId: "other-host" };
        return (
          <epicSessions.EpicSessionContext value={current}>
            {children}
          </epicSessions.EpicSessionContext>
        );
      }
      const stream = await openWrappedTile((tile) => <Pane>{tile}</Pane>);
      const host = laneHostId();
      const rows = asBot();
      epicSessions.handleHostIds.set(task(), null);
      expect(stream.callbacks.openingTranscript?.wanted()).toBe(true);
      await sendText(stream, rows);
      expect(chatsShown()).toEqual([]);
      const handle = getChatSessionRegistry().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        host,
      );
      expect(handle?.store.getState().openingTranscript).toBeTruthy();
      epicSessions.handleHostIds.set(
        task(),
        where === "same" ? host : "other-host",
      );
      act(() => show.setState(true));
      await settleLegendList();
      paintFrame();
      expect(streams).toHaveLength(1);
      if (where === "same") {
        expect(rowsOnScreen()).toContain(rowId(NEWEST));
        expect(chatsShown()).toEqual([CHAT_ARTIFACT.id]);
        expect(screen.queryByTestId("composer-editor")).not.toBeNull();
      } else {
        expect(loadingState()).not.toBeNull();
        expect(screen.queryByTestId("chat-messages-scroll")).toBeNull();
        expect(chatsShown()).toEqual([]);
        expect(screen.queryByTestId("composer-editor")).toBeNull();
      }
    },
  );

  it("waits for the snapshot when the opened bot runs on a different computer from the task", async () => {
    const stream = await openPagedTile();
    epicSessions.handleHostIds.set(task(), "task-host");
    expect(stream.callbacks.openingTranscript?.wanted()).toBe(false);
    await sendText(stream, asBot());
    expect(loadingState()).not.toBeNull();
    expect(chatsShown()).toEqual([]);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
    await answerAll(stream, CHAT_ROWS);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
  });

  it.each(["before drawing", "once drawn", "while hidden"])(
    "leaves the opening text behind when the task moves %s",
    async (when) => {
      await openOnText(asBot);
      const handle = getChatSessionRegistry().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        laneHostId(),
      );
      if (!handle) throw new Error("Expected a chat session");
      const text = handle.store.getState().openingTranscript;
      expect(text).not.toBeNull();
      let current = task();
      const { result, rerender } = renderHook(
        () =>
          useOpeningText({
            tabId: "tab",
            handle,
            hostId: laneHostId(),
            tileInstanceId: "tile",
            wanted: "focused",
            opening: { savedPlace: null, oldHistory: null },
            carried: false,
            drawn: when === "before drawing" ? null : text,
            visible: when !== "while hidden",
          }),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <epicSessions.EpicSessionContext value={current}>
              {children}
            </epicSessions.EpicSessionContext>
          ),
        },
      );
      expect(result.current).toBe(text);
      current = { ...current, hostId: "new-task-host" };
      rerender();
      expect(result.current).toBeNull();
    },
  );

  it("shows remote bots with the text and box and takes them all away together", async () => {
    const stream = await openOnText(() => [
      ...asBot(),
      row("away", "Remote", { origin: "foreign", originHostId: "other-host" }),
    ]);
    expect(chatsShown()).toEqual([CHAT_ARTIFACT.id, "away"]);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(screen.queryByTestId("composer-editor")).not.toBeNull();
    sayState(stream, "ended");
    await settleLegendList();
    expect(chatsShown()).toEqual([]);
    expect(listRows()).toBe(0);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });

  it("shows the task its chats with the text, until the host ends both", async () => {
    const stream = await openUnlistedTile();
    expect(chatsShown()).toEqual([]);

    await sendText(stream, asBot());
    expect(chatsShown()).toEqual([CHAT_ARTIFACT.id]);
    expect(task().store.getState().chats.allIds).toEqual([]);

    expect(taskShown()).toBe(true);
    sayState(stream, "ended");
    await settleLegendList();
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);
    expect(chatsShown()).toEqual([]);
    expect(taskShown()).toBe(false);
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

  it("shows neither from a hidden tile, nor once that is shown to what may no longer hold", async () => {
    const stream = await openUnlistedTile();
    setEvictedTilePaneVisible(false);
    await sendText(stream, asBot());
    expect(chatsShown()).toEqual([]);

    sayState(stream, "frozen");
    setEvictedTilePaneVisible(true);
    await settleLegendList();

    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);
    expect(chatsShown()).toEqual([]);
  });

  it("shows both when a hidden tile that got them is shown", async () => {
    const stream = await openUnlistedTile();
    setEvictedTilePaneVisible(false);
    await sendText(stream, asBot());

    setEvictedTilePaneVisible(true);
    await settleLegendList();

    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(chatsShown()).toEqual([CHAT_ARTIFACT.id]);
  });

  it("lets go of what a hidden tile drew once the host ends it, and opens as ever then", async () => {
    const stream = await openOnText(asBot);
    setEvictedTilePaneVisible(false);
    await settleLegendList();

    sayState(stream, "ended");
    await settleLegendList();
    setEvictedTilePaneVisible(true);
    await settleLegendList();
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);

    act(() => {
      listChatRecords(task(), asBot());
    });
    emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
    await answerAll(stream, CHAT_ROWS);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
  });

  it("shows neither once the host says that they may no longer hold", async () => {
    const stream = await openUnlistedTile();
    jumpTo({ kind: "message", messageId: rowId(NEWEST - 16) });
    await sendText(stream, asBot());
    expect(loadingState()).not.toBeNull();

    sayState(stream, "frozen");
    act(() => {
      useChatTranscriptJumpStore.setState(
        useChatTranscriptJumpStore.getInitialState(),
      );
    });
    await settleLegendList();

    expect(loadingState()).not.toBeNull();
    expect(chatsShown()).toEqual([]);
  });

  it("keeps what is drawn when the host says that it may no longer hold", async () => {
    const stream = await openOnText(asBot);

    sayState(stream, "frozen");
    await settleLegendList();

    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(chatsShown()).toEqual([CHAT_ARTIFACT.id]);
  });
});
