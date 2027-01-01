import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { unacceptedLocalSend } from "@/stores/chats/__tests__/unaccepted-local-send";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { CHAT_ANCHOR_SETTLE_FALLBACK_MS } from "@/components/chat/chat-messages";
import {
  CUT_AT,
  FOLDED,
  OLD_ROWS,
  TRANSCRIPT,
  UNFOLDED,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  newReplyPillShown,
  proseRow,
  railEntries,
  rowOf,
  scene,
  scrollAwayFromEnd,
  settle,
  shellOf,
  userRow,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListTime,
  setLegendListViewportSize,
  setNarrowCourierLayout,
} from "./legend-list-test-environment";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

describe("an old chat with nothing sent since", () => {
  it("draws every row classic: the bot's prose answers are present and nothing is folded", async () => {
    mount(scene(UNFOLDED, OLD_ROWS));
    await settle();

    expect(screen.queryByText("Old answer prose")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
  });

  it("is what the conversation would otherwise project away: with no old history the prose is not drawn", async () => {
    mount(scene(null, OLD_ROWS));
    await settle();

    expect(screen.queryByText("Old answer prose")).toBeNull();
  });

  it("shows the turn rail, as the classic view does", async () => {
    mount(scene(UNFOLDED, OLD_ROWS));
    await settle();

    expect(screen.queryByTestId("chat-turn-minimap")).not.toBeNull();
  });

  it("shows the turn rail for a chat drawn as a conversation", async () => {
    mount(scene(null, TRANSCRIPT));
    await settle();

    expect(screen.queryByTestId("chat-turn-minimap")).not.toBeNull();
  });
});

describe("an old chat once the person writes again", () => {
  it("replaces the old rows with one fold, without remounting the list", async () => {
    const view = mount(scene(UNFOLDED, TRANSCRIPT));
    await settle();
    const scroller = screen.getByTestId("chat-messages-scroll");
    const content = scroller.firstElementChild;
    expect(screen.queryByText("Old answer prose")).not.toBeNull();

    view.update({ oldHistory: FOLDED });
    await settle();

    expect(screen.getByTestId("chat-messages-scroll")).toBe(scroller);
    expect(scroller.firstElementChild).toBe(content);
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
    expect(screen.getByTestId("old-history-fold").textContent).toContain(
      "Earlier conversation",
    );
    expect(screen.queryByText("Old answer prose")).toBeNull();
    expect(screen.queryByText("Old question")).toBeNull();
    expect(screen.queryByText("New bubble reply")).not.toBeNull();
  });

  it("keeps the rows below the cut in the DOM they have when the fold opens and closes", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    const belowCut = shellOf("message-3");
    expect(belowCut).not.toBeNull();

    fireEvent.click(foldToggle());
    await settle();
    expect(shellOf("message-3")).toBe(belowCut);

    fireEvent.click(foldToggle());
    await settle();
    expect(shellOf("message-3")).toBe(belowCut);
  });

  it("opens the old rows, classic, when the fold is pressed, and closes them when it is pressed again", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(screen.queryByText("Old answer prose")).toBeNull();

    fireEvent.click(foldToggle());
    await settle();
    expect(screen.queryByText("Old answer prose")).not.toBeNull();
    expect(screen.queryByText("Old question")).not.toBeNull();
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);

    fireEvent.click(foldToggle());
    await settle();
    expect(screen.queryByText("Old answer prose")).toBeNull();
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
  });

  it("draws bubbles with direct actions by default even in a narrow chat", async () => {
    setNarrowCourierLayout();
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    expect(screen.queryByText("New bubble reply")).not.toBeNull();
    const bubbleRowNode = rowOf("message-3");
    expect(bubbleRowNode).not.toBeNull();
    if (bubbleRowNode === null) return;
    expect(screen.queryByTestId("courier-action-room")).toBeNull();
    const actions = within(bubbleRowNode).getByTestId("courier-bubble-line");
    expect(
      within(actions).getByRole("button", { name: "Reply" }),
    ).not.toBeNull();
    expect(
      within(actions).queryByRole("button", { name: "Message actions" }),
    ).toBeNull();

    fireEvent.click(
      within(actions).getByRole("button", { name: "Message details" }),
    );
    expect(screen.getByTestId("courier-message-details")).not.toBeNull();
    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "below" });
    });
    expect(screen.queryByTestId("courier-message-details")).toBeNull();
  });

  it("releases the dots' space and restores direct actions on leaving Beside in a narrow viewport", async () => {
    setNarrowCourierLayout();
    setLegendListViewportSize(800, 700);
    useLayoutStore
      .getState()
      .setRegionValues("messageButtons", { position: "beside" });
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    const bubbleRowNode = rowOf("message-3");
    if (bubbleRowNode === null) throw new Error("the reply row is not drawn");
    expect(
      within(bubbleRowNode).getByRole("button", { name: "Message actions" }),
    ).not.toBeNull();
    expect(
      within(bubbleRowNode).queryByRole("button", {
        name: "Reply",
      }),
    ).toBeNull();

    const transcript = bubbleRowNode.closest<HTMLElement>(
      "[data-chat-transcript]",
    );
    if (transcript === null) throw new Error("the transcript is not drawn");
    expect(transcript.style.getPropertyValue("--courier-dots-inset")).not.toBe(
      "",
    );
    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "below" });
    });
    expect(transcript.style.getPropertyValue("--courier-dots-inset")).toBe("");
    expect(
      within(bubbleRowNode).getByRole("button", { name: "Reply" }),
    ).not.toBeNull();
  });

  it("draws the old rows classic when opened: no bubble, and no thread action on them, while a bubble below offers one", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    fireEvent.click(foldToggle());
    await settle();

    const oldAnswer = rowOf("message-1");
    const oldQuestion = rowOf("message-0");
    const bubble = rowOf("message-3");
    if (oldAnswer === null || oldQuestion === null || bubble === null) {
      throw new Error("a row is not drawn");
    }
    for (const row of [oldAnswer, oldQuestion]) {
      expect(within(row).queryAllByTestId("courier-bubble-line")).toHaveLength(
        0,
      );
      expect(
        within(row).queryByRole("button", { name: "Create thread" }),
      ).toBeNull();
    }
    expect(
      within(bubble).queryByRole("button", { name: "Create thread" }),
    ).not.toBeNull();
  });

  it("lists the old messages in the turn rail only while the fold is open", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(railEntries()).toEqual(["Her new message"]);

    fireEvent.click(foldToggle());
    await settle();
    expect(railEntries()).toEqual(["Old question", "Her new message"]);
  });

  it("never folds a send still on its way, whatever its own clock says", async () => {
    const pending = unacceptedLocalSend({
      messageId: "message-4",
      text: "Sending now",
      timestamp: 1,
    });
    mount(scene(FOLDED, [...TRANSCRIPT, pending]));
    await settle();

    expect(screen.queryByText("Sending now")).not.toBeNull();
    expect(screen.queryByText("Old answer prose")).toBeNull();
  });

  it("opens the fold when a cross-tile jump names a message it holds, and then lands on it", async () => {
    const view = mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(screen.queryByText("Old answer prose")).toBeNull();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-1",
        blockId: null,
        requestId: 7,
      },
    });
    await settle();
    await act(async () => {
      await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
    });

    expect(screen.queryByText("Old answer prose")).not.toBeNull();
    expect(rowOf("message-1")).not.toBeNull();
  });

  it("opens the fold when a jump to a boundary names a row it holds", async () => {
    const view = mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(screen.queryByText("Old question")).toBeNull();

    view.update({
      scrollRequest: { kind: "boundary", rowId: "message-0", requestId: 8 },
    });
    await settle();
    await act(async () => {
      await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
    });

    expect(screen.queryByText("Old question")).not.toBeNull();
  });

  it("leaves the fold closed for a jump to a row below the cut", async () => {
    const view = mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-3",
        blockId: null,
        requestId: 9,
      },
    });
    await settle();
    await act(async () => {
      await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
    });

    expect(screen.queryByText("Old answer prose")).toBeNull();
    expect(screen.queryByText("New bubble reply")).not.toBeNull();
  });
});

describe("the scroll-to-end pill with an old turn finishing inside a closed fold", () => {
  const RUNNING_OLD: readonly ChatMessage[] = [
    userRow(0, "Old question", 100),
    proseRow(1, "Old answer prose", 200, true),
    userRow(2, "Her new message", CUT_AT),
  ];
  const FINISHED_OLD: readonly ChatMessage[] = [
    userRow(0, "Old question", 100),
    proseRow(1, "Old answer prose", 200, false),
    userRow(2, "Her new message", CUT_AT),
  ];

  it("gives no 'New reply' for a turn that completes in the closed fold", async () => {
    const view = mount(scene(FOLDED, RUNNING_OLD));
    await settle();
    await scrollAwayFromEnd();

    view.update({ messages: FINISHED_OLD });
    await settle();

    expect(newReplyPillShown()).toBe(false);
  });

  it("gives 'New reply' for the same completion once the fold is open and the turn is on screen", async () => {
    const view = mount(scene(FOLDED, RUNNING_OLD));
    await settle();
    fireEvent.click(foldToggle());
    await settle();
    await scrollAwayFromEnd();

    view.update({ messages: FINISHED_OLD });
    await settle();

    expect(newReplyPillShown()).toBe(true);
  });
});
