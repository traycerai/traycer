import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  cleanUpQueueEditTileTest,
  editRow,
  editPausedRowInBotChat,
  hostState,
  LOCAL_PICK,
  pickInEdit,
  queueEditFrames,
  renderChatTile,
  resetQueueEditTileTest,
  saveEdit,
  SHELL_UNDER_A,
  toastTitles,
} from "./chat-tile-queue-edit-harness";
import {
  UPDATING_NOTICE,
  UNCHECKED_NOTICE,
  setResult,
  waitForOpenConversation,
  liveHandle,
  emitHostVerdict,
} from "./chat-tile-migration-reason-harness";

// A chat that carries a reason while the task's chats are updated takes no
// person's message, closed at the same points as an agent's chat; a chat set
// aside does not open and reads nothing. This file holds the reasons a chat
// carries while it is updated; the lane's named chats, the question and the
// set-aside card are in `chat-tile-migration-reason-lane.test.tsx`, and which
// computer a chat lives on in `chat-tile-migration-reason-computers.test.tsx`.

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(cleanUpQueueEditTileTest);

describe("a chat with a reason while the task's chats are updated", () => {
  it("shows its notice in place of the message box while it is being updated, and gets the box back in place once its kind is stated", async () => {
    renderChatTile();
    await waitForOpenConversation();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    const tile = screen.getByTestId("chat-tile");

    emitHostVerdict(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );

    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByTestId("chat-tile")).toBe(tile);

    emitHostVerdict({ kind: "bot" }, { kind: "allowed" });

    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  async function renderUncheckedWithRetry(): Promise<() => void> {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderChatTile();
    await waitForOpenConversation();
    const handle = liveHandle();
    const laneHostId = getEpicSessionHandleHostId(handle);
    if (laneHostId === null) throw new Error("expected the session's host");
    recordNegotiatedHostManifest(laneHostId, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    const retry = vi.fn();
    act(() => {
      handle.store.setState({ retryChatMigration: retry });
    });
    return retry;
  }

  it.each(["unchecked-team", "unchecked-no-evidence"] as const)(
    "offers Report only on a chat the host could not check for %s",
    async (code) => {
      const retry = await renderUncheckedWithRetry();

      emitHostVerdict(
        {
          kind: "historical",
          historical: {
            state: "unchecked",
            reason: code === "unchecked-team" ? "team" : "no-evidence",
          },
        },
        { kind: "refused", code },
      );

      expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Report issue" }),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(retry).not.toHaveBeenCalled();
    },
  );

  it("shows checking through the retry and its run, then restores Try again", async () => {
    const retry = await renderUncheckedWithRetry();
    emitHostVerdict(
      {
        kind: "historical",
        historical: { state: "unchecked", reason: "unreachable" },
      },
      { kind: "refused", code: "unchecked-unreachable" },
    );
    const { store } = liveHandle();
    act(() => store.setState({ chatMigrationRetryPending: true }));
    const checking = "Traycer is checking this bot. It's read-only for now.";
    expect(screen.getByText(checking)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    setResult({ outcome: "updating" });
    const migration = store.getState().chatMigration;
    act(() =>
      store.setState({
        chatMigrationRetryPending: false,
        chatMigration: { ...migration, running: migration.result },
      }),
    );
    expect(screen.getByText(checking)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(retry).not.toHaveBeenCalled();
    setResult({ outcome: "done" });
    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
  });

  it("offers Try again and Report on unchecked-unreachable, and Try again asks the task's host", async () => {
    const retry = await renderUncheckedWithRetry();

    emitHostVerdict(
      {
        kind: "historical",
        historical: { state: "unchecked", reason: "unreachable" },
      },
      { kind: "refused", code: "unchecked-unreachable" },
    );

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("saves nothing from a dialog armed on a parked message in a bot's chat before the reason arrived, and says why", async () => {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    emitHostVerdict(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });

  it("saves nothing from a dialog armed before the reason arrived, and says why", async () => {
    hostState.turnRunning = true;
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    emitHostVerdict(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });
});
