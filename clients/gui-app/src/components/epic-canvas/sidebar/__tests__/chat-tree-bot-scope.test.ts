import { describe, expect, it } from "vitest";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import {
  chatIsWorking,
  chatTreeBots,
  chatTreeFrontAnchor,
  chatTreeFrontOf,
  localBotOfChat,
  shownTreeBot,
  type ChatTreeBots,
  type ChatTreeFront,
} from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { chatNode, cloudSummary, treeOf } from "./chat-tree-row-fixtures";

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

/**
 * botA -> w1, w2 (agents) -> deep; botA -> th (thread) -> t1;
 * botB -> w3, and botB -> inner (a bot) -> iw (its worker);
 * loose (an agent under no bot).
 */
const TREE = treeOf([
  chatNode("botA", null, 100),
  chatNode("w1", "botA", 90),
  chatNode("w2", "botA", 80),
  chatNode("deep", "w2", 70),
  chatNode("th", "botA", 60),
  chatNode("t1", "th", 50),
  chatNode("botB", null, 40),
  chatNode("w3", "botB", 30),
  chatNode("inner", "botB", 25),
  chatNode("iw", "inner", 20),
  chatNode("loose", null, 10),
]);
const KINDS: Readonly<Record<string, ChatTitleKind>> = {
  botA: "bot",
  botB: "bot",
  inner: "bot",
  th: "thread",
};
const kindOf = (id: string): ChatTitleKind =>
  Object.hasOwn(KINDS, id) ? KINDS[id] : "agent";

function cloudRow(
  chatId: string,
  parentChatId: string | null,
  chatKind: "bot" | "agent" | "thread",
): CloudChatSummary {
  const row: CloudChatSummaryV13 = {
    ...cloudSummary(chatId, parentChatId, `Cloud ${chatId}`),
    chatKind,
  };
  return row;
}

function botsOf(
  overrides: Partial<Parameters<typeof chatTreeBots>[0]>,
): ChatTreeBots {
  return chatTreeBots({
    tree: TREE,
    rootIds: TREE.rootIds,
    visibleIds: null,
    visibleIds: null,
    cloudChats: [],
    kindOf,
    appearanceOf: () => null,
    hiddenIds: new Set(),
    labelOf: (title) => title.toUpperCase(),
    ...overrides,
  });
}

function local(chatId: string): ChatTreeFront {
  return { kind: "local", chatId };
}

function summary(bots: ChatTreeBots) {
  return bots.options.map((option) => [option.key, option.label, option.count]);
}

describe("chatTreeBots", () => {
  it("lists every bot, a nested one too, each counting its own workers and not the next bot down", () => {
    expect(summary(botsOf({}))).toEqual([
      [null, "All bots", 7],
      ["botA", "TITLE BOTA", 4],
      ["botB", "TITLE BOTB", 1],
      ["inner", "TITLE INNER", 1],
    ]);
  });

  it("gives a bot the rows under it down to the next bot", () => {
    const bots = botsOf({});
    expect([...(bots.localRowsOf("botA") ?? [])].sort()).toEqual([
      "deep",
      "t1",
      "th",
      "w1",
      "w2",
    ]);
    expect([...(bots.localRowsOf("botB") ?? [])]).toEqual(["w3"]);
    expect([...(bots.localRowsOf("inner") ?? [])]).toEqual(["iw"]);
    expect(bots.localRowsOf("loose")).toBeNull();
    expect(bots.keys).toEqual(new Set(["botA", "botB", "inner"]));
  });

  it("follows a worker to its nearest bot, and a bot to itself", () => {
    const bots = botsOf({});
    expect(bots.botOfFront(local("iw"))).toBe("inner");
    expect(bots.botOfFront(local("inner"))).toBe("inner");
    expect(bots.botOfFront(local("w3"))).toBe("botB");
    expect(bots.botOfFront(local("t1"))).toBe("botA");
    expect(bots.botOfFront(local("deep"))).toBe("botA");
  });

  it("belongs a chat under no bot, no chat and a chat the tree lacks to no bot", () => {
    const bots = botsOf({});
    expect(bots.botOfFront(local("loose"))).toBeNull();
    expect(bots.botOfFront(null)).toBeNull();
    expect(bots.botOfFront(local("ghost"))).toBeNull();
  });

  it("counts loose workers in All bots, and not threads", () => {
    const all = botsOf({}).options[0];
    // w1, w2, deep and t1 (a worker under a thread), w3, iw and loose.
    expect(all.count).toBe(7);
    const withoutLoose = botsOf({ rootIds: ["botA", "botB"] }).options[0];
    expect(withoutLoose.count).toBe(6);
  });

  it("leaves out hidden ids", () => {
    const bots = botsOf({ hiddenIds: new Set(["deep", "loose"]) });
    expect(summary(bots)).toEqual([
      [null, "All bots", 5],
      ["botA", "TITLE BOTA", 3],
      ["botB", "TITLE BOTB", 1],
      ["inner", "TITLE INNER", 1],
    ]);
  });

  it("lists a teammate's cloud bot with its cloud workers, and counts them under All bots", () => {
    const cloudBot = cloudRow("cbot", null, "bot");
    const bots = botsOf({
      cloudChats: [
        cloudBot,
        cloudRow("cw1", "cbot", "agent"),
        cloudRow("cth", "cbot", "thread"),
        cloudRow("cstray", null, "agent"),
      ],
    });
    const key = cloudChatRowKey(cloudBot.identity);
    expect(summary(bots)).toEqual([
      [null, "All bots", 9],
      ["botA", "TITLE BOTA", 4],
      ["botB", "TITLE BOTB", 1],
      ["inner", "TITLE INNER", 1],
      [key, "CLOUD CBOT", 1],
    ]);
    expect(bots.cloudRowsOf(key).map((row) => row.identity.chatId)).toEqual([
      "cw1",
      "cth",
    ]);
    expect(
      bots.botOfFront({
        kind: "cloud",
        rowKey: cloudChatRowKey(cloudRow("cw1", "cbot", "agent").identity),
      }),
    ).toBe(key);
    expect(
      bots.botOfFront({
        kind: "cloud",
        rowKey: cloudChatRowKey(cloudRow("cstray", null, "agent").identity),
      }),
    ).toBeNull();
  });

  it("gives each bot its mascot, and All bots none", () => {
    const bots = botsOf({
      appearanceOf: (id) =>
        id === "botA" ? { mark: null, color: "blue" } : null,
    });
    expect(bots.options[0].mascot).toBeNull();
    expect(bots.options[1].mascot).toEqual({
      chatId: "botA",
      appearance: { mark: null, color: "blue" },
    });
    expect(bots.options[2].mascot).toEqual({
      chatId: "botB",
      appearance: null,
    });
  });
});

describe("chatTreeBots after the tree's Ownership filter", () => {
  it("counts and lists only the chats the filter keeps, bots included", () => {
    const bots = botsOf({
      visibleIds: new Set(["botB", "w3", "loose"]),
    });
    expect(summary(bots)).toEqual([
      [null, "All bots", 2],
      ["botB", "TITLE BOTB", 1],
    ]);
    expect(bots.botOfFront(local("w1"))).toBeNull();
  });
});

describe("localBotOfChat", () => {
  it("is the chat itself for a bot, and the nearest bot above for a worker, a nested bot's included", () => {
    expect(localBotOfChat(TREE, kindOf, "botA")).toBe("botA");
    expect(localBotOfChat(TREE, kindOf, "deep")).toBe("botA");
    expect(localBotOfChat(TREE, kindOf, "iw")).toBe("inner");
    expect(localBotOfChat(TREE, kindOf, "w3")).toBe("botB");
  });

  it("is null for a chat under no bot, no chat and a chat the tree lacks", () => {
    expect(localBotOfChat(TREE, kindOf, "loose")).toBeNull();
    expect(localBotOfChat(TREE, kindOf, null)).toBeNull();
    expect(localBotOfChat(TREE, kindOf, "ghost")).toBeNull();
  });
});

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
    const annBot = cloudRow("annbot", null, "bot");
    const row = (owner: string) => ({
      ...cloudRow("shared", null, "agent"),
      identity: { taskId: "task-1", ownerUserId: owner, chatId: "shared" },
    });
    const bots = botsOf({
      cloudChats: [
        { ...annBot, identity: { ...annBot.identity, ownerUserId: "ann" } },
        {
          ...cloudRow("shared", "annbot", "agent"),
          identity: { taskId: "task-1", ownerUserId: "ann", chatId: "shared" },
        },
        row("bo"),
      ],
    });
    expect(first).not.toBeNull();
    expect(bots.botOfFront(first)).toBe(
      cloudChatRowKey({
        taskId: "task-1",
        ownerUserId: "ann",
        chatId: "annbot",
      }),
    );
    expect(bots.botOfFront(second)).toBeNull();
  });
});

describe("chatTreeFrontAnchor", () => {
  it("is the local bot of a local chat in front, and the row key of a cloud one", () => {
    expect(chatTreeFrontAnchor(local("deep"), TREE, kindOf)).toBe("botA");
    expect(chatTreeFrontAnchor(local("iw"), TREE, kindOf)).toBe("inner");
    expect(chatTreeFrontAnchor(local("loose"), TREE, kindOf)).toBeNull();
    expect(chatTreeFrontAnchor(null, TREE, kindOf)).toBeNull();
    expect(
      chatTreeFrontAnchor({ kind: "cloud", rowKey: "row-key" }, TREE, kindOf),
    ).toBe("row-key");
  });
});

describe("shownTreeBot", () => {
  const botKeys = new Set(["botA", "botB"]);

  it("holds the pick while the anchor still matches what is in front", () => {
    expect(
      shownTreeBot({
        pick: { bot: "botB", anchor: "botA" },
        anchor: "botA",
        frontBot: "botA",
        botKeys,
      }),
    ).toBe("botB");
    expect(
      shownTreeBot({
        pick: { bot: null, anchor: "botA" },
        anchor: "botA",
        frontBot: "botA",
        botKeys,
      }),
    ).toBeNull();
  });

  it("falls to the bot in front when the anchor differs", () => {
    expect(
      shownTreeBot({
        pick: { bot: "botB", anchor: "botA" },
        anchor: "botB",
        frontBot: "botB",
        botKeys,
      }),
    ).toBe("botB");
    expect(
      shownTreeBot({
        pick: { bot: null, anchor: "botA" },
        anchor: "botB",
        frontBot: "botB",
        botKeys,
      }),
    ).toBe("botB");
  });

  it("holds a pick made on a bot again when that bot comes back to the front", () => {
    const pick = { bot: null, anchor: "botA" };
    expect(
      shownTreeBot({ pick, anchor: "botB", frontBot: "botB", botKeys }),
    ).toBe("botB");
    expect(
      shownTreeBot({ pick, anchor: "botA", frontBot: "botA", botKeys }),
    ).toBeNull();
  });

  it("falls to the front bot, or every bot, when the picked bot is not listed", () => {
    expect(
      shownTreeBot({
        pick: { bot: "gone", anchor: "botA" },
        anchor: "botA",
        frontBot: "botA",
        botKeys,
      }),
    ).toBe("botA");
    expect(
      shownTreeBot({
        pick: { bot: "gone", anchor: null },
        anchor: null,
        frontBot: null,
        botKeys,
      }),
    ).toBeNull();
  });

  it("shows the front bot with no pick, and every bot when nothing listed is in front", () => {
    expect(
      shownTreeBot({ pick: null, anchor: "botB", frontBot: "botB", botKeys }),
    ).toBe("botB");
    expect(
      shownTreeBot({ pick: null, anchor: null, frontBot: "unlisted", botKeys }),
    ).toBeNull();
  });
});
