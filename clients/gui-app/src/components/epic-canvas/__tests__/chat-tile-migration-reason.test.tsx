import "./chat-tile-queue-edit-stubs";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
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
  UNKNOWN_NOTICE,
  UNCHECKED_NOTICE,
  namedUnchecked,
  waitForOpenConversation,
  liveHandle,
  publishKindlessRecord,
  publishRecord,
  setResult,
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
    publishKindlessRecord();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    const tile = screen.getByTestId("chat-tile");

    setResult({ kindlessAreUpdating: true });

    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByTestId("chat-tile")).toBe(tile);

    publishRecord("bot");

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
    publishKindlessRecord();
    return retry;
  }

  it.each(["team", "no-evidence"] as const)(
    "offers Report only on a chat the host could not check for the reason %s",
    async (reason) => {
      const retry = await renderUncheckedWithRetry();

      setResult({ uncheckedChatIds: namedUnchecked(reason) });

      expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Report issue" }),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(retry).not.toHaveBeenCalled();
    },
  );

  it("offers Try again and Report on an unreachable chat, and Try again asks the task's host", async () => {
    const retry = await renderUncheckedWithRetry();

    setResult({ uncheckedChatIds: namedUnchecked("unreachable") });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("says it could not be checked, with Try again and a labelled Report, after an update that stopped early", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderChatTile();
    await waitForOpenConversation();
    const laneHostId = getEpicSessionHandleHostId(liveHandle());
    if (laneHostId === null) throw new Error("expected the session's host");
    recordNegotiatedHostManifest(laneHostId, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    publishKindlessRecord();

    setResult({ outcome: "could-not-finish", reason: "storage" });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Report issue" }).textContent,
    ).toContain("Report issue");
  });

  it("says it is not ready yet, with Try again, while its host has said nothing of it", async () => {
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

    act(() => {
      // A chat this window did not make, and the lane has no result yet.
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
    });

    expect(screen.getByText(UNKNOWN_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("saves nothing from a dialog armed on a parked message in a bot's chat before the reason arrived, and says why", async () => {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
    publishKindlessRecord();

    setResult({ kindlessAreUpdating: true });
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
    publishKindlessRecord();

    setResult({ kindlessAreUpdating: true });
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });
});
