import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, fireEvent } from "@testing-library/react";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { saveBeforeQuit } from "@/lib/windows/window-going";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { COURIER_REPLY_TO_ATTR } from "@traycer/protocol/host/courier/reply-quote";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  QUEUE_ITEM_ID,
  QUEUED_SETTINGS,
  beginEdit,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  queuedPromptItem,
  renderChatTile,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ADDRESS,
  composerText,
  draftText,
  editEnded,
  resetQueueEditRowTile,
  typeAtEnd,
} from "./chat-tile-queue-edit-row-test-support";
import { NO_FILES } from "@/lib/composer/message-files";

beforeEach(resetQueueEditRowTile);
afterEach(cleanUpQueueEditTileTest);

const replyQuote: JsonContent = {
  type: "blockquote",
  attrs: { [COURIER_REPLY_TO_ATTR]: { kind: "block", blockId: "block-1" } },
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Example bot", marks: [{ type: "bold" }] },
      ],
    },
    { type: "paragraph", content: [{ type: "text", text: "Quoted line one" }] },
    { type: "paragraph", content: [{ type: "text", text: "Quoted line two" }] },
  ],
};
const replyContent: JsonContent = {
  type: "doc",
  content: [
    replyQuote,
    { type: "paragraph", content: [{ type: "text", text: "original words" }] },
  ],
};
const ownEdit: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "original words and more" }],
    },
  ],
};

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

async function openReplyEdit(): Promise<void> {
  chatHarness.teardown();
  chatHarness.install("owner", [queuedPromptItem(QUEUE_ITEM_ID, replyContent)]);
  renderChatTile();
  await waitForChatTileLoaded();
  await beginEdit();
}

function removeEditedRow(): void {
  act(() => {
    const callbacks = chatHarness.callbacks();
    emitChatSnapshot(callbacks, "owner", []);
    callbacks.onEventAppended({
      kind: "eventAppended",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      event: {
        eventId: "event-queue-cancelled",
        type: "queue.cancelled",
        timestamp: 20,
        clientActionId: null,
        actor: null,
        message: null,
        turnId: null,
        messageId: queuedPromptItem(QUEUE_ITEM_ID, replyContent).messageId,
        queueItemId: QUEUE_ITEM_ID,
        approvalId: null,
        blockId: null,
        severity: "info",
        metadata: {},
      },
    });
  });
}

describe("chat-tile: recovering an edited queued reply", () => {
  it("returns the quote and edited words to the composer when its row leaves", async () => {
    await openReplyEdit();
    await typeAtEnd(" and more");

    removeEditedRow();
    await editEnded();

    expect(draftText()).toContain("Example bot");
    expect(draftText()).toContain("Quoted line one");
    expect(draftText()).toContain("Quoted line two");
    expect(draftText()).toContain("original words and more");
    expect(composerText()).toContain("original words and more");
  });

  it("puts the recovered reply above an earlier draft", async () => {
    seedEarlierDraft();
    await openReplyEdit();
    await typeAtEnd(" and more");

    removeEditedRow();
    await editEnded();

    const draft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    if (draft === undefined) throw new Error("expected recovered draft");
    expect(draft.content.content?.[0]).toEqual(replyQuote);
    expect(draft.content.content?.at(-1)).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "earlier" }],
    });
    expect(draftText()).toContain("original words and more");
    expect(draftText()).toContain("earlier");
  });

  it("restores only the earlier draft when the edit is unchanged", async () => {
    seedEarlierDraft();
    await openReplyEdit();

    removeEditedRow();
    await editEnded();

    expect(draftText()).toBe("earlier");
  });

  it("submits the stored quote once in the wire edit and restore payload", async () => {
    await openReplyEdit();
    await typeAtEnd(" and more");
    const session = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (session === null) throw new Error("expected chat session");
    const submit = vi.spyOn(session.store.getState(), "submitQueueEdit");
    const submitMessage = submitCapture.onSubmitMessage;
    if (submitMessage === null)
      throw new Error("expected composer submit handler");
    const submitted: { outcome: boolean | Promise<boolean> } = {
      outcome: false,
    };
    act(() => {
      submitted.outcome = submitMessage({
        content: ownEdit,
        files: NO_FILES,
        contentText: "original words and more",
        attachments: [],
        settings: QUEUED_SETTINGS,
        deliveryPolicy: "auto",
        restore: { content: ownEdit, browserAnnotations: [] },
        restartConfirmed: false,
      });
    });
    expect(await submitted.outcome).toBe(true);
    const call = submit.mock.calls.at(0);
    if (call === undefined) throw new Error("expected queue edit submission");
    const [input] = call;
    expect(JSON.stringify(input.restore.content.content?.[0])).toBe(
      JSON.stringify(replyQuote),
    );
    expect(input.restore.content.content).toHaveLength(2);
    expect(input.restore.content.content?.[1]).toEqual(ownEdit.content?.[0]);
    const wire = chatHarness.sent.find((frame) => frame.kind === "queueEdit");
    if (wire === undefined) {
      throw new Error("expected queue edit wire frame");
    }
    expect(JSON.stringify(wire.content.content?.[0])).toBe(
      JSON.stringify(replyQuote),
    );
    expect(wire.content.content).toHaveLength(2);
    expect(wire.content.content?.[1]).toEqual(ownEdit.content?.[0]);
  });
});

it("keeps the held quote of a pending reply during quit", async () => {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  seedEarlierDraft();
  await openReplyEdit();
  await typeAtEnd(" and more");
  fireEvent.keyDown(screen.getByTestId("composer-editor"), {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
  });
  await editEnded();
  act(() => saveBeforeQuit());
  const notes = useLandingDraftStore
    .getState()
    .drafts.filter((row) => row.closed);
  expect(notes).toHaveLength(1);
  expect(JSON.stringify(notes[0].content)).toContain("earlier");
  const [handle] = __getChatSessionRegistryForTests().listHandles();
  const [record] = Object.values(handle.store.getState().queueEditRecords);
  expect(record?.restore.content.content?.[0]).toEqual(replyQuote);
  expect(JSON.stringify(record?.restore.content)).toContain(
    "original words and more",
  );
});
