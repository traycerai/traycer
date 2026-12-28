import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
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
  renderTwoPanes,
  renderRow,
  toastTitles,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { pngBytesOfSize } from "@/lib/composer/__tests__/image-fixtures";
import {
  startImageWrite,
  getImageBytes,
} from "@/lib/composer/landing-image-store";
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

beforeEach(() => {
  resetQueueEditRowTile();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});
function savedNotes() {
  return useLandingDraftStore
    .getState()
    .drafts.filter((row) => row.closed)
    .map((row) => row.content);
}
afterEach(cleanUpQueueEditTileTest);
afterEach(() => vi.unstubAllGlobals());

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

  it.each(["accepted", "rejected"] as const)(
    "saves the note once before the host answers %s",
    async (status) => {
      seedEarlierDraft("earlier");
      await renderRow(LOCAL_FOLDER, null, []);
      await beginEdit();
      await typeAtEnd(", revised");
      const id = await sendQueueEdit();
      expect(savedNotes()).toEqual([typed("earlier")]);
      expect(toastTitles()).toContain("Your earlier message is in Drafts.");
      answerEdit(id, status);
      await waitFor(() =>
        expect(composerText()).toBe(
          status === "accepted" ? "" : "edited queue item, revised",
        ),
      );
      expect(savedNotes()).toEqual([typed("earlier")]);
    },
  );
});

async function sendQueueEdit() {
  act(() => {
    fireEvent.keyDown(screen.getByTestId("composer-editor"), {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
    });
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

async function expectSavedPhoto(image: string, bytes: Uint8Array) {
  expect(savedNotes()).toMatchObject([
    {
      content: [
        {
          content: [
            { text: "private note" },
            { type: "imageAttachment", attrs: { hash: image } },
          ],
        },
      ],
    },
  ]);
  expect(await getImageBytes(image)).toEqual(bytes);
}

it("keeps editing if Drafts refuses the copy", async ({ onTestFinished }) => {
  seedEarlierDraft("private note");
  await renderRow(LOCAL_FOLDER, null, []);
  await beginEdit();
  await typeAtEnd(", revised");
  const install = vi
    .spyOn(useLandingDraftStore.getState(), "installLandingDraft")
    .mockReturnValueOnce(false);
  onTestFinished(() => install.mockRestore());
  fireEvent.keyDown(screen.getByTestId("composer-editor"), {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
  });
  await waitFor(() =>
    expect(toastTitles()).toContain(
      "Couldn’t save your earlier message to Drafts. Try again.",
    ),
  );
  expect(queueEditFrames()).toEqual([]);
  expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
  expect(composerText()).toBe("edited queue item, revised");
  fireEvent.click(
    screen.getByRole("button", { name: "Cancel queued message editing" }),
  );
  await editEnded();
  expect(composerText()).toBe("private note");
});

it("keeps one copy when Quit follows Enter before the copy promise returns", async () => {
  seedEarlierDraft("private note");
  await renderRow(LOCAL_FOLDER, null, []);
  await beginEdit();
  await typeAtEnd(", revised");
  act(() => {
    fireEvent.keyDown(screen.getByTestId("composer-editor"), {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
    });
    saveBeforeQuit();
  });
  cleanup();
  expect(draftText()).toBe("edited queue item, revised");
  expect(savedNotes()).toEqual([typed("private note")]);
  expect(queueEditFrames()).toEqual([]);
});

it("dispatches once for two Enters and keeps exactly one note on quit", async () => {
  seedEarlierDraft("private note");
  await renderRow(LOCAL_FOLDER, null, []);
  await beginEdit();
  await typeAtEnd(", revised");
  const field = screen.getByTestId("composer-editor");
  for (let key = 0; key < 2; key++) {
    fireEvent.keyDown(field, { key: "Enter", code: "Enter", keyCode: 13 });
  }
  await editEnded();
  expect(queueEditFrames()).toHaveLength(1);
  act(() => saveBeforeQuit());
  cleanup();
  expect(savedNotes()).toEqual([typed("private note")]);
});

async function prepareSecond(otherPane: boolean, withPicture: boolean) {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const bytes = pngBytesOfSize(16);
  const write = startImageWrite();
  const image = await write.put(bytes);
  const note = hashedImageDoc("private note", "image", image);
  useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, note, null);
  write.end();
  chatHarness.teardown();
  chatHarness.install("owner", [
    queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
    queuedPromptItem(
      "second",
      withPicture
        ? hashedImageDoc("second words", "second-image", "b".repeat(64))
        : typed("second words"),
    ),
  ]);
  const activate = otherPane ? renderTwoPanes() : null;
  if (!activate) renderChatTile();
  await waitForChatTileLoaded();
  fireEvent.click(
    screen.getAllByRole("button", { name: "Edit queued message" })[0],
  );
  await waitFor(() => expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID));
  await typeAtEnd(", revised");
  const id = await sendQueueEdit();
  activate?.();
  const pane = otherPane ? within(screen.getByTestId("other-pane")) : screen;
  fireEvent.click(
    await pane.findByRole("button", { name: "Edit queued message" }),
  );
  await pane.findByTestId("queue-edit-draft-pill");
  return { pane, id, bytes, image, note };
}

it.each([
  [false, "accepted"],
  [false, "rejected"],
  [true, "accepted"],
  [true, "rejected"],
] as const)(
  "keeps the private note out of B (second pane %s, A %s)",
  async (otherPane, status) => {
    const { pane, id, bytes, image, note } = await prepareSecond(
      otherPane,
      false,
    );
    answerEdit(id, status);
    const field = pane.getByTestId("composer-editor");
    await waitFor(() => expect(field.textContent).toBe("second words"));
    if (status === "accepted") {
      fireEvent.keyDown(field, { key: "Enter", code: "Enter", keyCode: 13 });
      await waitFor(() => expect(queueEditFrames()).toHaveLength(2));
      const second = queueEditFrames()[1];
      expect(second.queueItemId).toBe("second");
      expect(JSON.stringify(second.content)).toContain("second words");
      expect(JSON.stringify(second)).not.toContain("private note");
      expect(JSON.stringify(second)).not.toContain(image);
    } else {
      fireEvent.click(
        pane.getByRole("button", { name: "Cancel queued message editing" }),
      );
      await editEnded();
    }
    await expectSavedPhoto(image, bytes);
    expect(heldComposerContents()).not.toContainEqual(note);
  },
);

it("returns B with its picture when A succeeds and B fails", async () => {
  const { id, image, bytes } = await prepareSecond(false, true);
  const second = await sendQueueEdit();
  answerEdit(id, "accepted");
  answerEdit(second, "rejected");
  await waitFor(() => expect(composerText()).toContain("second words"));
  const content =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content;
  expect(JSON.stringify(content)).toContain("b".repeat(64));
  await expectSavedPhoto(image, bytes);
});

it("returns an edit just once after reconnect", async () => {
  await renderRow(LOCAL_FOLDER, null, []);
  act(() => seedEarlierDraft("private note"));
  await waitFor(() => expect(composerText()).toBe("private note"));
  await beginEdit();
  await typeAtEnd(", revised");
  await sendQueueEdit();
  reconnectOriginal();
  await waitFor(() =>
    expect(composerText()).toBe("edited queue item, revised"),
  );
  cleanup();
  expect(draftText()).toBe("edited queue item, revised");
  expect(savedNotes()).toEqual([typed("private note")]);
});
