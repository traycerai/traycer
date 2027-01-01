import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  BEGUN_DIALOG,
  BEGUN_NOTICE,
  CHAT_ARTIFACT,
  EPIC_ID,
  LOCAL_FOLDER,
  QUEUE_ITEM_ID,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  REMOVED_DIALOG,
  REMOVED_NOTICE,
  SAVED_CONTENT,
  beginEdit,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  editRow,
  editingPillQueueItemId,
  LOCAL_PICK,
  pickInEdit,
  queueEditFrames,
  queuedPromptItem,
  renderRow,
  saveEdit,
  SHELL_UNDER_A,
  toastTitles,
} from "./chat-tile-queue-edit-harness";
import {
  composerText,
  editEnded,
  resetQueueEditRowTile,
  startQueuedRow,
  typeAtEnd,
} from "./chat-tile-queue-edit-row-test-support";
import { NO_FILES } from "@/lib/composer/message-files";
import { drawQueueAsRows } from "./queue-rows-test-support";

// When the queued row being edited leaves the queue - another window steers or
// cancels it, the host begins it, or this window saves it - the edit, the
// folder dialog of its Save and the notices follow.

beforeEach(drawQueueAsRows);

beforeEach(resetQueueEditRowTile);
afterEach(cleanUpQueueEditTileTest);

/**
 * Another window cancelled the queued row. The queue stops listing it (a
 * snapshot also resets the transcript's events), then the cancel event names it.
 */
function removeQueuedRowElsewhere(): void {
  act(() => {
    emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    chatHarness.callbacks().onEventAppended({
      kind: "eventAppended",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      event: {
        eventId: "event-queue-cancelled",
        type: "queue.cancelled",
        timestamp: 20,
        clientActionId: null,
        actor: null,
        message: null,
        turnId: null,
        messageId: queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT).messageId,
        queueItemId: QUEUE_ITEM_ID,
        approvalId: null,
        blockId: null,
        severity: "info",
        metadata: {},
      },
    });
  });
}

describe("chat-tile: a queued message leaves the queue while its edit is open", () => {
  it("ends the edit without a notice when this window saves it as a steer", async () => {
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    await typeAtEnd(", and more");
    const onSubmit = submitCapture.onSubmitMessage;
    if (onSubmit === null) throw new Error("expected the composer's submit");
    const outcomes: Array<boolean | Promise<boolean>> = [];
    act(() => {
      outcomes.push(
        onSubmit({
          content: SAVED_CONTENT,
          files: NO_FILES,
          contentText: "saved queue item",
          attachments: [],
          settings: QUEUED_SETTINGS,
          deliveryPolicy: "after_safe_point",
          restore: { content: SAVED_CONTENT, browserAnnotations: [] },
          restartConfirmed: false,
        }),
      );
    });
    expect(
      await Promise.all(outcomes.map((entry) => Promise.resolve(entry))),
    ).toEqual([true]);
    await editEnded();

    startQueuedRow();

    expect(toastTitles()).toEqual([]);
  });

  it("keeps the edit open while another window's steer is under way, and notices once the message starts", async () => {
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    await typeAtEnd(", and more");

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [
        {
          ...queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
          status: "steering",
          steerRequest: {
            mode: "safe_point",
            targetTurnId: "turn-1",
            requestedAt: 3,
          },
        },
      ]);
    });
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(toastTitles()).toEqual([]);

    startQueuedRow();
    await editEnded();

    expect(composerText()).toBe("edited queue item, and more");
    expect(toastTitles()).toEqual([BEGUN_NOTICE]);
  });

  it("keeps the edited text and says the message was removed when another window cancels the row", async () => {
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    await typeAtEnd(", and more");

    removeQueuedRowElsewhere();
    await editEnded();

    expect(composerText()).toBe("edited queue item, and more");
    expect(toastTitles()).toEqual([REMOVED_NOTICE]);
  });
});

describe("chat-tile: a queued message leaves the queue while the folder dialog is open for its Save", () => {
  it("closes the dialog by itself when the row begins and saves nothing, then the notice follows", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    await typeAtEnd(", and more");
    pickInEdit(LOCAL_PICK);
    const staleSubmit = submitCapture.onSubmitMessage;
    const outcome = saveEdit(staleSubmit);
    await screen.findByTestId("teardown-commit-dialog");

    startQueuedRow();

    expect(await outcome).toBe(false);
    await editEnded();
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(toastTitles()).toEqual([BEGUN_DIALOG, BEGUN_NOTICE]);
    expect(await saveEdit(staleSubmit)).toBe(false);
    expect(queueEditFrames()).toEqual([]);
  });

  it("closes the dialog and says the message was removed when another window cancels the row", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const outcome = saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    removeQueuedRowElsewhere();

    expect(await outcome).toBe(false);
    await editEnded();
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(toastTitles()).toEqual([REMOVED_DIALOG]);
  });

  it("says the message started when Save is pressed on a row the queue no longer lists but no one removed", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const outcome = saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles()).toEqual([]);
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await outcome).toBe(false);
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(toastTitles()).toEqual([BEGUN_DIALOG]);
    expect(queueEditFrames()).toEqual([]);
  });
});
