import { describe, expect, it } from "vitest";
import {
  CHAT_DELETE_PREVIEW_LIMIT,
  chatDeletePreviewRequestSchema,
  chatDeletePreviewResponseSchema,
} from "../chat-delete-preview";

const request = {
  epicId: "task",
  root: { chatId: "root", ownerUserId: "viewer", originHostId: "computer" },
  scope: "branch",
};

describe("epic.previewChatDelete", () => {
  it("accepts only distinct, bounded known IDs", () => {
    const knownChatIds = Array.from(
      { length: CHAT_DELETE_PREVIEW_LIMIT },
      (_, index) => `chat-${index}`,
    );
    expect(chatDeletePreviewRequestSchema.safeParse(request).success).toBe(
      true,
    );
    expect(
      chatDeletePreviewRequestSchema.safeParse({ ...request, knownChatIds })
        .success,
    ).toBe(true);
    for (const ids of [
      [...knownChatIds, "extra"],
      ["chat", "chat"],
    ]) {
      expect(
        chatDeletePreviewRequestSchema.safeParse({
          ...request,
          knownChatIds: ids,
        }).success,
      ).toBe(false);
    }
  });

  it("keeps details out of general refusals and unavailable responses", () => {
    const preview = {
      kind: "preview",
      total: 2,
      threads: 0,
      workers: 1,
      directChildren: 1,
      soleDescendantTitle: "Worker",
      matchedChatIds: ["worker"],
      memberHostIds: [
        { hostId: "computer", hasDescendantWorker: false },
        { hostId: "removed", hasDescendantWorker: true },
      ],
      blocker: { reason: "nested-bot", chat: request.root, title: "A bot" },
    };
    expect(chatDeletePreviewResponseSchema.safeParse(preview).success).toBe(
      true,
    );
    expect(
      chatDeletePreviewResponseSchema.safeParse({ kind: "unavailable" })
        .success,
    ).toBe(true);
    expect(
      chatDeletePreviewResponseSchema.safeParse({
        ...preview,
        kind: "unavailable",
      }).success,
    ).toBe(false);
    expect(
      chatDeletePreviewResponseSchema.safeParse({
        ...preview,
        blocker: { reason: "wrong-owner", chat: request.root, title: "Hidden" },
      }).success,
    ).toBe(false);
  });
});
