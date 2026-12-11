import { describe, expect, it } from "vitest";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import {
  cloudTaskAgents,
  type CloudAgentRow,
  type CloudTaskAgents,
} from "../cloud-task-agents";
import type { TeammateTaskBot } from "../teammate-task-chats";

/**
 * The agents only the cloud lists, and where the Agents tab puts each: under
 * the person's own bot it works for, under a teammate's listed bot, or among
 * the others. Each agent's parent chain is read under its own owner.
 */

const TASK = "task-1";
const ME = "me";
const DANA = "dana-user";

function cloudRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: TASK, chatId, ownerUserId: ME },
    ownerHostId: "host-mine",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: true,
    ...extra,
  };
}

/** One of the person's own agents: `parent` is its parent chat's id. */
function mine(
  chatId: string,
  parent: string | null,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return cloudRow(chatId, {
    chatKind: "agent",
    parentChatId: parent,
    ...extra,
  });
}

/** One of Dana's agents. */
function theirs(
  chatId: string,
  parent: string | null,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return cloudRow(chatId, {
    chatKind: "agent",
    parentChatId: parent,
    identity: { taskId: TASK, chatId, ownerUserId: DANA },
    ownerHostId: "host-dana",
    isOwnedByViewer: false,
    ...extra,
  });
}

function danaBot(chatId: string): TeammateTaskBot {
  const chat = cloudRow(chatId, {
    chatKind: "bot",
    identity: { taskId: TASK, chatId, ownerUserId: DANA },
    isOwnedByViewer: false,
  });
  return {
    key: cloudChatRowKey(chat.identity),
    chat,
    threads: [],
  };
}

/** The task's own rows' chat id -> the bot each belongs to. */
function localBots(...entries: Array<readonly [string, string]>) {
  return new Map<string, string>(entries);
}

function idsOf(rows: ReadonlyArray<CloudAgentRow> | undefined) {
  return (rows ?? []).map((row) => [row.chat.identity.chatId, row.depth]);
}

function place(input: {
  readonly cloudRows: ReadonlyArray<CloudChatSummaryV13>;
  readonly localBotOf?: ReadonlyMap<string, string>;
  readonly teammateBots?: ReadonlyArray<TeammateTaskBot>;
}): CloudTaskAgents {
  return cloudTaskAgents({
    cloudRows: input.cloudRows,
    localBotOf: input.localBotOf ?? localBots(["bot-1", "bot-1"]),
    teammateBots: input.teammateBots ?? [],
  });
}

describe("cloudTaskAgents: the person's own agents", () => {
  it("puts an agent under the local bot its parent is", () => {
    const placed = place({ cloudRows: [mine("agent-a", "bot-1", {})] });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([["agent-a", 0]]);
    expect(placed.others).toEqual([]);
    expect(placed.byTeammateBot.size).toBe(0);
  });

  it("puts an agent under the bot of a local thread its parent is", () => {
    const placed = place({
      cloudRows: [mine("agent-a", "thread-1", {})],
      localBotOf: localBots(["bot-1", "bot-1"], ["thread-1", "bot-1"]),
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([["agent-a", 0]]);
  });

  it("puts an agent under the bot a cloud-listed thread is a thread of", () => {
    const placed = place({
      cloudRows: [
        cloudRow("thread-c", { chatKind: "thread", threadOf: "bot-1" }),
        mine("agent-a", "thread-c", {}),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([["agent-a", 0]]);
    expect(placed.others).toEqual([]);
  });

  it("puts an agent of a cloud-listed thread whose bot the task does not hold among the others", () => {
    const placed = place({
      cloudRows: [
        cloudRow("thread-c", { chatKind: "thread", threadOf: "bot-gone" }),
        mine("agent-a", "thread-c", {}),
      ],
    });

    expect(placed.byLocalBot.size).toBe(0);
    expect(idsOf(placed.others)).toEqual([["agent-a", 0]]);
  });

  it("counts the agents between an agent and its bot as its depth, oldest first", () => {
    const placed = place({
      cloudRows: [
        mine("grandchild", "child", { createdAt: 30 }),
        mine("child", "top", { createdAt: 20 }),
        mine("top", "bot-1", { createdAt: 10 }),
        mine("sibling", "bot-1", { createdAt: 40 }),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([
      ["top", 0],
      ["child", 1],
      ["grandchild", 2],
      ["sibling", 0],
    ]);
  });

  it("lists each agent's own agents right under it, so a later sibling comes after them", () => {
    const placed = place({
      cloudRows: [
        mine("agent-a", "bot-1", { createdAt: 10 }),
        mine("agent-b", "agent-a", { createdAt: 20 }),
        mine("agent-c", "bot-1", { createdAt: 30 }),
        mine("agent-d", "agent-b", { createdAt: 40 }),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([
      ["agent-a", 0],
      ["agent-b", 1],
      ["agent-d", 2],
      ["agent-c", 0],
    ]);
  });

  it("walks up through an agent's cloud parents to the thread and on to its bot", () => {
    const placed = place({
      cloudRows: [
        cloudRow("thread-c", { chatKind: "thread", threadOf: "bot-1" }),
        mine("first", "thread-c", { createdAt: 10 }),
        mine("second", "first", { createdAt: 20 }),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([
      ["first", 0],
      ["second", 1],
    ]);
  });

  it("draws an agent under an archived agent as a root, after the roots created before it", () => {
    const placed = place({
      cloudRows: [
        mine("agent-p", "bot-1", { createdAt: 10, isArchived: true }),
        mine("agent-q", "bot-1", { createdAt: 20 }),
        mine("agent-r", "agent-p", { createdAt: 30 }),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([
      ["agent-q", 0],
      ["agent-r", 0],
    ]);
  });

  it("puts an agent whose parent the task holds no bot for among the others, at depth 0 whatever its chain", () => {
    const placed = place({
      cloudRows: [
        mine("outer", "not-held", { createdAt: 10 }),
        mine("inner", "outer", { createdAt: 20 }),
      ],
    });

    expect(placed.byLocalBot.size).toBe(0);
    expect(idsOf(placed.others)).toEqual([
      ["outer", 0],
      ["inner", 0],
    ]);
  });

  it("puts an agent with no parent among the others", () => {
    const placed = place({ cloudRows: [mine("loose", null, {})] });

    expect(idsOf(placed.others)).toEqual([["loose", 0]]);
  });

  it("stops at a parent loop rather than walking forever", () => {
    const placed = place({
      cloudRows: [
        mine("loop-a", "loop-b", { createdAt: 10 }),
        mine("loop-b", "loop-a", { createdAt: 20 }),
      ],
    });

    expect(placed.others.map((row) => row.chat.identity.chatId)).toEqual([
      "loop-a",
      "loop-b",
    ]);
  });

  it("does not mark the person's own agent as a teammate's", () => {
    const placed = place({ cloudRows: [mine("agent-a", "bot-1", {})] });

    expect(placed.byLocalBot.get("bot-1")?.[0].theirs).toBe(false);
  });
});

describe("cloudTaskAgents: a teammate's agents", () => {
  it("puts an agent under the teammate's listed bot its parent is, marked as theirs", () => {
    const bot = danaBot("their-bot");
    const placed = place({
      cloudRows: [theirs("their-agent", "their-bot", {})],
      teammateBots: [bot],
    });

    expect(idsOf(placed.byTeammateBot.get(bot.key))).toEqual([
      ["their-agent", 0],
    ]);
    expect(placed.byTeammateBot.get(bot.key)?.[0].theirs).toBe(true);
    expect(placed.byLocalBot.size).toBe(0);
    expect(placed.others).toEqual([]);
  });

  it("puts an agent of the teammate's thread under that teammate's bot, and an agent of an agent one level in", () => {
    const bot = danaBot("their-bot");
    const placed = place({
      cloudRows: [
        theirs("their-thread", null, {
          chatKind: "thread",
          threadOf: "their-bot",
        }),
        theirs("agent-1", "their-thread", { createdAt: 10 }),
        theirs("agent-2", "agent-1", { createdAt: 20 }),
      ],
      teammateBots: [bot],
    });

    expect(idsOf(placed.byTeammateBot.get(bot.key))).toEqual([
      ["agent-1", 0],
      ["agent-2", 1],
    ]);
  });

  it("lists a teammate's agents depth-first under their bot too", () => {
    const bot = danaBot("their-bot");
    const placed = place({
      cloudRows: [
        theirs("agent-a", "their-bot", { createdAt: 10 }),
        theirs("agent-b", "agent-a", { createdAt: 20 }),
        theirs("agent-c", "their-bot", { createdAt: 30 }),
        theirs("agent-d", "agent-b", { createdAt: 40 }),
      ],
      teammateBots: [bot],
    });

    expect(idsOf(placed.byTeammateBot.get(bot.key))).toEqual([
      ["agent-a", 0],
      ["agent-b", 1],
      ["agent-d", 2],
      ["agent-c", 0],
    ]);
  });

  it("puts an agent under a bot of the teammate's that is not listed among the others, at depth 0", () => {
    const placed = place({
      cloudRows: [theirs("their-agent", "unlisted-bot", {})],
      teammateBots: [danaBot("their-bot")],
    });

    expect(placed.byTeammateBot.size).toBe(0);
    expect(idsOf(placed.others)).toEqual([["their-agent", 0]]);
    expect(placed.others[0].theirs).toBe(true);
  });

  it("never places a teammate's agent under the person's own bot, even when its parent's id is one of theirs", () => {
    const placed = place({
      cloudRows: [theirs("their-agent", "bot-1", {})],
      localBotOf: localBots(["bot-1", "bot-1"]),
    });

    expect(placed.byLocalBot.size).toBe(0);
    expect(idsOf(placed.others)).toEqual([["their-agent", 0]]);
  });

  it("never places the person's agent under a teammate's bot", () => {
    const bot = danaBot("their-bot");
    const placed = place({
      cloudRows: [mine("my-agent", "their-bot", {})],
      teammateBots: [bot],
    });

    expect(placed.byTeammateBot.size).toBe(0);
    expect(idsOf(placed.others)).toEqual([["my-agent", 0]]);
  });
});

describe("cloudTaskAgents: which rows are agents", () => {
  it("leaves out a team computer's chat, as the Bots tab leaves out its bots", () => {
    const placed = place({
      cloudRows: [
        mine("sandbox-agent", "bot-1", {
          identity: {
            taskId: TASK,
            chatId: "sandbox-agent",
            ownerUserId: "env_team",
          },
        }),
        mine("kept", "bot-1", {}),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([["kept", 0]]);
    expect(placed.others).toEqual([]);
  });

  it("leaves out an archived agent", () => {
    const placed = place({
      cloudRows: [
        mine("gone", "bot-1", { isArchived: true }),
        mine("kept", "bot-1", {}),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([["kept", 0]]);
  });

  it("leaves out a chat that states no kind, a bot and a thread", () => {
    const placed = place({
      cloudRows: [
        cloudRow("kindless", { parentChatId: "bot-1" }),
        cloudRow("a-bot", { chatKind: "bot" }),
        cloudRow("a-thread", { chatKind: "thread", threadOf: "bot-1" }),
        mine("kept", "bot-1", {}),
      ],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([["kept", 0]]);
    expect(placed.others).toEqual([]);
  });

  it("reads two owners' chats of the same id apart", () => {
    const bot = danaBot("their-bot");
    const placed = place({
      cloudRows: [
        mine("same-id", "bot-1", { createdAt: 10 }),
        theirs("same-id", "their-bot", { createdAt: 20 }),
        mine("my-child", "same-id", { createdAt: 30 }),
        theirs("their-child", "same-id", { createdAt: 40 }),
      ],
      teammateBots: [bot],
    });

    expect(idsOf(placed.byLocalBot.get("bot-1"))).toEqual([
      ["same-id", 0],
      ["my-child", 1],
    ]);
    expect(idsOf(placed.byTeammateBot.get(bot.key))).toEqual([
      ["same-id", 0],
      ["their-child", 1],
    ]);
    expect(placed.others).toEqual([]);
  });
});
