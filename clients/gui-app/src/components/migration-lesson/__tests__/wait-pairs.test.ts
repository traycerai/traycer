import { describe, expect, it } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { waitPairs } from "@/components/migration-lesson/wait-pairs";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";

function row(input: {
  readonly chatId: string;
  readonly createdAt: number;
  readonly parentChatId: string | null;
  readonly isArchived: boolean;
  readonly title: string | null;
}): CloudChatSummary {
  return {
    ...cloudRowOwnedBy({
      taskId: "task",
      chatId: input.chatId,
      ownerUserId: "viewer",
      isOwnedByViewer: true,
      ownerHostId: "host",
    }),
    createdAt: input.createdAt,
    parentChatId: input.parentChatId,
    isArchived: input.isArchived,
    title: input.title,
  };
}

describe("waitPairs", () => {
  it("puts a parent missing from the list at the top", () => {
    const pairs = waitPairs([
      row({
        chatId: "child",
        createdAt: 1,
        parentChatId: "missing",
        isArchived: false,
        title: "child",
      }),
    ]);
    expect(
      pairs.flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([["child", 0]]);
  });

  it("keeps chats with the same title distinct", () => {
    const pairs = waitPairs([
      row({
        chatId: "a",
        createdAt: 1,
        parentChatId: null,
        isArchived: false,
        title: "Same title",
      }),
      row({
        chatId: "b",
        createdAt: 2,
        parentChatId: null,
        isArchived: false,
        title: "Same title",
      }),
    ]);
    expect(pairs.map(({ before }) => before[0]?.chat.name)).toEqual([
      "Same title",
      "Same title",
    ]);
    expect(pairs.map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("uses the sidebar word when a chat has no title", () => {
    expect(
      waitPairs([
        row({
          chatId: "untitled",
          createdAt: 1,
          parentChatId: null,
          isArchived: false,
          title: null,
        }),
      ])[0]?.before[0]?.chat.name,
    ).toBe("Untitled agent");
  });

  it("leaves archived chats out unless an active chat stands under them", () => {
    const pairs = waitPairs([
      row({
        chatId: "archived-alone",
        createdAt: 1,
        parentChatId: null,
        isArchived: true,
        title: "archived-alone",
      }),
      row({
        chatId: "archived-parent",
        createdAt: 2,
        parentChatId: null,
        isArchived: true,
        title: "archived-parent",
      }),
      row({
        chatId: "active-child",
        createdAt: 3,
        parentChatId: "archived-parent",
        isArchived: false,
        title: "active-child",
      }),
    ]);
    expect(
      pairs.flatMap(({ before }) => before.map(({ chat }) => chat.id)),
    ).toEqual(["archived-parent", "active-child"]);
    expect(
      pairs.flatMap(({ now }) => now.flatMap(({ top }) => top.id)),
    ).toEqual(["archived-parent", "active-child"]);
    expect(pairs[0]?.before[0]?.chat.isArchived).toBe(true);
  });

  it("cuts parent circles and orders rows by creation time", () => {
    const pairs = waitPairs([
      row({
        chatId: "later",
        createdAt: 30,
        parentChatId: "earlier",
        isArchived: false,
        title: "later",
      }),
      row({
        chatId: "earlier",
        createdAt: 10,
        parentChatId: "later",
        isArchived: false,
        title: "earlier",
      }),
      row({
        chatId: "middle",
        createdAt: 20,
        parentChatId: null,
        isArchived: false,
        title: "middle",
      }),
    ]);
    expect(pairs.map(({ id }) => id)).toEqual(["earlier", "middle", "later"]);
    expect(
      pairs.flatMap(({ before }) => before.map(({ chat }) => chat.id)),
    ).toEqual(["earlier", "middle", "later"]);
  });
});
