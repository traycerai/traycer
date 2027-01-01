import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  keepUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  BOUND_TO_A,
  CHAT_ARTIFACT,
  chatHarness,
  chatIsClassic,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  LOCAL_PICK,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  renderRow,
  resetQueueEditTileTest,
  SHELL_UNDER_A,
  toastTitles,
} from "./chat-tile-queue-edit-harness";
import { drawQueueAsRows } from "./queue-rows-test-support";

const MESSAGE_ID = "unsent-1";

beforeEach(drawQueueAsRows);

beforeEach(() => {
  resetQueueEditTileTest();
  chatIsClassic(true);
  keepUnsentMessage({
    messageId: MESSAGE_ID,
    userId: "owner-1",
    hostId: CHAT_ARTIFACT.hostId,
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    content: QUEUED_CONTENT,
    restoreContent: QUEUED_CONTENT,
    browserAnnotations: [],
    sender: { type: "user", userId: "owner-1" },
    settings: QUEUED_SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    deliveryPolicy: "auto",
    worktreeIntent: LOCAL_PICK,
    sentAt: 1,
    reason: null,
  });
});

afterEach(() => {
  useTaskMoveDialogStore.setState({ frozenTasks: new Map() });
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  cleanUpQueueEditTileTest();
});

function retryButton(): HTMLElement {
  return screen.getByRole("button", { name: "Send again" });
}

function sends() {
  return chatHarness.sent.filter((frame) => frame.kind === "send");
}

describe("Retry on an unsent message that would switch the chat's folder", () => {
  it("asks first, and sends the message with its folder once confirmed", async () => {
    await renderRow(BOUND_TO_A, null, [SHELL_UNDER_A]);
    fireEvent.click(retryButton());

    await screen.findByTestId("teardown-commit-dialog");
    expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
      "npm run dev",
    );
    expect(sends()).toEqual([]);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(sends()).toMatchObject([
      { messageId: MESSAGE_ID, worktreeIntent: LOCAL_PICK },
    ]);
  });

  it("stays unsent, with no notice, when the question is dismissed", async () => {
    await renderRow(BOUND_TO_A, null, [SHELL_UNDER_A]);
    fireEvent.click(retryButton());
    await screen.findByTestId("teardown-commit-dialog");
    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

    await waitFor(() =>
      expect(retryButton().hasAttribute("disabled")).toBe(false),
    );
    expect(sends()).toEqual([]);
    expect(toastTitles()).toEqual([]);
  });
});

describe("Retry while the task is being moved", () => {
  it("is not offered, and one already pressed does not go out", async () => {
    await renderRow(BOUND_TO_A, null, []);
    fireEvent.click(retryButton());
    act(() =>
      useTaskMoveDialogStore.setState({
        frozenTasks: new Map([
          [EPIC_ID, { moveId: "move-1", toName: "Acme", line: "Moving" }],
        ]),
      }),
    );
    expect(retryButton().hasAttribute("disabled")).toBe(true);

    await waitFor(() =>
      expect(toastTitles()).toEqual(["Message not sent. Try again."]),
    );
    expect(sends()).toEqual([]);
  });
});
