import "./chat-tile-queue-edit-stubs";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { listChatRecords } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { emitPaged, jumpTo } from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  listRows,
  loadingState,
  NEWEST,
  openUnlistedTile,
  rowId,
  rowsOnScreen,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT } from "./chat-tile-queue-edit-harness";
import { resetOpeningTile, task } from "./chat-tile-opening-text-scene";
import {
  TAIL_FROM,
  CHAT_ROWS,
  asBot,
  chatsShown,
  taskShown,
  openOnText,
  sendText,
  sayState,
  cleanUpChatsAhead,
} from "./chat-tile-chats-ahead-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpChatsAhead);

describe("before the task says which chats it has", () => {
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
