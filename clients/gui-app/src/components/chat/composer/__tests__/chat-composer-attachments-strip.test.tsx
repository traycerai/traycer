import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { ChatComposerAttachmentsStrip } from "@/components/chat/composer/chat-composer-attachments-strip";
import * as appMessages from "@/stores/composer/app-message-draft-store";
import * as composerDrafts from "@/stores/composer/composer-draft-store";
import * as replies from "@/stores/courier/courier-reply-store";

const address = { epicId: "epic", chatId: "chat" };
const replyKey = { hostId: "host", chatId: address.chatId };

beforeEach(() => {
  const savedComposerState = composerDrafts.useComposerDraftStore.getState();
  return () => {
    cleanup();
    appMessages.discardAppMessageDraft(address);
    composerDrafts.useComposerDraftStore.setState(savedComposerState, true);
    replies.clearCourierReply(replyKey);
    vi.restoreAllMocks();
  };
});

it("keeps the live strip quiet on text edits and updates quotes, images, and app drafts", () => {
  const readReply = vi.spyOn(replies, "useCourierReply");
  const readAppName = vi.spyOn(appMessages, "useAppMessageDraftName");
  const queryClient = new QueryClient();
  const remove = vi.fn();
  const image = (id: string, fileName: string) => ({
    type: "imageAttachment",
    attrs: { id, fileName, mimeType: "image/png", b64content: "YWJj", size: 3 },
  });
  const doc = (text: string, ...images: JsonContent[]): JsonContent => ({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text }, ...images] },
    ],
  });
  const strip = (content: JsonContent) => (
    <QueryClientProvider client={queryClient}>
      <ChatComposerAttachmentsStrip
        draftAddress={address}
        content={content}
        hostId={replyKey.hostId}
        editingQueueItemId={null}
        onCancelQueueEdit={null}
        queueEditNote={null}
        onRemoveImage={remove}
      />
    </QueryClientProvider>
  );

  const { rerender } = render(strip(doc("a")));
  readReply.mockClear();
  readAppName.mockClear();

  act(() => {
    composerDrafts.useComposerDraftStore
      .getState()
      .setSnapshot(address, doc("ab"), null);
  });
  rerender(strip(doc("ab")));
  expect(readReply).not.toHaveBeenCalled();
  expect(readAppName).not.toHaveBeenCalled();

  act(() => {
    composerDrafts.useComposerDraftStore
      .getState()
      .setSnapshot(address, doc("abc"), null);
  });
  rerender(strip(doc("abc")));
  expect(readReply).not.toHaveBeenCalled();
  expect(readAppName).not.toHaveBeenCalled();

  act(() => {
    replies.setCourierReply(replyKey, {
      author: "Sam",
      text: "Quoted message",
      quoted: { kind: "block", blockId: "message" },
    });
  });
  expect(screen.getByText("Quoted message")).toBeTruthy();

  rerender(strip(doc("abcd", image("pic", "photo.png"))));
  expect(
    screen.getByRole("button", { name: "Open Image#1: photo.png" }),
  ).toBeTruthy();
  expect(screen.getByText("Quoted message")).toBeTruthy();
  rerender(strip(doc("abcde")));
  expect(
    screen.queryByRole("button", { name: "Open Image#1: photo.png" }),
  ).toBeNull();
  expect(screen.getByText("Quoted message")).toBeTruthy();

  act(() => appMessages.insertAppMessageDraft(address, "Editor", "App text"));
  expect(screen.getByTestId("app-message-draft-pill")).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Discard the message from the Editor app",
    }),
  ).toBeTruthy();

  act(() => {
    composerDrafts.useComposerDraftStore
      .getState()
      .setSnapshot(address, doc("reader edit"), null);
  });
  expect(screen.queryByTestId("app-message-draft-pill")).toBeNull();
});
