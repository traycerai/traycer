import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import {
  selectorCapture,
  submitCapture,
} from "./chat-tile-queue-edit-captures";
import { emitHostVerdict } from "./chat-tile-migration-reason-harness";
import {
  QUEUED_CONTENT,
  queuedPromptItem,
  editingPillQueueItemId,
  chatHarness,
  PROJECT_PATH,
  LOCAL_FOLDER,
  hostState,
  emitChatSnapshot,
  resetQueueEditTileTest,
  chatIsClassic,
  cleanUpQueueEditTileTest,
  renderChatTile,
  waitForChatTileLoaded,
  WORKTREE_A,
  LOCAL_PICK,
  IMPORT_B_PICK,
  QUEUE_ITEM_ID,
  shell,
  SHELL_UNDER_A,
  editRow,
  emitHostState,
  editSlot,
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
  composerText,
  draftText,
  editEnded,
  typeAtEnd,
} from "./chat-tile-queue-edit-row-test-support";
import { drawQueueAsRows } from "./queue-rows-test-support";

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

beforeEach(drawQueueAsRows);

beforeEach(() => {
  resetQueueEditTileTest();
  // A queued message is a row of the queue panel, with Edit, in a chat that is
  // not a bot's or a thread's; a bot's chat draws it as a sent message.
  chatIsClassic(true);
});
afterEach(cleanUpQueueEditTileTest);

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
  it("saves from the real composer and restores the prior text and selection without an ordinary send", async () => {
    const original = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "earlier draft" }],
        },
      ],
    };
    useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, original, {
      from: 4,
      to: 4,
    });
    await editRow(null, []);
    await typeAtEnd(", corrected");
    const editor = await screen.findByTestId("composer-editor");

    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(queueEditFrames()).toHaveLength(1));
    await editEnded();
    const restored =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(draftText()).toBe("earlier draft");
    expect(restored?.selection).toEqual({ from: 4, to: 4 });
    expect(queueEditFrames()).toHaveLength(1);
    expect(queueEditFrames()[0]).toMatchObject({
      kind: "queueEdit",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "edited queue item, corrected" }],
          },
        ],
      },
    });
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
  });

  it("uses one phone tap to save an edit and leaves the restored draft unsent", async () => {
    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "draft after phone save" }],
          },
        ],
      },
      { from: 3, to: 3 },
    );
    setPhoneLayoutOnly(true);
    try {
      await editRow(null, []);
      const queue = await screen.findByRole("button", { name: "Queue" });

      fireEvent.pointerDown(queue, { pointerType: "touch" });
      fireEvent.pointerUp(queue, { pointerType: "touch" });
      fireEvent.click(queue, { detail: 1 });

      await waitFor(() => expect(queueEditFrames()).toHaveLength(1));
      await editEnded();
      expect(draftText()).toBe("draft after phone save");
      expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
        [],
      );
    } finally {
      setPhoneLayoutOnly(false);
    }
  });

  it("restores the prior draft after a real Save waits for folder confirmation", async () => {
    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "draft behind delayed save" }],
          },
        ],
      },
      { from: 2, to: 2 },
    );
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const editor = await screen.findByTestId("composer-editor");

    fireEvent.keyDown(editor, { key: "Enter" });
    await screen.findByTestId("teardown-commit-dialog");
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => expect(queueEditFrames()).toHaveLength(1));
    await editEnded();
    expect(draftText()).toBe("draft behind delayed save");
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.selection,
    ).toEqual({ from: 2, to: 2 });
  });

  it("restores the draft through the real accepted Save and keeps its image rooted", async () => {
    const imageHash = "e".repeat(64);
    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "my other message" }],
          },
          {
            type: "imageAttachment",
            attrs: {
              id: "saved-draft-image",
              fileName: "notes.png",
              mimeType: "image/png",
              size: 128,
              hash: imageHash,
            },
          },
        ],
      },
      { from: 3, to: 3 },
    );
    await editRow(null, []);

    expect(await saveEdit(submitCapture.onSubmitMessage)).toBe(true);
    await editEnded();

    expect(composerText()).toContain("my other message");
    expect(draftText()).toContain("my other message");
    expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);
  });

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
