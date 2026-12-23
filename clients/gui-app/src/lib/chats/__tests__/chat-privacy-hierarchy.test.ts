import { describe, expect, it } from "vitest";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  botPrivacyCounts,
  hostCarriesChatPrivacyHierarchy,
  makeBotPrivateDescription,
  shareBotKeepsPrivateNote,
} from "@/lib/chats/chat-privacy-hierarchy";

type Row = Pick<
  CloudChatSummaryV16,
  | "identity"
  | "visibility"
  | "ownVisibility"
  | "chatKind"
  | "threadOf"
  | "parentChatId"
>;

function row(chatId: string, fields: Partial<Omit<Row, "identity">>): Row {
  return {
    identity: { taskId: "task-1", chatId, ownerUserId: "me" },
    visibility: "task",
    ownVisibility: undefined,
    chatKind: undefined,
    threadOf: undefined,
    parentChatId: null,
    ...fields,
  };
}

function byId(rows: readonly Row[]): ReadonlyMap<string, Row> {
  return new Map(rows.map((r) => [r.identity.chatId, r]));
}

describe("hostCarriesChatPrivacyHierarchy", () => {
  it("needs listCloudChats >= 1.6 and setCloudChatVisibility >= 1.2 on the same major", () => {
    const v = (major: number, minor: number) => ({ major, minor });
    expect(hostCarriesChatPrivacyHierarchy(v(1, 6), v(1, 2))).toBe(true);
    expect(hostCarriesChatPrivacyHierarchy(v(1, 7), v(1, 3))).toBe(true);
    expect(hostCarriesChatPrivacyHierarchy(v(1, 5), v(1, 2))).toBe(false);
    expect(hostCarriesChatPrivacyHierarchy(v(1, 6), v(1, 1))).toBe(false);
    expect(hostCarriesChatPrivacyHierarchy(v(2, 6), v(1, 2))).toBe(false);
    expect(hostCarriesChatPrivacyHierarchy(v(1, 6), v(2, 2))).toBe(false);
    expect(hostCarriesChatPrivacyHierarchy(null, v(1, 2))).toBe(false);
    expect(hostCarriesChatPrivacyHierarchy(v(1, 6), false)).toBe(false);
  });
});

describe("botPrivacyCounts", () => {
  it("counts threads and multi-hop workers under the bot, split by what collaborators see", () => {
    const rows = byId([
      row("bot", { chatKind: "bot", ownVisibility: "task" }),
      row("t1", { chatKind: "thread", threadOf: "bot", ownVisibility: "task" }),
      row("w1", { parentChatId: "t1", ownVisibility: "task" }),
      row("w2", { parentChatId: "w1", ownVisibility: "task" }),
      row("other-bot", { chatKind: "bot", ownVisibility: "task" }),
      row("other-t", { chatKind: "thread", threadOf: "other-bot" }),
      row("other-w", { parentChatId: "other-t" }),
    ]);
    expect(botPrivacyCounts("bot", rows)).toEqual({
      becomingPrivate: { threads: 1, workers: 2 },
      stayingPrivate: { threads: 0, workers: 0 },
    });
  });

  it("keeps an explicitly private thread and its workers out of becoming-private", () => {
    const rows = byId([
      row("bot", { chatKind: "bot", ownVisibility: "task" }),
      row("t-open", {
        chatKind: "thread",
        threadOf: "bot",
        ownVisibility: "task",
      }),
      row("t-priv", {
        chatKind: "thread",
        threadOf: "bot",
        visibility: "private",
        ownVisibility: "private",
      }),
      row("w-under-priv", {
        parentChatId: "t-priv",
        visibility: "private",
        ownVisibility: "task",
      }),
    ]);
    expect(botPrivacyCounts("bot", rows)).toEqual({
      becomingPrivate: { threads: 1, workers: 0 },
      stayingPrivate: { threads: 1, workers: 0 },
    });
  });

  it("counts a 1.x private worker (no ownVisibility) as staying private, never becoming", () => {
    const rows = byId([
      row("bot", { chatKind: "bot", ownVisibility: "task" }),
      row("t1", { chatKind: "thread", threadOf: "bot", ownVisibility: "task" }),
      row("w-old", { parentChatId: "t1", visibility: "private" }),
    ]);
    expect(botPrivacyCounts("bot", rows)).toEqual({
      becomingPrivate: { threads: 1, workers: 0 },
      stayingPrivate: { threads: 0, workers: 1 },
    });
  });

  it("terminates on a parent cycle and counts nothing for rows that never reach the bot", () => {
    const rows = byId([
      row("bot", { chatKind: "bot" }),
      row("a", { parentChatId: "b" }),
      row("b", { parentChatId: "a" }),
    ]);
    expect(botPrivacyCounts("bot", rows)).toEqual({
      becomingPrivate: { threads: 0, workers: 0 },
      stayingPrivate: { threads: 0, workers: 0 },
    });
  });

  it("ignores a worker whose chain leaves the supplied rows (another owner's chat)", () => {
    const rows = byId([
      row("bot", { chatKind: "bot" }),
      row("w", { parentChatId: "someone-elses-thread" }),
    ]);
    expect(botPrivacyCounts("bot", rows).becomingPrivate).toEqual({
      threads: 0,
      workers: 0,
    });
  });
});

describe("copy builders", () => {
  it("states exact counts with singular and plural nouns plus the non-retroactivity sentence", () => {
    expect(makeBotPrivateDescription({ threads: 1, workers: 2 })).toBe(
      "Its 1 thread and 2 workers will also become private. Collaborators keep any copies they already cloned.",
    );
    expect(makeBotPrivateDescription({ threads: 3, workers: 0 })).toBe(
      "Its 3 threads will also become private. Collaborators keep any copies they already cloned.",
    );
  });

  it("notes only the chats that stay private, and nothing when none do", () => {
    expect(shareBotKeepsPrivateNote({ threads: 2, workers: 1 })).toBe(
      "2 threads and 1 worker you made private will stay private.",
    );
    expect(shareBotKeepsPrivateNote({ threads: 0, workers: 0 })).toBeNull();
  });
});
