import { describe, expect, it } from "vitest";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import {
  botOfChat,
  chatIsWorking,
  chatTreeBotOptions,
} from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNode, treeOf } from "./chat-tree-row-fixtures";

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
    expect(
      chatIsWorking(
        {
          ...EMPTY_NOTIFICATION_INDICATOR_STATE,
          unreadFailure: true,
          unreadDone: true,
        },
        undefined,
      ),
    ).toBe(false);
  });
});

/**
 * botA -> w1, w2 (agents), botA -> th (thread) -> t1; w2 -> deep;
 * botB -> w3; loose (a root that is no bot).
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
  chatNode("loose", null, 20),
]);
const KINDS: Readonly<Record<string, ChatTitleKind>> = {
  botA: "bot",
  botB: "bot",
  th: "thread",
};
const kindOf = (id: string): ChatTitleKind =>
  Object.hasOwn(KINDS, id) ? KINDS[id] : "agent";

function options(input: {
  readonly botIds: readonly string[];
  readonly hiddenIds: ReadonlySet<string>;
}) {
  return chatTreeBotOptions({
    tree: TREE,
    kindOf,
    labelOf: (title) => title.toUpperCase(),
    ...input,
  }).map((option) => [option.key, option.label, option.count]);
}

describe("chatTreeBotOptions", () => {
  it("lists All bots with the total, then each bot with workers at any depth, threads not counted", () => {
    expect(options({ botIds: ["botA", "botB"], hiddenIds: new Set() })).toEqual(
      [
        [null, "All bots", 5],
        ["botA", "TITLE BOTA", 4],
        ["botB", "TITLE BOTB", 1],
      ],
    );
  });

  it("leaves out hidden ids and a bot the tree does not hold", () => {
    expect(
      options({ botIds: ["missing", "botA"], hiddenIds: new Set(["deep"]) }),
    ).toEqual([
      [null, "All bots", 3],
      ["botA", "TITLE BOTA", 3],
    ]);
  });
});

describe("botOfChat", () => {
  const botIds = new Set(["botA", "botB"]);

  it("finds the bot for the bot itself, a worker, a thread's worker and a deep worker", () => {
    expect(botOfChat(TREE, botIds, "botB")).toBe("botB");
    expect(botOfChat(TREE, botIds, "w1")).toBe("botA");
    expect(botOfChat(TREE, botIds, "t1")).toBe("botA");
    expect(botOfChat(TREE, botIds, "deep")).toBe("botA");
  });

  it("is null outside every bot, for no chat and for a chat the tree lacks", () => {
    expect(botOfChat(TREE, botIds, "loose")).toBeNull();
    expect(botOfChat(TREE, botIds, null)).toBeNull();
    expect(botOfChat(TREE, botIds, "ghost")).toBeNull();
  });

  it("finishes on a parent cycle", () => {
    const cyclic = treeOf([chatNode("x", "y", 2), chatNode("y", "x", 1)]);
    expect(botOfChat(cyclic, botIds, "x")).toBeNull();
  });
});
