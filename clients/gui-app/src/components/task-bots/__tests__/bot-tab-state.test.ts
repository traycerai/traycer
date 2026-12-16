import { describe, expect, it } from "vitest";
import { botTabMark, botTabStates } from "../bot-tab-state";
import type {
  TaskBotState,
  TaskBotSummary,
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
): TaskBotSummary {
  return {
    chat: {
      id,
      hostId,
      title: id,
      parentId: null,
      threadOf: null,
      chatKind: "bot",
      appearance: undefined,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
      ownedByViewer: true,
      userId: "viewer",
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
  it("keys marked bots by chat id with their row host, omitting unmarked bots", () => {
    expect([
      ...botTabStates([
        summary("working", "host-a", state({ activity: "working" })),
        summary("quiet", "host-b", state({})),
        summary("hostless", null, state({ needsYou: "reply" })),
      ]),
    ]).toEqual([
      ["working", { mark: "working", hostId: "host-a" }],
      ["hostless", { mark: "reply", hostId: null }],
    ]);
  });
});
