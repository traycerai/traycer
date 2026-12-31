/**
 * What a jump does in the Focused view, which lists fewer rows than the
 * Detailed view and draws less of each.
 */
import "./chat-tile-queue-edit-stubs";
import {
  outsideRow,
  priya,
  DAY_ONE,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS } from "@/components/chat/chat-navigation-highlight";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  readCourierDetailedView,
  setCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { emitMessages, openTile, PLAIN } from "./chat-tile-old-history-harness";
import { opening } from "./chat-tile-courier-reactions-fixtures";
import {
  around,
  emitPaged,
  expectLandedOn,
  HELPER_ITEM,
  HELPER_ROW,
  helperChat,
  highlighted,
  HIDDEN_READ,
  jumpTo,
  longChat,
  mixedTurn,
  mountedRow,
  openedReads,
  personTurns,
  placeAfterRows,
  pressHelper,
  rowOf,
  scrollTop,
  sends,
  serveRanges,
  showDetailed,
  silentTurn,
  skeletonOf,
  steeredTurn,
  type PagedChat,
  type PagedStream,
  type ViewPlace,
} from "./chat-tile-focused-jump-scene";

beforeEach(() => {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  useToolOpenStore.setState({ openIds: new Set() });
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

async function openFocused(messages: ReadonlyArray<Message>): Promise<void> {
  await openTile({ version: 1, state: "new" }, PLAIN);
  emitMessages(messages);
  await settleLegendList();
  setLegendListScrollContainerScrollHeightOverride(3_000);
}

/** Where the view is once messages have arrived below. */
async function afterNewMessages(
  messages: ReadonlyArray<Message>,
): Promise<ViewPlace> {
  const before = scrollTop();
  setLegendListScrollContainerScrollHeightOverride(4_000);
  emitMessages([...messages, ...sends(90, 3)]);
  await settleLegendList();
  return placeAfterRows(before, 3);
}

describe("a jump in the Focused view", () => {
  it("opens a linked arrival inside a folded line without leaving Focused", async () => {
    const arrivals = Array.from({ length: 6 }, (_, i) =>
      outsideRow(priya("ask" + i, DAY_ONE + i)),
    );
    await openFocused([opening(), ...arrivals]);
    expect(screen.getByTestId("outside-fold")).toBeTruthy();
    expect(mountedRow("ask0")).toBeNull();
    jumpTo({ kind: "message", messageId: "ask0" });
    await settleLegendList();
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
    expect(mountedRow("ask0")).not.toBeNull();
  });

  it("lands a loaded message of the person's and stops following the end", async () => {
    const messages = personTurns();
    await openFocused(messages);

    jumpTo({ kind: "message", messageId: "message-person" });
    await settleLegendList();

    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
    expectLandedOn("message-person");
    expect(highlighted()).toBe(1);
    expect(await afterNewMessages(messages)).toBe("in place");
  });

  it("asks for a message that is not loaded and lands it when its row arrives", async () => {
    const messages = longChat();
    const target = 100;
    await openTile({ version: 1, state: "new" }, PLAIN);
    const stream: PagedStream = {
      callbacks: chatHarness.callbacks(),
      rangeRequests: chatHarness.rangeRequests,
    };
    const rows: PagedChat = {
      messages,
      skeleton: skeletonOf(messages),
      epoch: 1,
      focused: false,
    };
    emitPaged(stream, rows, 190, []);
    await settleLegendList();
    // Room for every row of the chat, so no landing is clamped short.
    setLegendListScrollContainerScrollHeightOverride(40_000);
    const asksForTarget = () =>
      chatHarness.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= target && request.toOrdinal >= target,
      );
    await serveRanges(stream, rows);
    expect(mountedRow("message-person")).toBeNull();

    jumpTo({ kind: "message", messageId: "message-person" });
    await settleLegendList();
    expect(asksForTarget()).toBe(true);
    await serveRanges(stream, rows);

    expectLandedOn("message-person");
    expect(highlighted()).toBe(1);
  });

  it("keeps Focused when a message has not arrived", async () => {
    await openFocused(personTurns());
    jumpTo({ kind: "message", messageId: "message-not-here" });
    await settleLegendList();
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
  });

  it("opens Detailed to land on a message Focused omits", async () => {
    const messages = around(silentTurn());
    await openFocused(messages);

    jumpTo({ kind: "message", messageId: "message-silent" });
    await settleLegendList();

    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
    expectLandedOn("assistant:turn-message-silent");
    expect(highlighted()).toBe(1);
  });

  it("opens Detailed for a hidden last row even when an earlier slice is visible", async () => {
    const messages = around(steeredTurn());
    await openFocused(messages);

    jumpTo({ kind: "message", messageId: "message-steered" });
    await settleLegendList();

    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
    expectLandedOn("assistant:turn-message-steered:part:1");
    expect(highlighted()).toBe(1);
  });

  it("lands a block jump to a hidden block on its row and opens the block's card", async () => {
    await openFocused(around(mixedTurn()));

    jumpTo({ kind: "block", blockId: HIDDEN_READ });
    await settleLegendList();

    expectLandedOn("assistant:turn-message-mixed");
    expect(openedReads()).toHaveLength(1);
    expect(
      document.querySelector(`[data-block-id="${HIDDEN_READ}"]`),
    ).toBeNull();
  });

  it("lands a background item on its row and opens the hidden block's card", async () => {
    await openFocused(around(mixedTurn()));
    const callbacks = chatHarness.callbacks();
    act(() => {
      emitChatSnapshot(
        {
          ...callbacks,
          onSnapshot: (frame) => {
            callbacks.onSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                chat: { ...frame.snapshot.chat, messages: around(mixedTurn()) },
                backgroundItems: [
                  {
                    taskId: "task-1",
                    kind: "command",
                    title: "bun test",
                    blockId: HIDDEN_READ,
                    parentTaskId: null,
                    scheduledFor: null,
                    individualStopUnavailable: null,
                  },
                ],
              },
            });
          },
        },
        "owner",
        [],
      );
    });
    await settleLegendList();

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: /bun test.*Command/ }));
    await settleLegendList();

    expectLandedOn("assistant:turn-message-mixed");
    expect(openedReads()).toHaveLength(1);
  });

  it("opens a bubble far up the transcript on its block in Detailed", async () => {
    await openFocused([opening(), ...sends(0, 40)]);
    const scroller = screen.getByTestId("chat-messages-scroll");
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 });
      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);
      await advanceLegendListFrames(1);
      fireEvent(scroller, new Event("scrollend"));
    });
    await settleLegendList();
    await advanceLegendListTime(CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS);

    fireEvent.click(
      within(rowOf("assistant:turn-message-send-2")).getByRole("button", {
        name: "Message details",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open in Detailed view" }),
    );
    await settleLegendList();

    expect(screen.queryAllByTestId("courier-bubble-line")).toHaveLength(0);
    expectLandedOn("assistant:turn-message-send-2");
    expect(
      document.querySelector(
        '[data-block-id="send-2"][data-navigation-highlighted="true"]',
      ),
    ).not.toBeNull();
  });
});

describe("a press on a running helper that later turns hold again", () => {
  async function openWithHelper(start: "hidden" | "drawn"): Promise<void> {
    const messages = helperChat(start);
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitPaged(
      {
        callbacks: chatHarness.callbacks(),
        rangeRequests: chatHarness.rangeRequests,
      },
      { messages, skeleton: skeletonOf(messages), epoch: 1, focused: false },
      0,
      [HELPER_ITEM],
    );
    await settleLegendList();
    setLegendListScrollContainerScrollHeightOverride(3_000);
    await settleLegendList();
  }

  it("stays put when Focused hides the starting turn, then lands Detailed on it", async () => {
    await openWithHelper("hidden");
    const before = scrollTop();

    await pressHelper();

    expect(scrollTop()).toBe(before);
    expect(highlighted()).toBe(0);

    await showDetailed();
    expectLandedOn(HELPER_ROW);
  });

  it("lands on the starting turn when Focused draws it", async () => {
    await openWithHelper("drawn");

    await pressHelper();

    expectLandedOn(HELPER_ROW);
  });
});
