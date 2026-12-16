/**
 * An edit's revert question in a chat tile, asked in the Detailed view and
 * then carried back to the conversation view: it stays asked whichever message
 * was edited, since the conversation view has its own editor.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as revertDialog from "@/components/chat/segments/revert-on-edit-dialog";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  chatHarness,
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

  it("first renders the question when asked and keeps it mounted for close", async () => {
    const render = vi.spyOn(revertDialog, "RevertOnEditDialog");
    try {
      await openTile(FOLDED_AT_NEW_MESSAGE, {
        newMessage: true,
        render: renderChatTile,
      });
      await settleLegendList();
      expect(render).not.toHaveBeenCalled();

      await editMessageAndSend("message-1");
      const dialog = await screen.findByTestId("revert-on-edit-dialog");
      expect(render.mock.calls[0]?.[0].open).toBe(true);

      render.mockClear();
      fireEvent.click(within(dialog).getByTestId("revert-on-edit-keep"));
      expect(render.mock.calls.at(-1)?.[0].open).toBe(false);
      expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
      expect(chatHarness.sent.map((frame) => frame.kind)).toContain(
        "editUserMessage",
      );
    } finally {
      render.mockRestore();
    }
  });

  it.each([
    ["an old message", FOLDED_AT_NEW_MESSAGE, "message-1"],
    ["a new message", FOLDED_AT_NEW_MESSAGE, NEW_MESSAGE_ID],
    ["a message in a chat with no old conversation", undefined, "message-1"],
  ] as const)("stays asked for %s", async (_name, fold, messageId) => {
    await openTile(fold, { newMessage: true, render: renderChatTile });
    await settleLegendList();
    await editMessageAndSend(messageId);
    expect(await screen.findByTestId("revert-on-edit-dialog")).not.toBeNull();

    backToConversation();
    await settleLegendList();

    expect(screen.queryByTestId("revert-on-edit-dialog")).not.toBeNull();
  });
});
