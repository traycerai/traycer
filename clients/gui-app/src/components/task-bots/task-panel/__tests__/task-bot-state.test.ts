import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import { describe, expect, it } from "vitest";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import {
  archivedTaskBots,
  botSlotState,
  summarizeTaskBots,
  taskAgentsOutsideBots,
  taskBotAgents,
  type TaskBotState,
  type TaskChatRow,
} from "../task-bots-model";

/**
 * A bot's three marks (what it is doing, whether it needs the person, whether
 * a failure is unread) read across its own chat and its direct workers, while
 * threads and their workers stay on their own summaries.
 */

const HOST = "host-a";

function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    parentKind: "none",
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST,
    userId: "user-1",
    starterUserId: null,
    pendingMove: false,
    ...overrides,
  };
}

const BOT = chat("bot", { chatKind: "bot" });

function thread(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return chat(id, { chatKind: "thread", threadOf: "bot", ...overrides });
}

function worker(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return chat(id, { chatKind: "agent", parentId: "bot", ...overrides });
}

interface Reads {
  readonly turn?: ReadonlyArray<string>;
  readonly background?: ReadonlyArray<string>;
  readonly needsYou?: ReadonlyArray<readonly [string, NeedsYouReason]>;
  readonly failed?: ReadonlyArray<string>;
}

/** What the host reports: every id in a turn is also working. */
function inputOf(chats: ReadonlyArray<TaskChatRow>, reads: Reads) {
  const turn = new Set(reads.turn ?? []);
  const activity: EpicAgentActivity = {
    ...EMPTY_EPIC_AGENT_ACTIVITY,
    turn,
    working: new Set([...turn, ...(reads.background ?? [])]),
  };
  const ids = { uncheckedChatIds: [] };
  return {
    chats,
    ...ids,
    census: censusOf({ chatIds: chats.map((chat) => chat.id), ...ids }),
    activity,
    needsYou: new Map(reads.needsYou ?? []),
    failures: new Map(
      (reads.failed ?? []).map((id) => [chatFailureKey(HOST, id), true]),
    ),
  };
}

function stateOf(
  chats: ReadonlyArray<TaskChatRow>,
  reads: Reads,
): TaskBotState {
  const found = summarizeTaskBots(inputOf(chats, reads)).find(
    (summary) => summary.chat.id === "bot",
  );
  if (found === undefined) throw new Error("no bot");
  return found.state;
}

describe("a bot's activity, needs you and failed, each on its own", () => {
  const ACTIVITIES = [
    ["working", { turn: ["bot"] }],
    ["waiting", { background: ["bot"] }],
    ["idle", {}],
  ] as const;

  it.each(
    ACTIVITIES.flatMap(([activity, reads]) =>
      [false, true].flatMap((needsYou) =>
        [false, true].map(
          (failed) => [activity, needsYou, failed, reads] as const,
        ),
      ),
    ),
  )(
    "%s, needs you %s, failed %s",
    (activity, needsYou, failed, activityReads) => {
      const state = stateOf([BOT], {
        ...activityReads,
        needsYou: needsYou ? [["bot", "reply"]] : [],
        failed: failed ? ["bot"] : [],
      });
      expect(state).toMatchObject({
        activity,
        needsYou: needsYou ? "reply" : null,
        failed,
      });
    },
  );

  it("reads Working over Waiting when one chat is in a turn and another works in the background", () => {
    const chats = [BOT, worker("w1", {}), worker("w2", {})];
    expect(stateOf(chats, { turn: ["w1"], background: ["w2"] })).toMatchObject({
      activity: "working",
      activeWorkers: 2,
    });
  });

  it("keeps a worker in a turn under a thread on the thread, not on the bot", () => {
    const chats = [
      BOT,
      thread("t1", {}),
      chat("deep", { chatKind: "agent", parentId: "t1" }),
    ];
    const summary = summarizeTaskBots(inputOf(chats, { turn: ["deep"] }))[0];
    expect(summary.state).toMatchObject({
      activity: "idle",
      activeWorkers: 0,
    });
    expect(summary.threads[0]).toMatchObject({
      activity: "working",
      needsYou: null,
      failed: false,
    });
  });

  it("reads Waiting for background work in a direct worker, and keeps a waiting thread on the thread", () => {
    const chats = [BOT, thread("t1", {}), worker("w1", {})];
    expect(stateOf(chats, { background: ["w1"] }).activity).toBe("waiting");
    const summary = summarizeTaskBots(
      inputOf(chats, { background: ["t1"] }),
    )[0];
    expect(summary.state).toMatchObject({
      activity: "idle",
      activeWorkers: 0,
    });
    expect(summary.threads[0].activity).toBe("waiting");
  });

  it("reads Failed while the bot is Working, which it did not before", () => {
    expect(stateOf([BOT], { turn: ["bot"], failed: ["bot"] })).toMatchObject({
      activity: "working",
      failed: true,
    });
  });

  it("keeps a failed thread on the thread, not on the bot", () => {
    const chats = [BOT, thread("t1", {})];
    const idleSummary = summarizeTaskBots(
      inputOf(chats, { failed: ["t1"] }),
    )[0];
    expect(idleSummary.state).toMatchObject({
      activity: "idle",
      failed: false,
      ownFailed: false,
    });
    expect(idleSummary.threads[0].failed).toBe(true);
    expect(idleSummary.threads[0].failedHostIds).toEqual([HOST]);

    const waitingSummary = summarizeTaskBots(
      inputOf(chats, { background: ["bot"], failed: ["t1"] }),
    )[0];
    expect(waitingSummary.state).toMatchObject({
      activity: "waiting",
      failed: false,
    });
    expect(waitingSummary.threads[0].failed).toBe(true);
  });

  it("reads Failed for a failed worker, and keeps it apart from the bot's own failure", () => {
    const chats = [BOT, worker("w1", {})];
    expect(stateOf(chats, { failed: ["w1"] })).toMatchObject({
      failed: true,
      ownFailed: false,
    });
    expect(stateOf(chats, { failed: ["bot"] })).toMatchObject({
      failed: true,
      ownFailed: true,
    });
  });

  it.each([
    ["directly under the bot", [BOT, worker("w1", {})], "w1"],
    [
      "under another worker",
      [
        BOT,
        worker("w1", {}),
        chat("w1x", { chatKind: "agent", parentId: "w1" }),
        chat("w1xx", { chatKind: "agent", parentId: "w1x" }),
      ],
      "w1xx",
    ],
  ] as const)(
    "reads Failed for a failed direct worker %s, with the failure its own host's",
    (_where, chats, failedId) => {
      expect(stateOf(chats, { failed: [failedId] })).toMatchObject({
        failed: true,
        ownFailed: false,
      });
    },
  );

  it("keeps a failed worker under a thread on the thread, not on the bot", () => {
    const chats = [
      BOT,
      thread("t1", {}),
      chat("tw", { chatKind: "agent", parentId: "t1" }),
    ];
    const summary = summarizeTaskBots(inputOf(chats, { failed: ["tw"] }))[0];
    expect(summary.state).toMatchObject({
      failed: false,
      ownFailed: false,
    });
    expect(summary.threads[0].failed).toBe(true);
    expect(summary.threads[0].failedHostIds).toEqual([HOST]);
  });

  it("does not read Failed for a worker's failure filed under another host", () => {
    const chats = [BOT, worker("w1", {})];
    const input = inputOf(chats, {});
    const found = summarizeTaskBots({
      ...input,
      failures: new Map([[chatFailureKey("host-b", "w1"), true]]),
    })[0];
    expect(found.state.failed).toBe(false);
    expect(found.failedHostIds).toEqual([]);
  });

  it("names the hosts of a bot's own chat and direct workers separately from its thread's failed hosts", () => {
    const chats = [
      BOT,
      worker("w1", { hostId: "host-b" }),
      worker("w2", { hostId: "host-b" }),
      thread("t1", { hostId: HOST }),
      chat("tw", { chatKind: "agent", parentId: "t1", hostId: "host-d" }),
    ];
    const input = inputOf(chats, {});
    const found = summarizeTaskBots({
      ...input,
      failures: new Map([
        [chatFailureKey("host-b", "w1"), true],
        [chatFailureKey("host-b", "w2"), true],
        [chatFailureKey(HOST, "t1"), true],
        [chatFailureKey("host-d", "tw"), true],
      ]),
    })[0];
    expect(found.failedHostIds).toEqual(["host-b"]);
    expect([...found.threads[0].failedHostIds].sort()).toEqual([
      HOST,
      "host-d",
    ]);
  });

  it("does not read Failed for an archived worker's failure, nor for what is under it", () => {
    const chats = [
      BOT,
      worker("gone", { archivedAt: 9 }),
      chat("under", { chatKind: "agent", parentId: "gone" }),
    ];
    expect(stateOf(chats, { failed: ["gone"] }).failed).toBe(false);
    expect(stateOf(chats, { failed: ["under"] }).failed).toBe(false);
  });

  it("does not read Failed for a failed worker of an archived thread", () => {
    const chats = [
      BOT,
      thread("gone", { archivedAt: 5 }),
      chat("gone-worker", { chatKind: "agent", parentId: "gone" }),
    ];
    expect(stateOf(chats, { failed: ["gone-worker"] }).failed).toBe(false);
  });

  it("reads each failure under the worker's own host", () => {
    const chats = [BOT, worker("w1", { hostId: "host-b" })];
    const input = inputOf(chats, {});
    const here = summarizeTaskBots({
      ...input,
      failures: new Map([[chatFailureKey("host-b", "w1"), true]]),
    })[0];
    expect(here.state.failed).toBe(true);
    expect(here.failedHostIds).toEqual(["host-b"]);
  });

  it("reads Failed only under the chat's own host", () => {
    const chats = [BOT];
    const reads = inputOf(chats, {});
    const state = summarizeTaskBots({
      ...reads,
      failures: new Map([[chatFailureKey("host-b", "bot"), true]]),
    })[0].state;
    expect(state.failed).toBe(false);
  });
});

describe("a bot's Needs you reason when several chats ask", () => {
  const chats = [
    BOT,
    worker("w1", {}),
    thread("old", { updatedAt: 5 }),
    thread("new", { updatedAt: 9 }),
    chat("old-worker", { chatKind: "agent", parentId: "old" }),
    chat("new-worker", { chatKind: "agent", parentId: "new" }),
  ];

  it("takes the bot's own first, then its direct workers, and keeps thread prompts on each thread", () => {
    const all = [
      ["bot", "approval"],
      ["w1", "reply"],
      ["new", "secret"],
      ["new-worker", "reply"],
      ["old", "reply"],
    ] as const;
    expect(stateOf(chats, { needsYou: all }).needsYou).toBe("approval");
    expect(stateOf(chats, { needsYou: all.slice(1) }).needsYou).toBe("reply");
    expect(stateOf(chats, { needsYou: all.slice(2) }).needsYou).toBeNull();

    const summary = summarizeTaskBots(
      inputOf(chats, { needsYou: all.slice(2) }),
    )[0];
    expect(summary.threads.find((t) => t.chat.id === "new")?.needsYou).toBe(
      "secret",
    );
    expect(summary.threads.find((t) => t.chat.id === "old")?.needsYou).toBe(
      "reply",
    );
  });

  it("takes the thread's own worker prompt when the thread itself has none", () => {
    const summary = summarizeTaskBots(
      inputOf(chats, { needsYou: [["old-worker", "approval"]] }),
    )[0];
    expect(summary.state.needsYou).toBeNull();
    expect(summary.threads.find((t) => t.chat.id === "old")?.needsYou).toBe(
      "approval",
    );
  });

  it("is none when nothing asks", () => {
    expect(stateOf(chats, {}).needsYou).toBeNull();
  });
});

describe("a bot's active workers", () => {
  it("counts each direct worker once, in a turn or in the background, excluding workers under threads", () => {
    const chats = [
      BOT,
      worker("w1", {}),
      worker("w2", {}),
      worker("w3", {}),
      thread("t1", {}),
      chat("tw", { chatKind: "agent", parentId: "t1" }),
    ];
    const state = stateOf(chats, {
      turn: ["w1", "tw"],
      background: ["w2", "bot"],
    });
    expect(state.activeWorkers).toBe(2);
  });

  it("does not count the bot's own chat or a thread as a worker", () => {
    const chats = [BOT, thread("t1", {})];
    expect(stateOf(chats, { turn: ["bot", "t1"] }).activeWorkers).toBe(0);
  });
});

describe("a bot's state and the archive", () => {
  it("leaves out an archived thread and every worker under it", () => {
    const chats = [
      BOT,
      thread("gone", { archivedAt: 5 }),
      chat("gone-worker", { chatKind: "agent", parentId: "gone" }),
    ];
    expect(
      stateOf(chats, {
        turn: ["gone-worker"],
        needsYou: [["gone", "reply"]],
        failed: ["gone"],
      }),
    ).toEqual({
      activity: "idle",
      needsYou: null,
      failed: false,
      ownFailed: false,
      activeWorkers: 0,
    });
  });

  it("still counts an archived worker and a worker under an archived worker, as before", () => {
    const chats = [
      BOT,
      worker("archived", { archivedAt: 9 }),
      chat("under", { chatKind: "agent", parentId: "archived" }),
    ];
    expect(stateOf(chats, { turn: ["under"] })).toMatchObject({
      activity: "working",
      activeWorkers: 1,
    });
    expect(stateOf(chats, { background: ["archived"] }).activity).toBe(
      "waiting",
    );
  });
});

describe("the one-winner readings kept for a worker's row and the Tasks list", () => {
  it("keeps a worker's state as needs you, working, failed, idle", () => {
    const chats = [
      BOT,
      worker("a", {}),
      worker("b", {}),
      worker("c", {}),
      worker("d", {}),
    ];
    const reads = {
      turn: ["b"],
      needsYou: [["a", "reply"]],
      failed: ["c", "a", "b"],
    } as const;
    const input = inputOf(chats, reads);
    const bots = summarizeTaskBots(input);
    const placed = taskBotAgents({ ...input, bots });
    const states = Object.fromEntries(
      placed[0].agents.map((agent) => [agent.chat.id, agent.state]),
    );
    expect(states["a"]).toEqual({ kind: "needs-you", reason: "reply" });
    expect(states["b"]).toEqual({ kind: "working", agents: 0 });
    expect(states["c"]).toEqual({ kind: "failed" });
    expect(states["d"]).toEqual({ kind: "idle" });
  });

  it("lists a worker under no bot with the same one-winner state", () => {
    const chats = [chat("loose", { chatKind: "agent", parentId: null })];
    const input = inputOf(chats, { failed: ["loose"] });
    const bots = summarizeTaskBots(input);
    const placed = taskBotAgents({ ...input, bots });
    const outside = taskAgentsOutsideBots({ ...input, placed });
    expect(outside.map((agent) => agent.state)).toEqual([{ kind: "failed" }]);
  });
});

describe("botSlotState, the winner the selected Tasks-list row reads", () => {
  const rest: TaskBotState = {
    activity: "idle",
    needsYou: null,
    failed: false,
    ownFailed: false,
    activeWorkers: 0,
  };

  it("is needs you first, over working and failed", () => {
    expect(
      botSlotState({
        ...rest,
        activity: "working",
        needsYou: "approval",
        failed: true,
        ownFailed: true,
        activeWorkers: 2,
      }),
    ).toEqual({ kind: "needs-you", reason: "approval" });
  });

  it("is working, with its worker count, for a turn or for the background, over failed", () => {
    expect(
      botSlotState({
        ...rest,
        activity: "working",
        failed: true,
        activeWorkers: 3,
      }),
    ).toEqual({ kind: "working", agents: 3 });
    expect(
      botSlotState({
        ...rest,
        activity: "waiting",
        failed: true,
        activeWorkers: 0,
      }),
    ).toEqual({ kind: "working", agents: 0 });
  });

  it("is failed, else idle", () => {
    expect(botSlotState({ ...rest, failed: true, ownFailed: true })).toEqual({
      kind: "failed",
    });
    // A worker's failure alone is not the Tasks-list row's.
    expect(botSlotState({ ...rest, failed: true, ownFailed: false })).toEqual({
      kind: "idle",
    });
    expect(botSlotState(rest)).toEqual({ kind: "idle" });
  });
});

describe("a bot's archived threads", () => {
  const OLD_BOT = chat("old-bot", { chatKind: "bot", archivedAt: 5 });
  const chats = [
    BOT,
    thread("first", { archivedAt: 10 }),
    thread("latest", { archivedAt: 30 }),
    thread("middle", { archivedAt: 20 }),
    thread("live", {}),
    thread("untitled", { archivedAt: 5, title: "" }),
    OLD_BOT,
    thread("old-first", { threadOf: "old-bot", archivedAt: 7 }),
    thread("old-latest", { threadOf: "old-bot", archivedAt: 9 }),
  ];

  it("lists every archived thread of a live bot, untitled too, most recently archived first, as rows and as ids", () => {
    const found = summarizeTaskBots(inputOf(chats, {})).find(
      (summary) => summary.chat.id === "bot",
    );
    if (found === undefined) throw new Error("no bot");

    expect(found.archivedThreads.map((row) => row.id)).toEqual([
      "latest",
      "middle",
      "first",
      "untitled",
    ]);
    expect(found.archivedThreadIds).toEqual([
      "latest",
      "middle",
      "first",
      "untitled",
    ]);
  });

  it("lists an archived bot's archived threads, most recently archived first, as rows and as ids", () => {
    const [archived] = archivedTaskBots({
      chats,
      uncheckedChatIds: [],
    });

    expect(archived.chat.id).toBe("old-bot");
    expect(archived.threads.map((row) => row.id)).toEqual([
      "old-latest",
      "old-first",
    ]);
    expect(archived.threadIds).toEqual(["old-latest", "old-first"]);
  });

  it("lists every untitled archived bot, with the archived threads it has", () => {
    const archived = archivedTaskBots({
      chats: [
        chat("blank-bot", { chatKind: "bot", archivedAt: 5, title: "" }),
        thread("blank-bot-thread", {
          threadOf: "blank-bot",
          archivedAt: 6,
        }),
        chat("bare-bot", { chatKind: "bot", archivedAt: 5, title: "" }),
      ],
      uncheckedChatIds: [],
    });

    expect(archived.map((entry) => entry.chat.id).sort()).toEqual([
      "bare-bot",
      "blank-bot",
    ]);
    const byId = new Map(archived.map((entry) => [entry.chat.id, entry]));
    expect(byId.get("blank-bot")?.threadIds).toEqual(["blank-bot-thread"]);
    expect(byId.get("bare-bot")?.threadIds).toEqual([]);
  });

  it("offers an archived bot only if it was written in, has a name, or has an archived thread listed under it", () => {
    const archived = archivedTaskBots({
      chats: [
        chat("never-bot", {
          title: "",
          chatKind: "bot",
          archivedAt: 5,
          firstMessageAt: null,
        }),
        chat("named-never-bot", {
          chatKind: "bot",
          archivedAt: 5,
          firstMessageAt: null,
        }),
        chat("never-bot-with-thread", {
          title: "",
          chatKind: "bot",
          archivedAt: 5,
          firstMessageAt: null,
        }),
        thread("its-thread", {
          threadOf: "never-bot-with-thread",
          archivedAt: 6,
        }),
        chat("written-bot", {
          chatKind: "bot",
          archivedAt: 5,
          firstMessageAt: 3,
        }),
        chat("older-host-bot", { chatKind: "bot", archivedAt: 5 }),
      ],
      uncheckedChatIds: [],
    });

    expect(archived.map((entry) => entry.chat.id).sort()).toEqual([
      "named-never-bot",
      "never-bot-with-thread",
      "older-host-bot",
      "written-bot",
    ]);
  });

  it("leaves out an archived unlabelled chat whose parent's kind is unconfirmed, and lists one whose kind is settled", () => {
    const archived = archivedTaskBots({
      chats: [
        chat("top", {}),
        chat("settled", { archivedAt: 5 }),
        chat("pending", {
          parentId: "top",
          parentKind: "unconfirmed",
          archivedAt: 6,
        }),
      ],
      uncheckedChatIds: [],
    });

    expect(archived.map((entry) => entry.chat.id)).toEqual(["settled"]);
  });

  it("leaves out an agent that states a parent bot and a chat the host is still moving", () => {
    const found = summarizeTaskBots(
      inputOf(
        [
          BOT,
          thread("kept", { archivedAt: 10 }),
          chat("typed-agent", {
            chatKind: "agent",
            threadOf: "bot",
            archivedAt: 11,
          }),
          thread("moving", { archivedAt: 12, pendingMove: true }),
        ],
        {},
      ),
    ).find((summary) => summary.chat.id === "bot");

    expect(found?.archivedThreads.map((row) => row.id)).toEqual(["kept"]);
    expect(found?.archivedThreadIds).toEqual(["kept"]);
  });

  it("lists none for a bot with no archived thread", () => {
    const found = summarizeTaskBots(
      inputOf([BOT, thread("live", {})], {}),
    ).find((summary) => summary.chat.id === "bot");

    expect(found?.archivedThreads).toEqual([]);
  });
});
