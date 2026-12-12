import { describe, expect, it } from "vitest";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import {
  chatIsWorking,
  chatTreeBots,
} from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";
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
): ReturnType<typeof chatTreeBots> {
  return chatTreeBots({
    tree: TREE,
    rootIds: TREE.rootIds,
    cloudChats: [],
    kindOf,
    appearanceOf: () => null,
    hiddenIds: new Set(),
    labelOf: (title) => title.toUpperCase(),
    ...overrides,
  });
}

function summary(bots: ReturnType<typeof chatTreeBots>) {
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
    expect(bots.botOfChat("iw")).toBe("inner");
    expect(bots.botOfChat("inner")).toBe("inner");
    expect(bots.botOfChat("w3")).toBe("botB");
    expect(bots.botOfChat("t1")).toBe("botA");
    expect(bots.botOfChat("deep")).toBe("botA");
  });

  it("belongs a chat under no bot, no chat and a chat the tree lacks to no bot", () => {
    const bots = botsOf({});
    expect(bots.botOfChat("loose")).toBeNull();
    expect(bots.botOfChat(null)).toBeNull();
    expect(bots.botOfChat("ghost")).toBeNull();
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
    expect(bots.botOfChat("cw1")).toBe(key);
    expect(bots.botOfChat("cstray")).toBeNull();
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
