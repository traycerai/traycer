import "./chat-tile-queue-edit-save-test-support";
import { describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import { emitHostVerdict } from "./chat-tile-migration-reason-harness";
import {
  QUEUED_CONTENT,
  queuedPromptItem,
  editingPillQueueItemId,
  hostState,
  LOCAL_PICK,
  QUEUE_ITEM_ID,
  SHELL_UNDER_A,
  editRow,
  emitHostState,
  pickInEdit,
  saveEdit,
  queueEditFrames,
  toastTitles,
  BEGUN_DIALOG,
  CHAT_ARTIFACT,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";
import {
  CHAT_ADDRESS,
  draftText,
} from "./chat-tile-queue-edit-row-test-support";

/** The chat's record, labelled an agent's, as the migration publishes it. */
function labelAgent(): void {
  const record: CompatibleChatRecordSummary = {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: "owner-1",
    originHostId: CHAT_ARTIFACT.hostId,
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 2,
    visibility: "private",
    origin: "own",
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
    chatKind: "agent",
  };
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
  emitHostVerdict({ kind: "agent" }, { kind: "refused", code: "agent" });
}

describe("chat-tile saving a queued message's folders while a chat shell runs where the chat is bound", () => {
  it("saves nothing from a dialog armed before the chat was labelled an agent's, and says why", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    labelAgent();
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(
      "Workers take their work from their bot. Message the bot instead.",
    );
  });

  it("closes the dialog on its own and saves nothing when the message begins, though the queue still lists it", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const staleSubmit = submitCapture.onSubmitMessage;
    const outcome = saveEdit(staleSubmit);
    await screen.findByTestId("teardown-commit-dialog");

    hostState.begunQueuedMessageIds = [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT).messageId,
    ];
    emitHostState(null, QUEUED_CONTENT, [SHELL_UNDER_A]);
    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(await outcome).toBe(false);
    expect(toastTitles()).toEqual([BEGUN_DIALOG]);
    expect(await saveEdit(staleSubmit)).toBe(false);
    expect(queueEditFrames()).toEqual([]);
  });

  it("does not accept the old Save after the draft is replaced while confirmation is open", async () => {
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const outcome = saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "newer draft" }],
          },
        ],
      },
      null,
    );
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await outcome).toBe(false);
    expect(queueEditFrames()).toEqual([]);
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("newer draft");
  });
});
