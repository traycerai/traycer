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

describe("picking the chat's other view", () => {
  it("leaves the Detailed view a place at the row being read", async () => {
    await openFocusedView();
    await scrollUpTo(1_000);
    const focused = peekSavedChatTabState(FOCUSED_VIEW);

    await pickDetailedView(BOT);

    expect(peekSavedChatTabState(FOCUSED_VIEW)).toEqual(focused);
    expect(peekSavedChatTabState(DETAILED_VIEW)).toMatchObject({
      mode: "free-scrolling",
      anchorMessageId: "message-9",
    });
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
