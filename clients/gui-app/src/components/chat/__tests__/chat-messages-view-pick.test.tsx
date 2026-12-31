import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  peekSavedChatTabState,
  saveChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  BOT,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  HOST,
  installOldHistoryEnvironment,
  mount,
  scene,
  sceneIdentity,
  settle,
  userRow,
  type Mounted,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListFrames,
  setLegendListMessageRowHeightOverrides,
} from "./legend-list-test-environment";
import {
  focused,
  windowFrom,
} from "@/stores/chats/__tests__/background-transcript-fixtures";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";

/** The place the real list leaves for the view the person picks. */

// The rows' drawing is not the claim.
vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: function MockChatMessage(): ReactElement {
    return <div />;
  },
}));

const ROWS = Array.from({ length: 20 }, (_unused, index) =>
  userRow(index, `Question ${String(index)}`, 100 + index),
);

const FOCUSED_VIEW = sceneIdentity(HOST);
const DETAILED_VIEW: ChatTabPersistenceIdentity = {
  tileInstanceId: "instance-fold",
  epicId: EPIC_ID,
  chatId: BOT,
  hostId: HOST,
};

/** A place the Detailed view saved when the person last read it. */
const OLD_DETAILED_PLACE = {
  mode: "free-scrolling",
  anchorMessageId: "message-2",
  anchorIndex: 2,
  offset: 12,
} as const;

beforeEach(() => {
  installOldHistoryEnvironment();
  setLegendListMessageRowHeightOverrides(
    new Map(ROWS.map((row) => [row.id, 200])),
  );
  setCourierDetailedView(BOT, false);
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  localStorage.clear();
});

async function openFocusedView(): Promise<Mounted> {
  const mounted = mount(scene(null, ROWS));
  await settle();
  return mounted;
}

async function scrollUpTo(scrollTop: number): Promise<void> {
  const scroller = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    fireEvent.wheel(scroller, { deltaY: -100 });
    scroller.scrollTop = scrollTop;
    fireEvent.scroll(scroller);
    await advanceLegendListFrames(1);
  });
  await settle();
}

async function pickDetailedView(chatId: string): Promise<void> {
  act(() => setCourierDetailedView(chatId, true));
  await settle();
}

async function pickFocusedView(): Promise<void> {
  act(() => setCourierDetailedView(BOT, false));
  await settle();
}

describe("picking the chat's other view", () => {
  it("leaves the Detailed view a place at the row being read", async () => {
    await openFocusedView();
    await scrollUpTo(1_000);
    // The estimated heights above this row change as the list measures them.
    const scroller = screen.getByTestId("chat-messages-scroll");
    const row = scroller.querySelector('[data-row-key="message-9"]');
    if (row === null)
      throw new Error("Expected message 9 in the scroll buffer");
    await scrollUpTo(
      scroller.scrollTop +
        row.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        40,
    );
    const focused = peekSavedChatTabState(FOCUSED_VIEW);

    await pickDetailedView(BOT);

    expect(peekSavedChatTabState(FOCUSED_VIEW)).toEqual(focused);
    expect(peekSavedChatTabState(DETAILED_VIEW)).toMatchObject({
      mode: "free-scrolling",
      anchorMessageId: "message-9",
    });
  });

  it("does not send a reader among rows Focused hides to the newest rows held", async () => {
    // The Detailed view holds rows 5 on. Those up to 14 are another agent's
    // messages, which Focused does not draw, so only rows 15 on are in both.
    const held = Array.from({ length: 25 }, (_unused, at) => {
      const index = at + 5;
      return {
        ...userRow(index, `Question ${String(index)}`, 100 + index),
        id: `row-${String(index)}`,
        agentSenderInfo:
          index < 15
            ? {
                agentId: "another-agent",
                senderTitle: "Other agent",
                expectReply: false,
                responseId: null,
              }
            : null,
      };
    });
    setLegendListMessageRowHeightOverrides(
      new Map(held.map((row) => [row.id, 200])),
    );
    setCourierDetailedView(BOT, true);
    mount({
      ...scene(null, held),
      courierSkin: false,
      transcriptWindow: windowFrom({
        rowCount: 30,
        heldFrom: 5,
        byteLength: 0,
      }),
    });
    await settle();
    await scrollUpTo(800);

    await pickFocusedView();

    // A windowed transcript with no computer bound keeps its places under none.
    const handed = peekSavedChatTabState(sceneIdentity(null));
    // The reader is in one of the other agent's messages: the one that stood
    // there at the estimated heights, which measuring the rows above keeps.
    expect(handed?.anchorRowKey).toBe("row-7");
    // The rows above, the ones never loaded among them, stand in for it.
    expect(handed?.standIns?.slice(0, 4)).toEqual([
      "row-6",
      "row-5",
      "row-4",
      "row-3",
    ]);
  });

  it("opens Focused at the row drawn above a handed-over reader it does not draw", async () => {
    // Rows 11 to 29 are another agent's messages; rows 0 to 10 and the last
    // ten are loaded.
    const skeleton = Array.from({ length: 40 }, (_unused, at) => ({
      ...skeletonEntry(`row-${String(at)}`),
      role: "user" as const,
      sentByAgent: at > 10 && at < 30,
      focusedClass:
        at > 10 && at < 30 ? ("exchange" as const) : ("drawn" as const),
    }));
    const ids = skeleton.map((entry) => entry.rowId);
    const tailFrom = ids.indexOf("row-30");
    const loaded = [...ids.slice(0, 11), ...ids.slice(tailFrom)].map(
      (id, index) => ({
        ...userRow(index, `Question ${id}`, 100 + index),
        id,
      }),
    );
    setLegendListMessageRowHeightOverrides(
      new Map(loaded.map((row) => [row.id, 200])),
    );
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "row-25",
      anchorRowKey: "row-25",
      anchorIndex: 25,
      offset: 24,
      standIns: ids.slice(0, ids.indexOf("row-24") + 1).reverse(),
    });

    mount({
      ...scene(null, loaded),
      transcriptWindow: focused(
        windowOf({
          rowCount: ids.length,
          spans: [
            span(0, ids.slice(0, 11)),
            span(tailFrom, ids.slice(tailFrom)),
          ],
          skeleton,
          skeletonComplete: true,
          invalidated: false,
        }),
      ),
    });
    await settle();

    // Row 10 at the top, under the list's header: ten rows of 200 px above.
    expect(screen.getByTestId("chat-messages-scroll").scrollTop).toBe(2_040);
  });

  it("sends the Detailed view to the end for a reader at the end, over its old place", async () => {
    saveChatTabState({ identity: DETAILED_VIEW, ...OLD_DETAILED_PLACE });
    await openFocusedView();

    await pickDetailedView(BOT);

    expect(peekSavedChatTabState(DETAILED_VIEW)).toMatchObject({
      mode: "following-end",
      anchorMessageId: null,
    });
  });

  it("saves nothing when the view is picked for another chat", async () => {
    saveChatTabState({ identity: DETAILED_VIEW, ...OLD_DETAILED_PLACE });
    await openFocusedView();
    await scrollUpTo(1_000);
    const focused = peekSavedChatTabState(FOCUSED_VIEW);

    await pickDetailedView("another-bot");

    expect(peekSavedChatTabState(FOCUSED_VIEW)).toEqual(focused);
    expect(peekSavedChatTabState(DETAILED_VIEW)).toEqual(OLD_DETAILED_PLACE);
  });

  it("leaves the Detailed view's place alone when the tile is hidden and shown", async () => {
    saveChatTabState({ identity: DETAILED_VIEW, ...OLD_DETAILED_PLACE });
    const mounted = await openFocusedView();
    await scrollUpTo(1_000);

    act(() => mounted.update({ visible: false }));
    await settle();
    act(() => mounted.update({ visible: true }));
    await settle();

    expect(peekSavedChatTabState(DETAILED_VIEW)).toEqual(OLD_DETAILED_PLACE);
  });
});
