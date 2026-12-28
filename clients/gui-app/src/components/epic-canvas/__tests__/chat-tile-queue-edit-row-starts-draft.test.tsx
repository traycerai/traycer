import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  hashedImageDoc,
  typed,
} from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import { heldComposerContents } from "@/lib/composer/composer-content-image-roots";
import { saveBeforeQuit } from "@/lib/windows/window-going";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  BEGUN_NOTICE,
  CHAT_ARTIFACT,
  EPIC_ID,
  LOCAL_FOLDER,
  QUEUE_ITEM_ID,
  QUEUED_CONTENT,
  beginEdit,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  editingPillQueueItemId,
  hostState,
  queuedPromptItem,
  queueEditFrames,
  renderChatTile,
  renderRow,
  toastTitles,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  CHAT_ADDRESS,
  composerText,
  draftText,
  editEnded,
  resetQueueEditRowTile,
  startQueuedRow,
  typeAtEnd,
} from "./chat-tile-queue-edit-row-test-support";

// What the edit, the composer and its draft hold when the queued row being
// edited begins.

beforeEach(resetQueueEditRowTile);
afterEach(cleanUpQueueEditTileTest);

function seedEarlierDraft(text: string): void {
  useComposerDraftStore.getState().replaceDraft(
    CHAT_ADDRESS,
    {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
    null,
  );
}

describe("chat-tile: a queued message leaves the queue while its edit is open", () => {
  it("keeps the edited text as the draft and says so once when the row begins", async () => {
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    await typeAtEnd(", and more");

    startQueuedRow();
    await editEnded();

    expect(composerText()).toBe("edited queue item, and more");
    expect(draftText()).toBe("edited queue item, and more");
    expect(toastTitles()).toEqual([BEGUN_NOTICE]);

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    expect(toastTitles()).toEqual([BEGUN_NOTICE]);
  });

  it("puts the edited text above the earlier draft when the row begins", async () => {
    seedEarlierDraft("earlier");
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    await typeAtEnd(", and more");

    startQueuedRow();
    await editEnded();

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "edited queue item, and more" }],
        },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "earlier" }] },
      ],
    });
    // The composer shows that document: three paragraphs, the middle empty.
    expect(composerText()).toBe("edited queue item, and moreearlier");
    expect(toastTitles()).toEqual([BEGUN_NOTICE]);
  });

  it("restores the earlier draft without a notice when the row begins with the text unchanged", async () => {
    seedEarlierDraft("earlier");
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();

    startQueuedRow();
    await editEnded();

    expect(composerText()).toBe("earlier");
    expect(draftText()).toBe("earlier");
    expect(toastTitles()).toEqual([]);
  });

  it("judges the row the edit switched to, so that row beginning unchanged restores the earlier draft", async () => {
    seedEarlierDraft("earlier");
    const firstRow = queuedPromptItem("queue-first", {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "first queue item" }],
        },
      ],
    });
    chatHarness.teardown();
    chatHarness.install("owner", [
      firstRow,
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
    ]);
    renderChatTile();
    await waitForChatTileLoaded();
    const [editFirst, editTarget] = screen.getAllByRole("button", {
      name: "Edit queued message",
    });
    fireEvent.click(editFirst);
    fireEvent.click(editTarget);
    await waitFor(() => {
      expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    });

    hostState.begunQueuedMessageIds = [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT).messageId,
    ];
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [firstRow]);
    });
    await editEnded();

    expect(composerText()).toBe("earlier");
    expect(toastTitles()).toEqual([]);
  });

  it("keeps the earlier draft untouched when the caret moves and the row then begins", async () => {
    seedEarlierDraft("earlier");
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    const selectionWhenOpened =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.selection;
    const paragraphNow = () =>
      screen
        .getByTestId("composer-editor")
        .querySelector('[contenteditable="true"] p');
    await waitFor(() => {
      expect(paragraphNow()?.textContent).toBe("edited queue item");
    });
    const text = paragraphNow()?.firstChild;
    const editable = paragraphNow()?.closest<HTMLElement>(
      '[contenteditable="true"]',
    );
    if (
      editable === null ||
      editable === undefined ||
      text === null ||
      text === undefined
    ) {
      throw new Error("expected the composer's text node");
    }

    act(() => {
      editable.focus();
      document.getSelection()?.collapse(text, 3);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.selection,
      ).not.toEqual(selectionWhenOpened);
    });

    startQueuedRow();
    await editEnded();

    expect(composerText()).toBe("earlier");
    expect(draftText()).toBe("earlier");
    expect(toastTitles()).toEqual([]);
  });

  it("keeps the edit open while the row sits between the queue and the transcript, and notices once the message lands", async () => {
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    await typeAtEnd(", and more");

    act(() => {
      chatHarness.callbacks().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        queue: { status: "idle", items: [] },
      });
    });
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(toastTitles()).toEqual([]);

    startQueuedRow();
    await editEnded();

    expect(composerText()).toBe("edited queue item, and more");
    expect(toastTitles()).toEqual([BEGUN_NOTICE]);
  });
});

describe("the draft put aside during a queue edit", () => {
  it.each([20, 200])(
    "keeps both texts on eviction after %i ms and warns once",
    async (ms) => {
      seedEarlierDraft("earlier");
      await renderRow(LOCAL_FOLDER, null, []);
      await beginEdit();
      await typeAtEnd(", revised");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      cleanup();
      await renderRow(LOCAL_FOLDER, null, []);
      expect(composerText()).toBe("edited queue item, revisedearlier");
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
      cleanup();
      await renderRow(LOCAL_FOLDER, null, []);
      expect(toastTitles()).toEqual([
        expect.stringContaining("Check the queue before sending again"),
      ]);
      expect(chatHarness.sent).toEqual([]);
    },
  );

  it("restores an untouched edit on quit before the page goes away", async () => {
    seedEarlierDraft("earlier");
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();
    act(() => saveBeforeQuit());
    expect(draftText()).toBe("earlier");
    expect(toastTitles()).toEqual([]);
  });

  it.each(["accepted", "typing", "rejected", "quit", "dispose"])(
    "waits for the text answer after Enter — %s",
    async (answer) => {
      seedEarlierDraft("earlier");
      await renderRow(LOCAL_FOLDER, null, []);
      await beginEdit();
      await typeAtEnd(", revised");
      const actionId = await sendQueueEdit();
      expect(draftText()).toBe("");
      if (answer === "dispose") {
        const session = __getChatSessionRegistryForTests().listHandles().at(0);
        if (!session) throw new Error("no session");
        act(() => session.dispose());
        await waitFor(() => expect(draftText()).toContain("earlier"));
        expect(composerText()).toBe("edited queue item, revisedearlier");
        return;
      }
      if (answer === "quit") act(() => saveBeforeQuit());
      if (answer === "typing") act(() => seedEarlierDraft("new"));
      answerEdit(actionId, answer === "rejected" ? "rejected" : "accepted");
      await waitFor(() => {
        if (answer === "quit" || answer === "rejected")
          expect(composerText()).toBe("edited queue item, revisedearlier");
        else
          expect(composerText()).toBe(
            answer === "typing" ? "newearlier" : "earlier",
          );
      });
    },
  );
});

async function sendQueueEdit() {
  fireEvent.keyDown(screen.getByTestId("composer-editor"), {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
  });
  await editEnded();
  const frame = queueEditFrames().at(-1);
  if (!frame) throw new Error("missing queue edit");
  return frame.clientActionId;
}

function answerEdit(clientActionId: string, status: "accepted" | "rejected") {
  act(() =>
    chatHarness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      clientActionId,
      action: "queueEdit",
      status,
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    }),
  );
}

function reconnectOriginal() {
  act(() => {
    const stream = chatHarness.callbacks();
    stream.onConnectionStatus("reconnecting", null, null, null);
    stream.onConnectionStatus("open", null, null, null);
    emitChatSnapshot(stream, "owner", [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
    ]);
  });
}

it.each(["accepted", "rejected"] as const)(
  "keeps a pending A draft out of B when A is %s",
  async (status) => {
    const image = "a".repeat(64);
    const note = hashedImageDoc("private note", "image", image);
    useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, note, null);
    chatHarness.teardown();
    chatHarness.install("owner", [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
      queuedPromptItem("second", typed("second words")),
    ]);
    renderChatTile();
    await waitForChatTileLoaded();
    const editButtons = screen.getAllByRole("button", {
      name: "Edit queued message",
    });
    fireEvent.click(editButtons[0]);
    await waitFor(() => expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID));
    await typeAtEnd(", revised");
    const id = await sendQueueEdit();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    await waitFor(() => expect(editingPillQueueItemId()).toBe("second"));
    const before = heldComposerContents().length;
    answerEdit(id, status);
    await waitFor(() =>
      expect(heldComposerContents()).toHaveLength(before - 1),
    );
    expect(composerText()).toBe("second words");
    expect(heldComposerContents()).toContainEqual(note);
    if (status === "accepted") {
      await typeAtEnd(", updated");
      await sendQueueEdit();
      const second = queueEditFrames().at(-1);
      expect(second?.queueItemId).toBe("second");
      expect(JSON.stringify(second)).not.toContain("private note");
      expect(JSON.stringify(second)).not.toContain(image);
      return;
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel queued message editing" }),
    );
    await editEnded();
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(note);
  },
);
it("restores both just once after reconnect", async () => {
  seedEarlierDraft("private note");
  await renderRow(LOCAL_FOLDER, null, []);
  await beginEdit();
  await typeAtEnd(", revised");
  await sendQueueEdit();
  reconnectOriginal();
  await waitFor(() =>
    expect(composerText()).toBe("edited queue item, revisedprivate note"),
  );
  cleanup();
  expect(draftText().match(/edited queue item, revised/g)).toHaveLength(1);
  expect(draftText()).toContain("private note");
});
