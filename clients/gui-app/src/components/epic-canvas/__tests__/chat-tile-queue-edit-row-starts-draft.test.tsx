import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  BEGUN_NOTICE,
  CHAT_ARTIFACT,
  BOUND_TO_A,
  EPIC_ID,
  LOCAL_FOLDER,
  LOCAL_PICK,
  QUEUE_ITEM_ID,
  QUEUED_CONTENT,
  beginEdit,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  editingPillQueueItemId,
  hostState,
  chatIsClassic,
  pickInEdit,
  queuedPromptItem,
  renderChatTile,
  renderRow,
  toastTitles,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";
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
import { drawQueueAsRows } from "./queue-rows-test-support";

// What the edit, the composer and its draft hold when the queued row being
// edited begins.

beforeEach(drawQueueAsRows);

beforeEach(resetQueueEditRowTile);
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
  async function renderTwoRows(): Promise<void> {
    chatIsClassic(true);
    hostState.boundFolder = BOUND_TO_A;
    chatHarness.teardown();
    chatHarness.install("owner", [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
      queuedPromptItem("queue-other", {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "other row" }] },
        ],
      }),
    ]);
    renderChatTile();
    await waitForChatTileLoaded();
  }

  async function beginFirstRowEdit(): Promise<void> {
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Edit queued message",
      })[0],
    );
    await waitFor(() => {
      expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    });
  }

  it("keeps the same row's pencil silent while an edit is active", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[0],
    );

    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(composerText()).toContain("edited queue item changed");
    expect(toastTitles()).toEqual([]);
  });

  it("refuses a different row during active typing without replacing or cancelling the edit", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );

    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(composerText()).toBe("edited queue item changed");
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

  it("does not replay a pencil press after Cancel ends the edit", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];

    fireEvent.keyDown(otherPencil, { key: "Enter" });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel queued message editing" }),
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );

    expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
  });

  it("returns keyboard refusal focus to the active composer", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];
    const editor = screen.getByTestId("composer-editor");

    act(() => otherPencil.focus());
    fireEvent.keyDown(otherPencil, { key: "Enter" });
    fireEvent.click(otherPencil);

    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
  });

  it("refuses a switch after only the queued message's folder choice changed", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    pickInEdit(LOCAL_PICK);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );

    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

  it("allows a fresh switch after Cancel ends a refused edit", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];

    fireEvent.click(otherPencil);
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel queued message editing" }),
    );
    fireEvent.click(otherPencil);

    await waitFor(() => expect(editingPillQueueItemId()).toBe("queue-other"));
  });

  it("keeps an empty correction on the same row and refuses a different row", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await waitFor(() => expect(composerText()).toContain("edited queue item"));
    const editable = screen.getByTestId("composer-editor");
    act(() => {
      editable.textContent = "";
    });
    await waitFor(() => expect(draftText()).toBe(""));

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[0],
    );
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("");
    expect(toastTitles()).toEqual([]);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("");
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

  it("preserves pointer focus and selection and refuses a switch during composition", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await waitFor(() => expect(composerText()).toContain("edited queue item"));
    const editor = screen.getByTestId("composer-editor");
    const text = editor.querySelector("p")?.firstChild;
    if (text === null || text === undefined || text.nodeType !== Node.TEXT_NODE)
      throw new Error("expected the queued message text node");
    act(() => {
      editor.focus();
      document.getSelection()?.collapse(text, 3);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await waitFor(() => {
      expect(document.getSelection()?.anchorNode).toBe(text);
      expect(document.getSelection()?.anchorOffset).toBe(3);
    });
    fireEvent.compositionStart(editor);
    const selectedNode = document.getSelection()?.anchorNode;
    const selectedOffset = document.getSelection()?.anchorOffset;
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];

    const pointerDown = fireEvent.pointerDown(otherPencil, {
      pointerType: "mouse",
    });
    fireEvent.click(otherPencil);

    expect(pointerDown).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(document.getSelection()?.anchorNode).toBe(selectedNode);
    expect(document.getSelection()?.anchorOffset).toBe(selectedOffset);
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("edited queue item");
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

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
