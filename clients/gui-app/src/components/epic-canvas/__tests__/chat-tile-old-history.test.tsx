/**
 * An old chat in the chat tile, over the real tile and its real list: a chat
 * whose host recorded where its conversation from before bots in tasks ends
 * is drawn classic for that part, so the person can edit an old message and is
 * asked the question an edit with file changes below it raises. A chat that
 * never folds, and one with nothing recorded, draw as a bot made since: its
 * messages are bubbles, which offer no edit and no such question.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  editMessageAndSend,
  messageMenuTrigger,
  openTile,
  PLAIN,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

describe("an old chat whose host recorded an old conversation", () => {
  it("asks the revert question when an edit of an old message has file changes below it", async () => {
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    await editMessageAndSend("message-1");
    await settleLegendList();

    expect(
      await screen.findByText("Submit from a previous message?"),
    ).not.toBeNull();
    expect(screen.getByTestId("revert-on-edit-dialog")).not.toBeNull();
    expect(chatHarness.sent.map((frame) => frame.kind)).not.toContain(
      "editUserMessage",
    );
  });

  it("draws its old messages classic, with a menu to edit them", async () => {
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
  });
});

describe("a chat that is not an old one", () => {
  it.each([
    ["states that it never folds", { version: 1, state: "never" } as const],
    ["states nothing about an old conversation", undefined],
  ])(
    "draws as a new bot when its host %s: no menu to edit its messages, and no fold",
    async (_label, oldHistory) => {
      await openTile(oldHistory, PLAIN);
      await settleLegendList();

      expect(messageMenuTrigger("message-1")).toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
    },
  );
});
