import { describe, expect, it } from "vitest";
import {
  EMPTY_EPIC_AGENT_ACTIVITY,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import {
  summarizeTaskBots,
  taskBotAgents,
  type TaskAgentRow,
  type TaskBotAgents,
  type TaskChatRow,
} from "../task-bots-model";

/**
 * The agents each bot of the task works with, as the Agents tab lists them:
 * the agent chats under the bot or under one of its threads, at any depth, by
 * the same reading of each chat's role the Bots tab counts them by.
 */

const HOST = "host-a";

function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST,
    userId: "user-1",
    pendingMove: false,
    ...overrides,
  };
}

function bot(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return chat(id, { chatKind: "bot", ...overrides });
}

function thread(
  id: string,
  botId: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, { chatKind: "thread", threadOf: botId, ...overrides });
}

interface Reads {
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, "approval" | "reply" | "secret">;
  readonly failures: ReadonlyMap<string, boolean>;
}

const NO_READS: Reads = {
  activity: EMPTY_EPIC_AGENT_ACTIVITY,
  needsYou: new Map(),
  failures: new Map(),
};

function agentsOf(
  chats: ReadonlyArray<TaskChatRow>,
  reads: Reads,
): ReadonlyArray<TaskBotAgents> {
  const bots = summarizeTaskBots({
    chats,
    artifactIds: [],
    activity: reads.activity,
    needsYou: reads.needsYou,
    failures: reads.failures,
  });
  return taskBotAgents({
    bots,
    chats,
    artifactIds: [],
    activity: reads.activity,
    needsYou: reads.needsYou,
    failures: reads.failures,
  });
}

/** `[chat id, depth]` of each of `botId`'s agents, in order. */
function listOf(
  groups: ReadonlyArray<TaskBotAgents>,
  botId: string,
): ReadonlyArray<readonly [string, number]> {
  const group = groups.find((entry) => entry.bot.id === botId);
  if (group === undefined) throw new Error(`no group for ${botId}`);
  return group.agents.map((agent) => [agent.chat.id, agent.depth] as const);
}

function stateOf(
  groups: ReadonlyArray<TaskBotAgents>,
  agentId: string,
): TaskAgentRow["state"] {
  for (const group of groups) {
    const found = group.agents.find((agent) => agent.chat.id === agentId);
    if (found !== undefined) return found.state;
  }
  throw new Error(`no agent ${agentId}`);
}

function working(...ids: string[]): EpicAgentActivity {
  return {
    ...EMPTY_EPIC_AGENT_ACTIVITY,
    working: new Set(ids),
    turn: new Set(ids),
  };
}

describe("taskBotAgents: whose agent a chat is", () => {
  it("lists the agents started by a bot, an agent of an agent one level in, and keeps another bot's agents with that bot", () => {
    const groups = agentsOf(
      [
        bot("bot-a", { createdAt: 1 }),
        bot("bot-b", { createdAt: 2 }),
        chat("agent-a1", { parentId: "bot-a", createdAt: 10 }),
        chat("agent-a1-1", { parentId: "agent-a1", createdAt: 11 }),
        chat("agent-b1", { parentId: "bot-b", createdAt: 12 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([
      ["agent-a1", 0],
      ["agent-a1-1", 1],
    ]);
    expect(listOf(groups, "bot-b")).toEqual([["agent-b1", 0]]);
  });

  it("lists an agent started by one of the bot's threads, and an agent of that agent, at depth 0 and 1", () => {
    const groups = agentsOf(
      [
        bot("bot-a", {}),
        thread("thread-a", "bot-a", { createdAt: 2 }),
        chat("agent-of-thread", { parentId: "thread-a", createdAt: 10 }),
        chat("agent-deeper", { parentId: "agent-of-thread", createdAt: 11 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([
      ["agent-of-thread", 0],
      ["agent-deeper", 1],
    ]);
  });

  it("leaves out an agent of an archived thread", () => {
    const groups = agentsOf(
      [
        bot("bot-a", {}),
        thread("thread-gone", "bot-a", { archivedAt: 50 }),
        chat("agent-of-gone-thread", { parentId: "thread-gone" }),
        chat("agent-of-bot", { parentId: "bot-a", createdAt: 5 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([["agent-of-bot", 0]]);
  });

  it("reads an agent by its stated kind or by its position: a chat that states agent, and a kind-less child of a chat of the task, are both agents", () => {
    const groups = agentsOf(
      [
        bot("bot-a", {}),
        chat("stated-agent", {
          parentId: "bot-a",
          chatKind: "agent",
          createdAt: 5,
        }),
        chat("kindless-child", { parentId: "bot-a", createdAt: 6 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([
      ["stated-agent", 0],
      ["kindless-child", 0],
    ]);
  });

  it("leaves out a chat that is a bot of its own though it sits under a bot, and a kind-less chat whose parent the task has not shown", () => {
    const groups = agentsOf(
      [
        bot("bot-a", {}),
        bot("nested-bot", { parentId: "bot-a", createdAt: 3 }),
        chat("orphan", { parentId: "not-arrived", createdAt: 4 }),
        chat("agent-a1", { parentId: "bot-a", createdAt: 5 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([["agent-a1", 0]]);
  });

  it("gives a bot with no agents an empty list", () => {
    const groups = agentsOf([bot("bot-a", {}), bot("bot-b", {})], NO_READS);

    expect(groups.map((group) => group.bot.id)).toEqual(["bot-a", "bot-b"]);
    expect(listOf(groups, "bot-a")).toEqual([]);
    expect(listOf(groups, "bot-b")).toEqual([]);
  });
});

describe("taskBotAgents: order", () => {
  it("lists each agent's own agents right after it, oldest first among siblings, whatever order the chats arrive in", () => {
    const groups = agentsOf(
      [
        chat("a2", { parentId: "bot-a", createdAt: 30 }),
        chat("a1-2", { parentId: "a1", createdAt: 22 }),
        bot("bot-a", {}),
        chat("a1", { parentId: "bot-a", createdAt: 20 }),
        chat("a1-1", { parentId: "a1", createdAt: 21 }),
        chat("a1-1-1", { parentId: "a1-1", createdAt: 40 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([
      ["a1", 0],
      ["a1-1", 1],
      ["a1-1-1", 2],
      ["a1-2", 1],
      ["a2", 0],
    ]);
  });

  it("lists the bot's own agents before its thread's, each oldest first", () => {
    const groups = agentsOf(
      [
        bot("bot-a", {}),
        thread("thread-a", "bot-a", { createdAt: 2 }),
        chat("of-thread", { parentId: "thread-a", createdAt: 3 }),
        chat("of-bot", { parentId: "bot-a", createdAt: 9 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([
      ["of-bot", 0],
      ["of-thread", 0],
    ]);
  });
});

describe("taskBotAgents: archived agents", () => {
  it("leaves out an archived agent with everything under it, and keeps its live sibling", () => {
    const groups = agentsOf(
      [
        bot("bot-a", {}),
        chat("gone", { parentId: "bot-a", archivedAt: 99, createdAt: 2 }),
        chat("gone-child", { parentId: "gone", createdAt: 3 }),
        chat("gone-grandchild", { parentId: "gone-child", createdAt: 4 }),
        chat("kept", { parentId: "bot-a", createdAt: 5 }),
        chat("kept-child", { parentId: "kept", createdAt: 6 }),
      ],
      NO_READS,
    );

    expect(listOf(groups, "bot-a")).toEqual([
      ["kept", 0],
      ["kept-child", 1],
    ]);
  });
});

describe("taskBotAgents: each agent's state", () => {
  const CHATS: ReadonlyArray<TaskChatRow> = [
    bot("bot-a", {}),
    chat("agent-1", { parentId: "bot-a", createdAt: 2 }),
    chat("agent-2", { parentId: "bot-a", createdAt: 3 }),
    chat("agent-3", { parentId: "bot-a", createdAt: 4 }),
    chat("agent-4", { parentId: "bot-a", createdAt: 5 }),
  ];

  it("is needs-you before working before failed before idle, each from its own chat", () => {
    const groups = agentsOf(CHATS, {
      activity: working("agent-1", "agent-2"),
      needsYou: new Map([["agent-1", "approval" as const]]),
      failures: new Map([
        [chatFailureKey(HOST, "agent-1"), true],
        [chatFailureKey(HOST, "agent-2"), true],
        [chatFailureKey(HOST, "agent-3"), true],
      ]),
    });

    // Needs you outranks working and failed on the same agent.
    expect(stateOf(groups, "agent-1")).toEqual({
      kind: "needs-you",
      reason: "approval",
    });
    // Working outranks failed, and counts no agents of its own.
    expect(stateOf(groups, "agent-2")).toEqual({ kind: "working", agents: 0 });
    expect(stateOf(groups, "agent-3")).toEqual({ kind: "failed" });
    expect(stateOf(groups, "agent-4")).toEqual({ kind: "idle" });
  });

  it("reads a failure under the agent's own host, so another host's failure of the same id is none", () => {
    const groups = agentsOf(
      [bot("bot-a", {}), chat("agent-1", { parentId: "bot-a" })],
      {
        ...NO_READS,
        failures: new Map([[chatFailureKey("host-other", "agent-1"), true]]),
      },
    );

    expect(stateOf(groups, "agent-1")).toEqual({ kind: "idle" });
  });

  it("is idle for an agent that is doing nothing", () => {
    const groups = agentsOf(CHATS, NO_READS);

    for (const id of ["agent-1", "agent-2", "agent-3", "agent-4"]) {
      expect(stateOf(groups, id)).toEqual({ kind: "idle" });
    }
  });
});
