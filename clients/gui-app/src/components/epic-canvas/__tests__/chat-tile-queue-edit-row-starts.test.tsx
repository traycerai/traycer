import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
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
  renderChatTile,
  renderRow,
  resetQueueEditTileTest,
  chatIsClassic,
  toastTitles,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";
import {
  CHAT_ADDRESS,
  composerText,
  draftText,
  typeAtEnd,
  startQueuedRow,
  editEnded,
} from "./chat-tile-queue-edit-row-starts-harness";

// A queued message that begins while its edit is open: the draft, the earlier
// draft and the notice.

beforeEach(() => {
  resetQueueEditTileTest();
  // A queued message is a row of the queue panel, with Edit, in a chat that is
  // not a bot's or a thread's; a bot's chat draws it as a sent message.
  chatIsClassic(true);
});
afterEach(cleanUpQueueEditTileTest);

function seedEarlierDraft(): void {
  useComposerDraftStore.getState().replaceDraft(
    CHAT_ADDRESS,
    {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "earlier" }] },
      ],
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
    seedEarlierDraft();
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
    seedEarlierDraft();
    await renderRow(LOCAL_FOLDER, null, []);
    await beginEdit();

    startQueuedRow();
    await editEnded();

    expect(composerText()).toBe("earlier");
    expect(draftText()).toBe("earlier");
    expect(toastTitles()).toEqual([]);
  });

  it("judges the row the edit switched to, so that row beginning unchanged restores the earlier draft", async () => {
    seedEarlierDraft();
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
    seedEarlierDraft();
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
