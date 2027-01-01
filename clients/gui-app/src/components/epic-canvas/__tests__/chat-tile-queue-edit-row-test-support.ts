/**
 * A queued message's edit open while the host begins or drops its row, or while
 * a pencil is pressed, for the `chat-tile-queue-edit-row-starts-draft`,
 * `chat-tile-queue-edit-row-leaves` and `chat-tile-queue-edit-pencil-during-edit`
 * suites. They mount the tile through `chat-tile-queue-edit-harness.tsx`.
 */
import { act, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  CHAT_ARTIFACT,
  chatHarness,
  chatIsClassic,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  QUEUE_ITEM_ID,
  QUEUED_CONTENT,
  queuedPromptItem,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

export const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };

/** Before each case: the harness put back, on a chat whose queued message is a row with Edit. */
export function resetQueueEditRowTile(): void {
  resetQueueEditTileTest();
  // A queued message is a row of the queue panel, with Edit, in a chat that is
  // not a bot's or a thread's; a bot's chat draws it as a sent message.
  chatIsClassic(true);
}

export function composerText(): string {
  return screen.getByTestId("composer-editor").textContent;
}

export function draftText(): string {
  const draft =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
  return draft === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(draft.content);
}

/** Types into the composer the way the browser does: the editor reads the DOM change. */
export async function typeAtEnd(suffix: string): Promise<void> {
  const paragraph = screen
    .getByTestId("composer-editor")
    .querySelector('[contenteditable="true"] p');
  const text = paragraph?.firstChild;
  if (text === null || text === undefined || text.nodeType !== Node.TEXT_NODE) {
    throw new Error("expected the composer's text node");
  }
  const before = text.textContent ?? "";
  act(() => {
    text.textContent = `${before}${suffix}`;
  });
  await waitFor(() => {
    expect(draftText()).toBe(`${before}${suffix}`);
  });
}

/** The host begins the queued row: its message is in the transcript and the queue no longer lists it. */
export function startQueuedRow(): void {
  hostState.begunQueuedMessageIds = [
    queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT).messageId,
  ];
  act(() => {
    emitChatSnapshot(chatHarness.callbacks(), "owner", []);
  });
}

export async function editEnded(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
  });
}
