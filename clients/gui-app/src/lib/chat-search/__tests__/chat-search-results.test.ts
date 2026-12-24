import { describe, expect, it } from "vitest";
import type {
  ChatSearchChatMatch,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import {
  chatSearchDateRange,
  chatSearchHitJumpTarget,
  chatSearchUnfinishedCursor,
  chatSearchGroupKey,
  chatSearchTaskIndex,
  type ChatSearchListedTask,
  highlightSegments,
  mergeChatSearchExpansionPages,
  mergeChatSearchPages,
} from "@/lib/chat-search/chat-search-results";

function chatMatch(input: {
  readonly chatId: string;
  readonly epicId?: string;
  readonly ownerUserId?: string;
  readonly title?: string;
  readonly messageMatchCount?: number;
}): ChatSearchChatMatch {
  return {
    epicId: input.epicId ?? "epic-1",
    ownerUserId: input.ownerUserId ?? "user-1",
    chatId: input.chatId,
    title: input.title ?? `title-${input.chatId}`,
    lifecycleState: "active",
    updatedAt: 1_000,
    mark: null,
    titleHighlights: [],
    messageMatchCount: input.messageMatchCount ?? 0,
  };
}

function messageHit(input: {
  readonly messageId: string;
  readonly tier?: ChatSearchMessageHit["tier"];
}): ChatSearchMessageHit {
  return {
    messageId: input.messageId,
    tier: input.tier ?? "assistant",
    createdAt: 1_000,
    interAgent: false,
    truncated: false,
    snippet: { text: "hello", highlights: [] },
  };
}

function messageMatch(input: {
  readonly chatId: string;
  readonly epicId?: string;
  readonly ownerUserId?: string;
  readonly title?: string;
  readonly matchCount?: number;
  readonly best?: ChatSearchMessageHit;
  readonly messages?: ReadonlyArray<ChatSearchMessageHit>;
}): ChatSearchMessageMatch {
  return {
    epicId: input.epicId ?? "epic-1",
    ownerUserId: input.ownerUserId ?? "user-1",
    chatId: input.chatId,
    title: input.title ?? `title-${input.chatId}`,
    lifecycleState: "active",
    updatedAt: 1_000,
    mark: null,
    matchCount: input.matchCount ?? 1,
    best: input.best ?? messageHit({ messageId: `${input.chatId}-m1` }),
    messages: [...(input.messages ?? [])],
  };
}

function response(input: {
  readonly chatMatches?: ReadonlyArray<ChatSearchChatMatch>;
  readonly chatNextCursor?: string | null;
  readonly messageMatches?: ReadonlyArray<ChatSearchMessageMatch>;
  readonly messageNextCursor?: string | null;
}): ChatSearchResponse {
  return {
    chatMatches: [...(input.chatMatches ?? [])],
    chatNextCursor: input.chatNextCursor ?? null,
    messageMatches: [...(input.messageMatches ?? [])],
    messageNextCursor: input.messageNextCursor ?? null,
    indexState: "complete",
  };
}

describe("mergeChatSearchPages", () => {
  it("renders both sections from the first page alone", () => {
    const first = response({
      chatMatches: [chatMatch({ chatId: "c1" })],
      messageMatches: [messageMatch({ chatId: "c2" })],
    });

    const merged = mergeChatSearchPages({
      first,
      moreChats: [],
      moreMessages: [],
    });

    expect(merged.chatMatches).toEqual([chatMatch({ chatId: "c1" })]);
    expect(merged.messageMatches).toEqual([messageMatch({ chatId: "c2" })]);
  });

  it("removes a chat from messageMatches once a LATER chats page titles it", () => {
    const first = response({
      messageMatches: [messageMatch({ chatId: "c1" })],
    });
    const moreChats = response({
      chatMatches: [chatMatch({ chatId: "c1" })],
    });

    const merged = mergeChatSearchPages({
      first,
      moreChats: [moreChats],
      moreMessages: [],
    });

    // Title wins: the chat is listed once, under Chats, not under messages.
    expect(merged.chatMatches.map((m) => m.chatId)).toEqual(["c1"]);
    expect(merged.messageMatches).toEqual([]);
  });

  it("lists a chat group once even when it repeats across two message pages", () => {
    const first = response({
      messageMatches: [messageMatch({ chatId: "c1", matchCount: 3 })],
    });
    const moreMessages = response({
      messageMatches: [messageMatch({ chatId: "c1", matchCount: 3 })],
    });

    const merged = mergeChatSearchPages({
      first,
      moreChats: [],
      moreMessages: [moreMessages],
    });

    expect(merged.messageMatches).toHaveLength(1);
    expect(merged.messageMatches[0]?.chatId).toBe("c1");
  });

  it("names a null next cursor for a section whose latest page is still in flight", () => {
    const first = response({
      chatMatches: [chatMatch({ chatId: "c1" })],
      chatNextCursor: "cursor-1",
    });

    const merged = mergeChatSearchPages({
      first,
      moreChats: [undefined],
      moreMessages: [],
    });

    expect(merged.chatNextCursor).toBeNull();
  });

  it("otherwise takes the next cursor from the last page of that section", () => {
    const first = response({
      chatMatches: [chatMatch({ chatId: "c1" })],
      chatNextCursor: "cursor-1",
    });
    const secondChatsPage = response({
      chatMatches: [chatMatch({ chatId: "c2" })],
      chatNextCursor: "cursor-2",
    });

    const merged = mergeChatSearchPages({
      first,
      moreChats: [secondChatsPage],
      moreMessages: [],
    });

    expect(merged.chatNextCursor).toBe("cursor-2");
  });
});

describe("chatSearchUnfinishedCursor", () => {
  const empty = response({ messageNextCursor: "next" });
  const rows = response({
    messageMatches: [messageMatch({ chatId: "c1" })],
    messageNextCursor: "next",
  });

  it("goes on only from a last page that is empty and has a cursor", () => {
    expect(chatSearchUnfinishedCursor([empty, rows], "messages")).toBeNull();
    expect(chatSearchUnfinishedCursor([rows, empty], "messages")).toBe("next");
    expect(
      chatSearchUnfinishedCursor([rows, response({})], "messages"),
    ).toBeNull();
    // Each section is read on its own rows and cursor.
    expect(chatSearchUnfinishedCursor([empty], "chats")).toBeNull();
  });

  it("waits for a page still in flight", () => {
    expect(
      chatSearchUnfinishedCursor([empty, undefined], "messages"),
    ).toBeNull();
  });

  it("reads past 20 empty pages in a row and no more", () => {
    const empties = (count: number) =>
      Array.from({ length: count }, () => empty);

    expect(chatSearchUnfinishedCursor([rows, ...empties(20)], "messages")).toBe(
      "next",
    );
    expect(
      chatSearchUnfinishedCursor([rows, ...empties(21)], "messages"),
    ).toBeNull();
  });
});

describe("mergeChatSearchExpansionPages", () => {
  it("dedupes rows by (messageId, tier), keeping distinct tiers of the same message", () => {
    const userHit = messageHit({ messageId: "m1", tier: "user" });
    const noticeHit = messageHit({ messageId: "m1", tier: "notice" });
    const page1 = response({
      messageMatches: [
        messageMatch({ chatId: "c1", messages: [userHit, noticeHit] }),
      ],
    });
    const page2 = response({
      // A later page repeating the exact same (messageId, tier) row.
      messageMatches: [messageMatch({ chatId: "c1", messages: [userHit] })],
    });

    const merged = mergeChatSearchExpansionPages([page1, page2]);

    expect(merged.messages).toEqual([userHit, noticeHit]);
  });

  it("takes nextCursor from the last page", () => {
    const page1 = response({ messageNextCursor: "cursor-a" });
    const page2 = response({ messageNextCursor: "cursor-b" });

    expect(mergeChatSearchExpansionPages([page1, page2]).nextCursor).toBe(
      "cursor-b",
    );
    expect(mergeChatSearchExpansionPages([page1, undefined]).nextCursor).toBe(
      null,
    );
  });
});

describe("chatSearchGroupKey", () => {
  it("groups by (epicId, ownerUserId, chatId)", () => {
    const a = chatSearchGroupKey({
      epicId: "e1",
      ownerUserId: "u1",
      chatId: "c1",
    });
    const b = chatSearchGroupKey({
      epicId: "e1",
      ownerUserId: "u1",
      chatId: "c1",
    });
    const different = chatSearchGroupKey({
      epicId: "e1",
      ownerUserId: "u1",
      chatId: "c2",
    });
    expect(a).toBe(b);
    expect(a).not.toBe(different);
  });
});

describe("highlightSegments", () => {
  it("returns the whole text as one plain segment when there are no ranges", () => {
    const segments = highlightSegments("hello world", []);
    expect(segments).toEqual([
      { start: 0, text: "hello world", highlighted: false },
    ]);
  });

  it("sorts unsorted ranges before splitting", () => {
    const segments = highlightSegments("abcdef", [
      { start: 4, end: 6 },
      { start: 0, end: 2 },
    ]);
    expect(segments).toEqual([
      { start: 0, text: "ab", highlighted: true },
      { start: 2, text: "cd", highlighted: false },
      { start: 4, text: "ef", highlighted: true },
    ]);
  });

  it("does not duplicate text for overlapping ranges", () => {
    const segments = highlightSegments("abcdef", [
      { start: 0, end: 4 },
      { start: 2, end: 6 },
    ]);
    // The second range's covered head (2-4) is already consumed by the
    // first, so only its uncovered tail (4-6) contributes a segment.
    expect(segments).toEqual([
      { start: 0, text: "abcd", highlighted: true },
      { start: 4, text: "ef", highlighted: true },
    ]);
  });

  it("clamps a range that extends beyond the text length", () => {
    const segments = highlightSegments("abc", [{ start: 1, end: 99 }]);
    expect(segments).toEqual([
      { start: 0, text: "a", highlighted: false },
      { start: 1, text: "bc", highlighted: true },
    ]);
  });

  it("always reconstitutes the input when segment texts are concatenated", () => {
    const cases: ReadonlyArray<{
      readonly text: string;
      readonly ranges: ReadonlyArray<{ start: number; end: number }>;
    }> = [
      { text: "hello world", ranges: [] },
      { text: "hello world", ranges: [{ start: 0, end: 5 }] },
      {
        text: "hello world",
        ranges: [
          { start: 6, end: 11 },
          { start: 0, end: 5 },
        ],
      },
      { text: "hello world", ranges: [{ start: 3, end: 999 }] },
      { text: "", ranges: [] },
    ];
    for (const { text, ranges } of cases) {
      const segments = highlightSegments(text, ranges);
      expect(segments.map((segment) => segment.text).join("")).toBe(text);
    }
  });

  it("reports correct start offsets for every segment", () => {
    const segments = highlightSegments("abcdefgh", [{ start: 3, end: 5 }]);
    expect(segments).toEqual([
      { start: 0, text: "abc", highlighted: false },
      { start: 3, text: "de", highlighted: true },
      { start: 5, text: "fgh", highlighted: false },
    ]);
    for (const segment of segments) {
      expect(
        "abcdefgh".slice(segment.start, segment.start + segment.text.length),
      ).toBe(segment.text);
    }
  });
});

describe("chatSearchDateRange", () => {
  const anchorMs = 1_700_000_000_000;

  it("returns null for the `any` preset", () => {
    expect(chatSearchDateRange("any", anchorMs)).toBeNull();
  });

  it("returns a week-back range with an open upper bound for `week`", () => {
    const range = chatSearchDateRange("week", anchorMs);
    expect(range).toEqual({
      from: anchorMs - 7 * 24 * 60 * 60 * 1000,
      to: null,
    });
  });
});

describe("chatSearchTaskIndex", () => {
  function task(epic: {
    readonly id: string;
    readonly title: string;
    readonly initialUserPrompt: string;
  }): ChatSearchListedTask {
    return { epic: { light: { ...epic } } };
  }

  it("indexes each listed epic's display title by id and skips epic-less rows", () => {
    const index = chatSearchTaskIndex([
      task({ id: "e1", title: "First task", initialUserPrompt: "" }),
      { epic: null },
      task({ id: "e2", title: "", initialUserPrompt: "" }),
    ]);

    expect(index.get("e1")?.title).toBe("First task");
    expect(index.get("e2")?.title).toBe("Untitled task");
    expect(index.size).toBe(2);
  });

  it("carries a row's kind and appearance, null when the row names none", () => {
    const index = chatSearchTaskIndex([
      {
        ...task({ id: "f1", title: "Line", initialUserPrompt: "" }),
        kind: "factory",
        appearance: { color: "green" },
      },
      task({ id: "e1", title: "First task", initialUserPrompt: "" }),
    ]);

    expect(index.get("f1")).toEqual({
      title: "Line",
      kind: "factory",
      appearance: { color: "green" },
    });
    expect(index.get("e1")).toEqual({
      title: "First task",
      kind: null,
      appearance: null,
    });
  });
});

describe("chatSearchHitJumpTarget", () => {
  function replyHit(text: string, start: number): ChatSearchMessageHit {
    return {
      ...messageHit({ messageId: "record-1", tier: "reply" }),
      snippet: { text, highlights: [{ start, end: start + 7 }] },
    };
  }

  it("jumps to the message for a hit that is not a reply", () => {
    expect(
      chatSearchHitJumpTarget(
        messageHit({ messageId: "record-1", tier: "user" }),
      ),
    ).toEqual({ kind: "message", messageId: "record-1" });
  });

  it("names a reply by its snippet without the host's ellipses, and the match's offset in it", () => {
    const text = "…the release shipped to every region…";
    expect(
      chatSearchHitJumpTarget(replyHit(text, text.indexOf("shipped"))),
    ).toEqual({
      kind: "person-reply",
      messageId: "record-1",
      snippet: "the release shipped to every region",
      at: "the release ".length,
    });
  });

  it("keeps the offset of a snippet the host did not clip", () => {
    const text = "friendship\nship";
    expect(chatSearchHitJumpTarget(replyHit(text, 11))).toEqual({
      kind: "person-reply",
      messageId: "record-1",
      snippet: text,
      at: 11,
    });
  });
});
