/**
 * A turn's undo question says that files changed again later are reverted too.
 * It reads that off the rows on screen, so a view that is behind, which may
 * lack the later turns, says it.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import { textBlock } from "./chat-tile-focused-jump-scene";
import { checkpointOf, openTile } from "./chat-tile-old-history-harness";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanUpQueueEditTileTest();
});

/** The chat with a turn that edited a file, and that turn's checkpoint. */
function emitEditingTurn(): void {
  const turn = {
    ...assistantRecord("message-turn", 10, [
      {
        type: "file_change",
        blockId: "edit-1",
        status: "completed",
        timestamp: 10,
        filePath: "/repo/file.ts",
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        beforeHash: "hash-before",
        afterHash: "hash-after",
      },
      textBlock("text-1", 11),
    ]),
    turnId: "checkpoint-1",
  };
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
              chat: {
                ...frame.snapshot.chat,
                messages: [...frame.snapshot.chat.messages, turn],
                events: [checkpointOf("message-1", "checkpoint-1")],
              },
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

describe("the undo question of a view that is behind", () => {
  it("says later changes are reverted too, though its rows show none", async () => {
    await openTile(
      { version: 1, state: "new" },
      { newMessage: false, render: renderChatTile },
    );
    emitEditingTurn();
    fireEvent.click(await screen.findByTestId("checkpoint-undo-button"));
    await screen.findByTestId("restore-checkpoint-dialog");
    expect(screen.queryByTestId("restore-cumulative-note")).toBeNull();

    const session = __getChatSessionRegistryForTests().listHandles().at(0);
    if (session?.transcripts === undefined) {
      throw new Error("expected the tile's session and its views");
    }
    vi.spyOn(session.transcripts, "behind").mockImplementation(
      (index) => index === "detailed",
    );
    // Anything that draws the tile again reads the view's answer.
    act(() => {
      session.store.setState({ accumulatedFileChanges: [] });
    });

    expect(screen.getByTestId("restore-cumulative-note")).not.toBeNull();
  });
});
