// What the queue-edit row-starts and row-leaves tests share: the composer and draft
// reads, typing into the composer, and the host beginning the queued row.
import { act, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  QUEUE_ITEM_ID,
  QUEUED_CONTENT,
  chatHarness,
  emitChatSnapshot,
  hostState,
  queuedPromptItem,
} from "./chat-tile-queue-edit-harness";

export const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };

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
