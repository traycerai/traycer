import { describe, expect, it } from "vitest";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import {
  chatIsWorking,
  chatTreeFrontOf,
  type ChatTreeFront,
} from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";

describe("chatIsWorking", () => {
  it("is false with nothing reported", () => {
    expect(chatIsWorking(EMPTY_NOTIFICATION_INDICATOR_STATE, undefined)).toBe(
      false,
    );
  });

  it("is true for either activity tier", () => {
    expect(chatIsWorking(EMPTY_NOTIFICATION_INDICATOR_STATE, "turn")).toBe(
      true,
    );
    expect(
      chatIsWorking(EMPTY_NOTIFICATION_INDICATOR_STATE, "background"),
    ).toBe(true);
  });

  it.each([
    ["an approval", { pendingApproval: true }],
    ["a question", { pendingInterview: true }],
    ["a fork", { pendingFork: true }],
  ])("is true for %s waiting on the person", (_name, flags) => {
    expect(
      chatIsWorking(
        { ...EMPTY_NOTIFICATION_INDICATOR_STATE, ...flags },
        undefined,
      ),
    ).toBe(true);
  });

  it("is false for a failure or a finished turn alone", () => {
    const failedAndDone = {
      ...EMPTY_NOTIFICATION_INDICATOR_STATE,
      unreadFailure: true,
      unreadDone: true,
    };
    expect(chatIsWorking(failedAndDone, undefined)).toBe(false);
  });
});

function local(chatId: string): ChatTreeFront {
  return { kind: "local", chatId };
}

function published(chatId: string, ownerUserId: string) {
  return {
    id: `published-${chatId}-${ownerUserId}`,
    instanceId: `tile-${chatId}-${ownerUserId}`,
    type: TILE_KIND_PUBLISHED_CHAT,
    name: chatId,
    hostId: "host-a",
    taskId: "task-1",
    chatId,
    ownerUserId,
    ownerHostId: "host-b",
  } as const;
}

describe("chatTreeFrontOf", () => {
  const ownerOf = (chatId: string): string | undefined =>
    chatId === "w1" ? "me" : undefined;

  it("is no chat for no tile and for a tile that is no chat", () => {
    expect(chatTreeFrontOf(null, ownerOf)).toBeNull();
  });

  it("is the local row of a chat tile", () => {
    const ref = makeOpenableNodeRef({
      id: "w1",
      instanceId: "t",
      type: "chat",
      name: "w1",
      hostId: "host-a",
    });
    expect(chatTreeFrontOf(ref, ownerOf)).toEqual(local("w1"));
  });

  it("takes a published copy of a local chat with the same owner as that local row", () => {
    expect(chatTreeFrontOf(published("w1", "me"), ownerOf)).toEqual(
      local("w1"),
    );
  });

  it("takes another owner's published chat of the same id as that owner's cloud row, not as the local one", () => {
    const front = chatTreeFrontOf(published("w1", "teammate"), ownerOf);
    expect(front).toEqual({
      kind: "cloud",
      rowKey: cloudChatRowKey({
        taskId: "task-1",
        ownerUserId: "teammate",
        chatId: "w1",
      }),
    });
  });

  it("tells two teammates sharing a chat id apart", () => {
    const first = chatTreeFrontOf(published("shared", "ann"), ownerOf);
    const second = chatTreeFrontOf(published("shared", "bo"), ownerOf);
    expect(first).not.toEqual(second);
  });
});
