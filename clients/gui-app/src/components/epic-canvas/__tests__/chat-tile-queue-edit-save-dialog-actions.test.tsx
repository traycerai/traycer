import "./chat-tile-queue-edit-save-test-support";
import { describe, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  QUEUED_CONTENT,
  queuedPromptItem,
  editingPillQueueItemId,
  chatHarness,
  hostState,
  emitChatSnapshot,
  WORKTREE_A,
  LOCAL_PICK,
  QUEUE_ITEM_ID,
  shell,
  SHELL_UNDER_A,
  editRow,
  editSlot,
  pickInEdit,
  saveEdit,
  queueEditFrames,
} from "./chat-tile-queue-edit-harness";

describe("chat-tile saving a queued message's folders while a chat shell runs where the chat is bound", () => {
  it("leaves the edit open with its text and pick when the dialog is cancelled", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const outcome = saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

    expect(await outcome).toBe(false);
    expect(queueEditFrames()).toEqual([]);
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(screen.getByRole("textbox").textContent).toContain(
      "edited queue item",
    );
    expect(readStagedWorktreeIntent(editSlot())).toEqual(LOCAL_PICK);
  });

  it("sends the edit once, with the pick, when the dialog is confirmed, and ends the edit", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const outcome = saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await outcome).toBe(true);
    const frames = queueEditFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: "queueEdit",
      worktreeIntent: LOCAL_PICK,
    });
    expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
  });

  it("asks again when the shells changed while the dialog was open, and sends only on the second confirm", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const outcome = saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    hostState.shells = [
      SHELL_UNDER_A,
      shell("sh-other", "sleep 1", `${WORKTREE_A}/lib`),
    ];
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [
        queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
      ]);
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
      "sleep 1",
    );
    expect(queueEditFrames()).toEqual([]);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await outcome).toBe(true);
    expect(queueEditFrames()).toHaveLength(1);
  });
});
