import { describe, expect, it } from "vitest";
import {
  botTabMark,
  botTabStates,
  sameBotTabState,
  sameThreadTabState,
  threadTabStates,
} from "../bot-tab-state";
import type {
  TaskBotState,
  TaskBotSummary,
  TaskThreadSummary,
} from "../task-panel/task-bots-model";

const state = (overrides: Partial<TaskBotState>): TaskBotState => ({
  activity: "idle",
  needsYou: null,
  failed: false,
  ownFailed: false,
  activeWorkers: 0,
  ...overrides,
});

describe("botTabMark", () => {
  it.each([
    [
      "failed outranks needs you and working",
      state({ failed: true, needsYou: "reply", activity: "working" }),
      "failed",
    ],
    [
      "reply outranks working",
      state({ needsYou: "reply", activity: "working" }),
      "reply",
    ],
    ["approval", state({ needsYou: "approval" }), "approval"],
    ["secret maps to approval", state({ needsYou: "secret" }), "approval"],
    ["working", state({ activity: "working" }), "working"],
    ["waiting", state({ activity: "waiting" }), null],
    ["idle", state({}), null],
  ] as const)("%s", (_name, input, expected) => {
    expect(botTabMark(input)).toBe(expected);
  });
});

function summary(
  id: string,
  hostId: string | null,
  botState: TaskBotState,
  ownerUserId: string | null,
): TaskBotSummary {
  return {
    chat: {
      id,
      hostId,
      title: id,
      parentId: null,
      parentKind: "none",
      threadOf: null,
      chatKind: "bot",
      appearance: undefined,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
      ownedByViewer: true,
      userId: ownerUserId,
      starterUserId: null,
      pendingMove: false,
    },
    state: botState,
    threads: [],
    archivedThreadIds: [],
    failedHostIds: [],
    archivedThreads: [],
  };
}

describe("botTabStates", () => {
  it("keys marked bots by chat id with their row host and owner, omitting unmarked bots", () => {
    expect([
      ...botTabStates([
        summary("working", "host-a", state({ activity: "working" }), "owner-a"),
        summary("quiet", "host-b", state({}), "owner-b"),
        summary("hostless", null, state({ needsYou: "reply" }), null),
      ]),
    ]).toEqual([
      [
        "working",
        { mark: "working", hostId: "host-a", ownerUserId: "owner-a" },
      ],
      ["hostless", { mark: "reply", hostId: null, ownerUserId: null }],
    ]);
  });
});

describe("sameBotTabState", () => {
  it("treats a different owner as a changed bot tab state", () => {
    expect(
      sameBotTabState(
        { mark: "working", hostId: "host-a", ownerUserId: "owner-a" },
        { mark: "working", hostId: "host-a", ownerUserId: "owner-b" },
      ),
    ).toBe(false);
  });
});

function threadSummary(
  id: string,
  hostId: string | null,
  ownerUserId: string | null,
  overrides: Partial<
    Pick<
      TaskThreadSummary,
      | "activity"
      | "workerActivity"
      | "needsYou"
      | "failed"
      | "workerFailedHostIds"
    >
  >,
): TaskThreadSummary {
  return {
    chat: {
      id,
      hostId,
      title: id,
      parentId: null,
      parentKind: "none",
      threadOf: "bot",
      chatKind: "thread",
      appearance: undefined,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
      ownedByViewer: true,
      userId: ownerUserId,
      starterUserId: null,
      pendingMove: false,
    },
    botId: "bot",
    activity: "idle",
    workerActivity: "idle",
    needsYou: null,
    failed: false,
    workerFailedHostIds: [],
    failedHostIds: [],
    ...overrides,
  };
}

describe("threadTabStates", () => {
  it("keys threads with child-worker activity, prompts or child-worker failures, omitting threads with only their own activity or failure", () => {
    const bot: TaskBotSummary = {
      ...summary("bot", "host-a", state({}), "owner-a"),
      threads: [
        threadSummary("idle", "host-a", "owner-a", {}),
        threadSummary("own-only", "host-a", "owner-a", {
          activity: "working",
          workerActivity: "idle",
          failed: true,
          workerFailedHostIds: [],
        }),
        threadSummary("working", "host-a", "owner-a", {
          activity: "working",
          workerActivity: "working",
        }),
        threadSummary("waiting", "host-a", "owner-a", {
          activity: "waiting",
          workerActivity: "waiting",
        }),
        threadSummary("failed", "host-b", "owner-b", {
          failed: true,
          workerFailedHostIds: ["host-b"],
          needsYou: "approval",
        }),
      ],
    };
    expect([...threadTabStates([bot])]).toEqual([
      [
        "working",
        {
          activity: "working",
          needsYou: null,
          workerFailedHostIds: [],
          hostId: "host-a",
          ownerUserId: "owner-a",
        },
      ],
      [
        "waiting",
        {
          activity: "waiting",
          needsYou: null,
          workerFailedHostIds: [],
          hostId: "host-a",
          ownerUserId: "owner-a",
        },
      ],
      [
        "failed",
        {
          activity: "idle",
          needsYou: "approval",
          workerFailedHostIds: ["host-b"],
          hostId: "host-b",
          ownerUserId: "owner-b",
        },
      ],
    ]);
  });
});

describe("sameThreadTabState", () => {
  it("treats any state, failed-host or owner difference as changed", () => {
    const base = {
      activity: "working" as const,
      needsYou: null,
      workerFailedHostIds: ["host-a"],
      hostId: "host-a",
      ownerUserId: "owner-a",
    };
    expect(
      sameThreadTabState(base, { ...base, workerFailedHostIds: ["host-a"] }),
    ).toBe(true);
    expect(
      sameThreadTabState(base, { ...base, workerFailedHostIds: ["host-b"] }),
    ).toBe(false);
    expect(sameThreadTabState(base, { ...base, ownerUserId: "owner-b" })).toBe(
      false,
    );
  });
});
