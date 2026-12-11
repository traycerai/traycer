/**
 * An edit's revert question in an old chat's tile, asked in the Detailed view
 * and then carried back to the conversation view: it stays for a message that
 * view still draws classic, and is hidden for one it draws as a bubble.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  editMessageAndSend,
  FOLDED_AT_NEW_MESSAGE,
  NEW_MESSAGE_ID,
  openTile,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

/** Back to the conversation, from the Detailed view the person was editing in. */
function backToConversation(): void {
  act(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
  });
}

describe("an edit's revert question when the chat goes back to the conversation view", () => {
  beforeEach(() => {
    // Edited in the Detailed view, which draws every row classic.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
  });

  it("stays asked for an old message, which the conversation view still draws classic", async () => {
    await openTile(FOLDED_AT_NEW_MESSAGE, {
      newMessage: true,
      render: renderChatTile,
    });
    await settleLegendList();
    await editMessageAndSend("message-1");
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).not.toBeNull();
  });

  it("is hidden for a new message, which the conversation view draws as a bubble", async () => {
    await openTile(FOLDED_AT_NEW_MESSAGE, {
      newMessage: true,
      render: renderChatTile,
    });
    await settleLegendList();
    await editMessageAndSend(NEW_MESSAGE_ID);
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });

  it("is hidden for any message when the chat has no old conversation", async () => {
    await openTile(undefined, { newMessage: true, render: renderChatTile });
    await settleLegendList();
    await editMessageAndSend("message-1");
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });
});
