import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import * as replies from "@/stores/courier/courier-reply-store";
import { ChatComposerAttachmentsStrip } from "@/components/chat/composer/chat-composer-attachments-strip";

const address = { epicId: "epic", chatId: "chat" };
const replyKey = { hostId: "host", chatId: address.chatId };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  replies.clearCourierReply(replyKey);
});

it("skips text-only redraws and keeps quotes and image transitions current", () => {
  const readReply = vi.spyOn(replies, "useCourierReply");
  const remove = vi.fn();
  const queryClient = new QueryClient();
  const image = (id: string, fileName: string) => ({
    type: "imageAttachment",
    attrs: {
      id,
      fileName,
      mimeType: "image/png",
      b64content: "YWJj",
      size: 3,
    },
  });
  const doc = (text: string, ...images: JsonContent[]): JsonContent => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }, ...images],
      },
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
  expect(readReply).toHaveBeenCalledWith(replyKey);
  readReply.mockClear();
  rerender(strip(doc("ab")));
  expect(readReply).not.toHaveBeenCalled();

  act(() => {
    replies.setCourierReply(replyKey, {
      author: "Sam",
      text: "Quoted message",
      quoted: { kind: "block", blockId: "message" },
    });
  });
  expect(screen.getByText("Quoted message")).toBeTruthy();

  rerender(strip(doc("abc", image("pic", "photo.png"))));
  expect(
    screen.getByRole("button", { name: "Open Image#1: photo.png" }),
  ).toBeTruthy();
  expect(screen.getByText("Quoted message")).toBeTruthy();

  rerender(strip(doc("abcd")));
  expect(
    screen.queryByRole("button", { name: "Open Image#1: photo.png" }),
  ).toBeNull();
  expect(screen.getByText("Quoted message")).toBeTruthy();
});
