import "./chat-tile-queue-edit-save-test-support";
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  selectorCapture,
  submitCapture,
} from "./chat-tile-queue-edit-captures";
import {
  QUEUED_CONTENT,
  queuedPromptItem,
  chatHarness,
  PROJECT_PATH,
  LOCAL_FOLDER,
  hostState,
  renderChatTile,
  waitForChatTileLoaded,
  LOCAL_PICK,
  IMPORT_B_PICK,
  QUEUE_ITEM_ID,
  shell,
  SHELL_UNDER_A,
  editRow,
  pickInEdit,
  saveEdit,
  queueEditFrames,
} from "./chat-tile-queue-edit-harness";

describe("chat-tile saving a queued message's folders while a chat shell runs where the chat is bound", () => {
  it("asks before a Save that moves a folder off the worktree a shell runs in, and says Save", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);

    void saveEdit(submitCapture.onSubmitMessage);

    const dialog = await screen.findByTestId("teardown-commit-dialog");
    expect(within(dialog).getByRole("button", { name: "Save" })).toBe(
      screen.getByTestId("teardown-commit-immediate"),
    );
    expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
      "npm run dev",
    );
    expect(queueEditFrames()).toEqual([]);
  });

  it("asks for a pick that imports another worktree over the bound one", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(IMPORT_B_PICK);

    void saveEdit(submitCapture.onSubmitMessage);

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(queueEditFrames()).toEqual([]);
  });

  it("saves straight through when the folder is bound Local, whatever shell runs in the project", async () => {
    hostState.boundFolder = LOCAL_FOLDER;
    hostState.shells = [shell("sh-p", "npm run dev", `${PROJECT_PATH}/apps`)];
    chatHarness.teardown();
    chatHarness.install("owner", [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
    ]);
    renderChatTile();
    await waitForChatTileLoaded();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    await waitFor(() => {
      expect(selectorCapture.editSessionId).not.toBeNull();
    });
    pickInEdit(IMPORT_B_PICK);

    expect(saveEdit(submitCapture.onSubmitMessage)).toBe(true);

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(queueEditFrames()).toHaveLength(1);
  });

  it("lists only the shells under the worktree being left, not the running turn or a shell elsewhere", async () => {
    await editRow(null, [
      SHELL_UNDER_A,
      shell("sh-else", "tail -f log", "/Users/test/elsewhere"),
    ]);
    pickInEdit(LOCAL_PICK);

    void saveEdit(submitCapture.onSubmitMessage);

    await screen.findByTestId("teardown-commit-dialog");
    const labels = screen.getAllByTestId("teardown-holder-label");
    expect(labels).toHaveLength(1);
    expect(labels[0].textContent).toContain("npm run dev");
    expect(screen.getByTestId("teardown-disclosure").textContent).not.toMatch(
      /agent is still working/,
    );
  });
});
