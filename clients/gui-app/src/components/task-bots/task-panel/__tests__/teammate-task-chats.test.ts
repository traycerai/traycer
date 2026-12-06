import { describe, expect, it } from "vitest";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { teammateTaskBots } from "../teammate-task-chats";

const TASK = "task-1";

function row(input: {
  readonly chatId: string;
  readonly ownerUserId?: string;
  readonly kind?: CloudChatSummaryV13["chatKind"];
  readonly threadOf?: string;
  readonly title?: string | null;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly publishedAt?: number | null;
  readonly archived?: boolean;
  readonly ownedByViewer?: boolean;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: TASK,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId ?? "teammate",
    },
    ownerHostId: "their-host",
    createdAt: input.createdAt ?? 100,
    visibility: "task",
    title: input.title === undefined ? `Title of ${input.chatId}` : input.title,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: input.archived ?? false,
    runSettingsSummary: null,
    metadataUpdatedAt: input.updatedAt ?? 200,
    headSha256: null,
    publishedAt: input.publishedAt ?? null,
    throughRecordSeq: null,
    isOwnedByViewer: input.ownedByViewer ?? false,
    ...(input.kind === undefined ? {} : { chatKind: input.kind }),
    ...(input.threadOf === undefined ? {} : { threadOf: input.threadOf }),
  };
}

const ids = (rows: ReadonlyArray<{ chat: CloudChatSummaryV13 }>): string[] =>
  rows.map((entry) => entry.chat.identity.chatId);

describe("teammateTaskBots", () => {
  it("lists a teammate's bot", () => {
    const bots = teammateTaskBots([row({ chatId: "bot-a", kind: "bot" })]);

    expect(ids(bots)).toEqual(["bot-a"]);
    expect(bots[0]?.threads).toEqual([]);
  });

  it("lists a teammate's thread under its bot, the most recently active first", () => {
    const bots = teammateTaskBots([
      row({ chatId: "bot-a", kind: "bot" }),
      row({
        chatId: "thread-old",
        kind: "thread",
        threadOf: "bot-a",
        updatedAt: 300,
      }),
      row({
        chatId: "thread-new",
        kind: "thread",
        threadOf: "bot-a",
        updatedAt: 900,
      }),
      row({
        chatId: "thread-published",
        kind: "thread",
        threadOf: "bot-a",
        updatedAt: 100,
        publishedAt: 500,
      }),
    ]);

    expect(bots).toHaveLength(1);
    expect(ids(bots[0]?.threads.map((chat) => ({ chat })) ?? [])).toEqual([
      "thread-new",
      "thread-published",
      "thread-old",
    ]);
  });

  it("lists bots in the order they were added", () => {
    const bots = teammateTaskBots([
      row({ chatId: "bot-late", kind: "bot", createdAt: 900 }),
      row({ chatId: "bot-early", kind: "bot", createdAt: 100 }),
      row({ chatId: "bot-middle", kind: "bot", createdAt: 500 }),
    ]);

    expect(ids(bots)).toEqual(["bot-early", "bot-middle", "bot-late"]);
  });

  describe("what is not listed", () => {
    it("a chat whose computer stated no kind, an old host's or an old server's", () => {
      expect(
        teammateTaskBots([
          row({ chatId: "unsorted" }),
          row({ chatId: "also-unsorted", threadOf: undefined }),
        ]),
      ).toEqual([]);
    });

    it("an agent", () => {
      expect(
        teammateTaskBots([row({ chatId: "agent-a", kind: "agent" })]),
      ).toEqual([]);
    });

    it("an archived bot, and an archived thread of a listed bot", () => {
      const bots = teammateTaskBots([
        row({ chatId: "bot-gone", kind: "bot", archived: true }),
        row({ chatId: "bot-here", kind: "bot" }),
        row({
          chatId: "thread-gone",
          kind: "thread",
          threadOf: "bot-here",
          archived: true,
        }),
      ]);

      expect(ids(bots)).toEqual(["bot-here"]);
      expect(bots[0]?.threads).toEqual([]);
    });

    it("a team computer's chat, filed under its environment", () => {
      expect(
        teammateTaskBots([
          row({ chatId: "bot-team", kind: "bot", ownerUserId: "env_team" }),
        ]),
      ).toEqual([]);
    });

    it("the viewer's own row", () => {
      expect(
        teammateTaskBots([
          row({
            chatId: "my-bot",
            kind: "bot",
            ownedByViewer: true,
            ownerUserId: "me",
          }),
        ]),
      ).toEqual([]);
    });

    it("a thread nobody has written in yet, with no title", () => {
      const bots = teammateTaskBots([
        row({ chatId: "bot-a", kind: "bot" }),
        row({
          chatId: "thread-untitled",
          kind: "thread",
          threadOf: "bot-a",
          title: null,
        }),
        row({
          chatId: "thread-empty-title",
          kind: "thread",
          threadOf: "bot-a",
          title: "",
        }),
      ]);

      expect(bots[0]?.threads).toEqual([]);
    });

    it("a thread whose origin names another owner's bot", () => {
      const bots = teammateTaskBots([
        row({ chatId: "bot-a", kind: "bot", ownerUserId: "teammate-1" }),
        row({
          chatId: "thread-crossed",
          kind: "thread",
          threadOf: "bot-a",
          ownerUserId: "teammate-2",
        }),
      ]);

      expect(ids(bots)).toEqual(["bot-a"]);
      expect(bots[0]?.threads).toEqual([]);
    });

    it("a thread with no stated origin, or whose bot is not listed", () => {
      const bots = teammateTaskBots([
        row({ chatId: "bot-a", kind: "bot" }),
        row({ chatId: "thread-no-origin", kind: "thread" }),
        row({ chatId: "thread-orphan", kind: "thread", threadOf: "nobody" }),
      ]);

      expect(bots[0]?.threads).toEqual([]);
    });
  });

  it("keeps two owners' chats with the same id as two bots, each with its own thread", () => {
    const bots = teammateTaskBots([
      row({ chatId: "same-id", kind: "bot", ownerUserId: "teammate-1" }),
      row({ chatId: "same-id", kind: "bot", ownerUserId: "teammate-2" }),
      row({
        chatId: "their-thread",
        kind: "thread",
        threadOf: "same-id",
        ownerUserId: "teammate-2",
      }),
    ]);

    expect(bots).toHaveLength(2);
    expect(new Set(bots.map((bot) => bot.key)).size).toBe(2);
    const byOwner = new Map(
      bots.map((bot) => [bot.chat.identity.ownerUserId, bot]),
    );
    expect(byOwner.get("teammate-1")?.threads).toEqual([]);
    expect(
      byOwner
        .get("teammate-2")
        ?.threads.map((thread) => thread.identity.chatId),
    ).toEqual(["their-thread"]);
  });

  it("lists nothing for no rows", () => {
    expect(teammateTaskBots([])).toEqual([]);
  });
});
