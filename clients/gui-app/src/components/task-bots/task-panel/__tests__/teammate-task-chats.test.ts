import { describe, expect, it } from "vitest";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type {
  CloudChatSummaryV13,
  CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import {
  cloudThreadOriginOf,
  teammateTaskBots,
  teammateThreadsOfOwnBots,
  type TeammateTaskBot,
} from "../teammate-task-chats";

/** The open task's record list holds no row for any of the cloud rows. */
const NOT_HELD = (): ChatParentKind | null => null;

const STATED = { heldParentKind: NOT_HELD } as const;

interface TaskFacts {
  readonly heldParentKind: (chat: CloudChatSummaryV13) => ChatParentKind | null;
}

/** The task's record list states these kinds for these chats' parents. */
function holding(
  kinds: Readonly<Record<string, ChatParentKind>>,
): TaskFacts["heldParentKind"] {
  return (chat) => kinds[chat.identity.chatId] ?? null;
}

function listBots(
  rows: ReadonlyArray<CloudChatSummaryV14>,
): ReadonlyArray<TeammateTaskBot> {
  return teammateTaskBots(rows, STATED, new Set());
}

function listBotsWith(
  rows: ReadonlyArray<CloudChatSummaryV14>,
  task: TaskFacts,
): ReadonlyArray<TeammateTaskBot> {
  return teammateTaskBots(rows, task, new Set());
}

const TASK = "task-1";

function row(input: {
  readonly chatId: string;
  readonly ownerUserId?: string;
  readonly kind?: CloudChatSummaryV14["chatKind"];
  readonly threadOf?: string;
  readonly parentId?: string;
  readonly title?: string | null;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly publishedAt?: number | null;
  readonly archived?: boolean;
  readonly ownedByViewer?: boolean;
  readonly firstMessageAt?: number | null;
  readonly anchorMessageId?: string | null;
}): CloudChatSummaryV14 {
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
    parentChatId: input.parentId ?? null,
    isArchived: input.archived ?? false,
    runSettingsSummary: null,
    metadataUpdatedAt: input.updatedAt ?? 200,
    headSha256: null,
    publishedAt: input.publishedAt ?? null,
    throughRecordSeq: null,
    isOwnedByViewer: input.ownedByViewer ?? false,
    ...(input.kind === undefined ? {} : { chatKind: input.kind }),
    ...(input.threadOf === undefined ? {} : { threadOf: input.threadOf }),
    ...(input.firstMessageAt === undefined
      ? {}
      : { firstMessageAt: input.firstMessageAt }),
    ...(input.anchorMessageId === undefined
      ? {}
      : { anchorMessageId: input.anchorMessageId }),
  };
}

const ids = (rows: ReadonlyArray<{ chat: CloudChatSummaryV14 }>): string[] =>
  rows.map((entry) => entry.chat.identity.chatId);

describe("cloudThreadOriginOf", () => {
  it("returns the parent thread when a thread was started under it", () => {
    expect(
      cloudThreadOriginOf(
        row({
          chatId: "child",
          kind: "thread",
          threadOf: "bot",
          parentId: "source-thread",
        }),
      ),
    ).toBe("source-thread");
  });

  it("returns null when the thread was started under its bot", () => {
    expect(
      cloudThreadOriginOf(
        row({
          chatId: "thread",
          kind: "thread",
          threadOf: "bot",
          parentId: "bot",
        }),
      ),
    ).toBeNull();
  });

  it("returns null for a worker", () => {
    expect(
      cloudThreadOriginOf(
        row({
          chatId: "worker",
          kind: "agent",
          threadOf: "bot",
          parentId: "source-thread",
        }),
      ),
    ).toBeNull();
  });

  it("returns null for a legacy row whose kind is missing", () => {
    expect(
      cloudThreadOriginOf(
        row({
          chatId: "legacy-worker",
          threadOf: "bot",
          parentId: "source-thread",
        }),
      ),
    ).toBeNull();
  });

  it("returns null when the bot id is missing", () => {
    expect(
      cloudThreadOriginOf(
        row({ chatId: "thread", kind: "thread", parentId: "source-thread" }),
      ),
    ).toBeNull();
  });
});

describe("teammateTaskBots", () => {
  it("lists a teammate's bot", () => {
    const bots = listBots([row({ chatId: "bot-a", kind: "bot" })]);

    expect(ids(bots)).toEqual(["bot-a"]);
    expect(bots[0]?.threads).toEqual([]);
  });

  it("lists a teammate's thread under its bot, the newest started first, whatever its activity", () => {
    const bots = listBots([
      row({ chatId: "bot-a", kind: "bot" }),
      row({
        chatId: "thread-first",
        kind: "thread",
        threadOf: "bot-a",
        createdAt: 100,
        updatedAt: 900,
      }),
      row({
        chatId: "thread-last",
        kind: "thread",
        threadOf: "bot-a",
        createdAt: 300,
        updatedAt: 150,
      }),
      row({
        chatId: "thread-published",
        kind: "thread",
        threadOf: "bot-a",
        createdAt: 200,
        updatedAt: 100,
        publishedAt: 500,
      }),
      row({
        chatId: "thread-b-tied",
        kind: "thread",
        threadOf: "bot-a",
        createdAt: 200,
      }),
    ]);

    expect(bots).toHaveLength(1);
    expect(ids(bots[0]?.threads.map((chat) => ({ chat })) ?? [])).toEqual([
      "thread-last",
      "thread-b-tied",
      "thread-published",
      "thread-first",
    ]);
  });

  it("lists a teammate's thread with no title, as it is", () => {
    const bots = listBots([
      row({ chatId: "bot-a", kind: "bot" }),
      row({
        chatId: "thread-null-title",
        kind: "thread",
        threadOf: "bot-a",
        title: null,
        createdAt: 1,
      }),
      row({
        chatId: "thread-empty-title",
        kind: "thread",
        threadOf: "bot-a",
        title: "",
        createdAt: 2,
      }),
    ]);

    expect(ids(bots[0]?.threads.map((chat) => ({ chat })) ?? [])).toEqual([
      "thread-empty-title",
      "thread-null-title",
    ]);
  });

  it("leaves out a teammate's thread only when its row says nothing was sent in it and it was not started from a message", () => {
    const thread = (
      chatId: string,
      createdAt: number,
      facts: {
        readonly firstMessageAt?: number | null;
        readonly anchorMessageId?: string | null;
      },
    ) =>
      row({ chatId, kind: "thread", threadOf: "bot-a", createdAt, ...facts });
    const bots = listBots([
      row({ chatId: "bot-a", kind: "bot", firstMessageAt: null }),
      thread("never", 1, { firstMessageAt: null, anchorMessageId: null }),
      thread("written", 2, { firstMessageAt: 7, anchorMessageId: null }),
      thread("anchored", 3, {
        firstMessageAt: null,
        anchorMessageId: "message-1",
      }),
      thread("anchor-unsaid", 4, { firstMessageAt: null }),
      thread("unsaid", 5, {}),
    ]);

    expect(ids(bots)).toEqual(["bot-a"]);
    expect(ids(bots[0]?.threads.map((chat) => ({ chat })) ?? [])).toEqual([
      "unsaid",
      "anchor-unsaid",
      "anchored",
      "written",
    ]);
  });

  it("lists bots in the order they were added", () => {
    const bots = listBots([
      row({ chatId: "bot-late", kind: "bot", createdAt: 900 }),
      row({ chatId: "bot-early", kind: "bot", createdAt: 100 }),
      row({ chatId: "bot-middle", kind: "bot", createdAt: 500 }),
    ]);

    expect(ids(bots)).toEqual(["bot-early", "bot-middle", "bot-late"]);
  });

  describe("what is not listed", () => {
    it("an agent", () => {
      expect(listBots([row({ chatId: "agent-a", kind: "agent" })])).toEqual([]);
    });

    it("an archived bot, and an archived thread of a listed bot", () => {
      const bots = listBots([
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

    it("the viewer's own row", () => {
      expect(
        listBots([
          row({
            chatId: "my-bot",
            kind: "bot",
            ownedByViewer: true,
            ownerUserId: "me",
          }),
        ]),
      ).toEqual([]);
    });

    it("a thread whose origin names another owner's bot", () => {
      const bots = listBots([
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
      const bots = listBots([
        row({ chatId: "bot-a", kind: "bot" }),
        row({ chatId: "thread-no-origin", kind: "thread" }),
        row({ chatId: "thread-orphan", kind: "thread", threadOf: "nobody" }),
      ]);

      expect(bots[0]?.threads).toEqual([]);
    });
  });

  it("keeps two owners' chats with the same id as two bots, each with its own thread", () => {
    const bots = listBots([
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

  describe("a chat its computer has not labelled yet", () => {
    it("lists a top-level one as a bot marked unlabelled", () => {
      const bots = listBots([row({ chatId: "top" })]);

      expect(ids(bots)).toEqual(["top"]);
      expect(bots[0]?.unlabelled).toBe(true);
    });

    it("lists only the one top-level chat of a task of 47 unlabelled rows, 44 of its children archived", () => {
      const rows = [
        row({ chatId: "top" }),
        ...Array.from({ length: 46 }, (_, index) =>
          row({
            chatId: `child-${index}`,
            parentId: "top",
            archived: index >= 2,
            createdAt: 200 + index,
          }),
        ),
      ];

      const bots = listBots(rows);

      expect(ids(bots)).toEqual(["top"]);
      expect(bots[0]?.unlabelled).toBe(true);
      expect(bots[0]?.threads).toEqual([]);
    });

    it("does not list a child of an unlabelled chat, nor a child of that child", () => {
      expect(
        ids(
          listBots([
            row({ chatId: "top" }),
            row({ chatId: "child", parentId: "top" }),
            row({ chatId: "grandchild", parentId: "child" }),
          ]),
        ),
      ).toEqual(["top"]);
    });

    it("lists a row whose parent its computer's own list states is no chat or artifact as a bot", () => {
      expect(
        ids(
          listBotsWith([row({ chatId: "orphan", parentId: "deleted" })], {
            heldParentKind: holding({ orphan: "none" }),
          }),
        ),
      ).toEqual(["orphan"]);
    });

    it.each(["artifact", "deleted-artifact"] as const)(
      "does not list a row whose parent is stated a %s",
      (kind) => {
        expect(
          listBotsWith(
            [row({ chatId: "under-artifact", parentId: "artifact-1" })],
            {
              heldParentKind: holding({ "under-artifact": kind }),
            },
          ),
        ).toEqual([]);
      },
    );

    it("lists neither a bot nor a thread for a row whose parent kind is not known and is not among its owner's rows", () => {
      expect(
        listBots([row({ chatId: "no-role", parentId: "not-held" })]),
      ).toEqual([]);
      expect(
        listBotsWith([row({ chatId: "no-role", parentId: "not-held" })], {
          heldParentKind: holding({ "no-role": "unconfirmed" }),
        }),
      ).toEqual([]);
    });

    it("lists a top-level unlabelled row and a stated bot whatever the task's record list holds", () => {
      const bots = listBots([
        row({ chatId: "top" }),
        row({ chatId: "no-role", parentId: "not-held" }),
        row({ chatId: "stated", kind: "bot", createdAt: 300 }),
      ]);

      expect(ids(bots)).toEqual(["top", "stated"]);
      expect(bots.map((bot) => bot.unlabelled)).toEqual([true, false]);
    });

    it("does not list an archived top-level one", () => {
      expect(listBots([row({ chatId: "top", archived: true })])).toEqual([]);
    });

    it("keeps a labelled bot unmarked, with its threads", () => {
      const bots = listBots([
        row({ chatId: "bot-a", kind: "bot" }),
        row({ chatId: "thread-a", kind: "thread", threadOf: "bot-a" }),
      ]);

      expect(bots[0]?.unlabelled).toBe(false);
      expect(ids(bots[0]?.threads.map((chat) => ({ chat })) ?? [])).toEqual([
        "thread-a",
      ]);
    });

    it("keeps the same key and place, and lists it once, when its computer later labels it", () => {
      const before = listBots([
        row({ chatId: "first", createdAt: 100 }),
        row({ chatId: "same", createdAt: 200 }),
        row({ chatId: "last", createdAt: 300 }),
      ]);
      const after = listBots([
        row({ chatId: "first", createdAt: 100 }),
        row({ chatId: "same", createdAt: 200, kind: "bot" }),
        row({ chatId: "last", createdAt: 300 }),
      ]);

      expect(after.map((bot) => bot.key)).toEqual(before.map((bot) => bot.key));
      expect(after.map((bot) => bot.chat.identity.chatId)).toEqual([
        "first",
        "same",
        "last",
      ]);
      expect(before.map((bot) => bot.unlabelled)).toEqual([true, true, true]);
      expect(after.map((bot) => bot.unlabelled)).toEqual([true, false, true]);
    });

    it("never reads another owner's chat as the parent: a child naming it is a bot of its own owner once its parent is stated none", () => {
      const bots = listBotsWith(
        [
          row({ chatId: "a-top", ownerUserId: "teammate-a" }),
          row({
            chatId: "b-child",
            ownerUserId: "teammate-b",
            parentId: "a-top",
          }),
        ],
        { heldParentKind: holding({ "b-child": "none" }) },
      );

      expect(
        bots.map((bot) => [
          bot.chat.identity.ownerUserId,
          bot.chat.identity.chatId,
        ]),
      ).toEqual([
        ["teammate-a", "a-top"],
        ["teammate-b", "b-child"],
      ]);
    });

    it("lists a team computer's, and not the viewer's own", () => {
      expect(
        ids(
          listBots([
            row({ chatId: "team", ownerUserId: "env_team" }),
            row({ chatId: "mine", ownedByViewer: true, ownerUserId: "me" }),
          ]),
        ),
      ).toEqual(["team"]);
    });

    it("lists the top-levels of a 2,000-row task and none of the children", () => {
      const rows = Array.from({ length: 20 }, (_, top) => [
        row({ chatId: `top-${top}`, createdAt: top }),
        ...Array.from({ length: 99 }, (_, child) =>
          row({
            chatId: `top-${top}-child-${child}`,
            parentId: `top-${top}`,
            createdAt: 1000 + child,
          }),
        ),
      ]).flat();

      const bots = listBots(rows);

      expect(rows).toHaveLength(2000);
      expect(ids(bots)).toEqual(
        Array.from({ length: 20 }, (_, top) => `top-${top}`),
      );
      expect(bots.every((bot) => bot.unlabelled)).toBe(true);
    });
  });

  describe("on a team's computer, where one owner holds every member's chats", () => {
    const team = { ownerUserId: "env_team" } as const;
    const ROWS = [
      row({ ...team, chatId: "my-bot", kind: "bot", ownedByViewer: true }),
      row({ ...team, chatId: "their-bot", kind: "bot" }),
      row({
        ...team,
        chatId: "mine-on-mine",
        kind: "thread",
        threadOf: "my-bot",
        ownedByViewer: true,
      }),
      row({
        ...team,
        chatId: "theirs-on-mine",
        kind: "thread",
        threadOf: "my-bot",
      }),
      row({
        ...team,
        chatId: "mine-on-theirs",
        kind: "thread",
        threadOf: "their-bot",
        ownedByViewer: true,
      }),
      row({
        ...team,
        chatId: "theirs-on-theirs",
        kind: "thread",
        threadOf: "their-bot",
        createdAt: 200,
      }),
    ];

    it("gives every bot and thread the records do not list, each once", () => {
      const recorded = new Set(
        ROWS.slice(0, 3)
          .filter((chat) => chat.isOwnedByViewer)
          .map((chat) => cloudChatRowKey(chat.identity)),
      );
      const bots = teammateTaskBots(ROWS, STATED, recorded);
      const underMine = teammateThreadsOfOwnBots(ROWS, recorded);

      expect(ids(bots)).toEqual(["their-bot"]);
      expect(bots[0]?.threads.map((thread) => thread.identity.chatId)).toEqual([
        "theirs-on-theirs",
        "mine-on-theirs",
      ]);
      expect([...underMine.keys()]).toEqual(["my-bot"]);
      expect(
        underMine.get("my-bot")?.map((thread) => thread.identity.chatId),
      ).toEqual(["theirs-on-mine"]);
    });

    it("gives no archived thread and none known never written in", () => {
      const myBot = row({
        ...team,
        chatId: "my-bot",
        kind: "bot",
        ownedByViewer: true,
      });
      const underMine = teammateThreadsOfOwnBots(
        [
          myBot,
          row({
            ...team,
            chatId: "archived",
            kind: "thread",
            threadOf: "my-bot",
            archived: true,
          }),
          row({
            ...team,
            chatId: "unwritten",
            kind: "thread",
            threadOf: "my-bot",
            firstMessageAt: null,
            anchorMessageId: null,
          }),
          row({
            ...team,
            chatId: "written",
            kind: "thread",
            threadOf: "my-bot",
            firstMessageAt: 150,
          }),
        ],
        new Set([cloudChatRowKey(myBot.identity)]),
      );

      expect([...underMine.keys()]).toEqual(["my-bot"]);
      expect(
        underMine.get("my-bot")?.map((thread) => thread.identity.chatId),
      ).toEqual(["written"]);
    });
  });

  it("lists nothing for no rows", () => {
    expect(listBots([])).toEqual([]);
  });
});
