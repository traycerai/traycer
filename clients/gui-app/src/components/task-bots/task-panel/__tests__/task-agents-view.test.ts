/**
 * The Agents tab's pure model: the picker's counts, what a picked bot and the
 * "Working" switch leave in each group, how deep a row is drawn, and the view
 * updates a fold, a pick and a reveal make.
 */
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_AGENTS_VIEW,
  type TaskAgentsView,
} from "@/stores/task-bots/task-panel-store";
import type { CloudAgentRow } from "../cloud-task-agents";
import {
  agentIsWorking,
  agentsViewRevealing,
  drawnRows,
  layoutAgentsTab,
  MAX_DRAWN_DEPTH,
  pickAgentsBot,
  toggleAgentsGroup,
  type AgentGroup,
} from "../task-agents-view";
import type { TaskAgentRow, TaskBotState } from "../task-bots-model";

const IDLE: TaskBotState = { kind: "idle" };
const WORKING: TaskBotState = { kind: "working", agents: 0 };
const NEEDS_YOU: TaskBotState = {
  kind: "needs-you",
  reason: "approval",
};
const FAILED: TaskBotState = { kind: "failed" };

function agent(id: string, depth: number, state: TaskBotState): TaskAgentRow {
  return {
    depth,
    state,
    chat: {
      id,
      title: id,
      parentId: null,
      threadOf: null,
      chatKind: "agent",
      appearance: undefined,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
      ownedByViewer: true,
      hostId: "host",
      userId: "owner",
      pendingMove: false,
    },
  };
}

function cloudChat(chatId: string): CloudChatSummaryV13 {
  return {
    identity: { taskId: "task", chatId, ownerUserId: "someone" },
    ownerHostId: "other-host",
    createdAt: 1,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: "agent",
  };
}

function cloud(id: string, depth: number): CloudAgentRow {
  return {
    key: id,
    chat: cloudChat(id),
    depth,
    theirs: true,
    unlabelled: false,
  };
}

function group(
  key: string,
  agents: ReadonlyArray<TaskAgentRow>,
  cloudAgents: ReadonlyArray<CloudAgentRow>,
): AgentGroup {
  return { key, label: `Label ${key}`, agents, cloudAgents };
}

function view(overrides: Partial<TaskAgentsView>): TaskAgentsView {
  return { ...DEFAULT_AGENTS_VIEW, ...overrides };
}

/** Three groups: a mixed one, a teammate's with only cloud rows, a small one. */
function sample(): ReadonlyArray<AgentGroup> {
  return [
    group(
      "a",
      [
        agent("a-run", 0, WORKING),
        agent("a-idle", 0, IDLE),
        agent("a-ask", 0, NEEDS_YOU),
        agent("a-fail", 0, FAILED),
      ],
      [cloud("a-cloud", 0)],
    ),
    group("t", [], [cloud("t-1", 0), cloud("t-2", 0)]),
    group("c", [agent("c-idle", 0, IDLE)], []),
  ];
}

function shownIds(groups: ReadonlyArray<AgentGroup>, v: TaskAgentsView) {
  return layoutAgentsTab(groups, v).groups.map((entry) => [
    entry.key,
    [
      ...entry.agents.map(({ row }) => row.chat.id),
      ...entry.cloudAgents.map(({ row }) => row.key),
    ],
  ]);
}

describe("the picker's counts", () => {
  it("counts All bots as every row of every group, cloud rows and teammate groups included", () => {
    const { options } = layoutAgentsTab(sample(), DEFAULT_AGENTS_VIEW);

    expect(options[0]).toEqual({ key: null, label: "All bots", count: 8 });
    expect(options.map((option) => option.key)).toEqual([null, "a", "t", "c"]);
  });

  it("gives each group its full count, also while Working is on", () => {
    const { options } = layoutAgentsTab(sample(), view({ working: true }));

    expect(options.map((option) => option.count)).toEqual([8, 5, 2, 1]);
  });
});

describe("picking a bot", () => {
  it("shows only the picked group", () => {
    const layout = layoutAgentsTab(sample(), view({ bot: "c" }));

    expect(layout.bot).toBe("c");
    expect(layout.groups.map((entry) => entry.key)).toEqual(["c"]);
  });

  it("reads as all bots when the picked group is gone", () => {
    const layout = layoutAgentsTab(sample(), view({ bot: "removed" }));

    expect(layout.bot).toBeNull();
    expect(layout.groups.map((entry) => entry.key)).toEqual(["a", "t", "c"]);
  });
});

describe("Working", () => {
  it("counts working and needs-you agents as working, and idle and failed ones as not", () => {
    expect(agentIsWorking(WORKING)).toBe(true);
    expect(agentIsWorking(NEEDS_YOU)).toBe(true);
    expect(agentIsWorking(IDLE)).toBe(false);
    expect(agentIsWorking(FAILED)).toBe(false);
  });

  it("keeps working and needs-you agents, and drops idle, failed and cloud rows", () => {
    expect(shownIds(sample(), view({ working: true }))).toEqual([
      ["a", ["a-run", "a-ask"]],
    ]);
  });

  it("leaves out a group it empties, and the whole list when none work", () => {
    const none = [
      group("x", [agent("x-idle", 0, IDLE)], [cloud("x-cloud", 0)]),
      group("y", [agent("y-fail", 0, FAILED)], []),
    ];

    expect(shownIds(none, view({ working: true }))).toEqual([]);
    expect(shownIds(none, DEFAULT_AGENTS_VIEW).map(([key]) => key)).toEqual([
      "x",
      "y",
    ]);
  });

  it("makes the group's count the working count", () => {
    const [shown] = layoutAgentsTab(sample(), view({ working: true })).groups;

    expect(shown.count).toBe(2);
    expect(layoutAgentsTab(sample(), DEFAULT_AGENTS_VIEW).groups[0].count).toBe(
      5,
    );
  });

  it("leaves a picked bot with nothing working out of the list", () => {
    expect(shownIds(sample(), view({ working: true, bot: "c" }))).toEqual([]);
  });
});

describe("how deep a row is drawn", () => {
  function depthsOf(
    rows: ReadonlyArray<TaskAgentRow>,
    keep: (row: TaskAgentRow) => boolean,
  ): Array<readonly [string, number]> {
    return drawnRows(rows, keep).map(({ row, depth }) => [row.chat.id, depth]);
  }

  it("draws a row at its own depth while every row is kept", () => {
    const rows = [
      agent("r0", 0, IDLE),
      agent("r1", 1, IDLE),
      agent("r2", 2, IDLE),
      agent("s0", 0, IDLE),
    ];

    expect(depthsOf(rows, () => true)).toEqual([
      ["r0", 0],
      ["r1", 1],
      ["r2", 2],
      ["s0", 0],
    ]);
  });

  it("rebases a working child under an idle parent to depth 0", () => {
    const [shown] = layoutAgentsTab(
      [group("g", [agent("p", 0, IDLE), agent("c", 1, WORKING)], [])],
      view({ working: true }),
    ).groups;

    expect(shown.agents.map(({ row, depth }) => [row.chat.id, depth])).toEqual([
      ["c", 0],
    ]);
  });

  it("hangs a kept row under its nearest kept ancestor only", () => {
    const rows = [
      agent("top", 0, WORKING),
      agent("mid", 1, IDLE),
      agent("leaf", 2, WORKING),
    ];

    expect(depthsOf(rows, (row) => agentIsWorking(row.state))).toEqual([
      ["top", 0],
      ["leaf", 1],
    ]);
  });

  it("draws a depth-6 row at the cap", () => {
    const chain = Array.from({ length: 7 }, (_, level) =>
      agent(`d${String(level)}`, level, IDLE),
    );

    const drawn = depthsOf(chain, () => true);

    expect(MAX_DRAWN_DEPTH).toBe(4);
    expect(drawn.map(([, depth]) => depth)).toEqual([0, 1, 2, 3, 4, 4, 4]);
  });

  it("draws cloud rows ordered depth-first at depths 0, 1, 2, 0", () => {
    const [shown] = layoutAgentsTab(
      [
        group(
          "g",
          [],
          [
            cloud("agent-a", 0),
            cloud("agent-b", 1),
            cloud("agent-d", 2),
            cloud("agent-c", 0),
          ],
        ),
      ],
      view({}),
    ).groups;

    expect(shown.cloudAgents.map(({ row, depth }) => [row.key, depth])).toEqual(
      [
        ["agent-a", 0],
        ["agent-b", 1],
        ["agent-d", 2],
        ["agent-c", 0],
      ],
    );
  });

  it("returns siblings after a deep chain to their own depth", () => {
    const rows = [
      ...Array.from({ length: 7 }, (_, level) =>
        agent(`d${String(level)}`, level, IDLE),
      ),
      agent("back-1", 1, IDLE),
      agent("back-0", 0, IDLE),
    ];

    const drawn = depthsOf(rows, () => true);

    expect(drawn.slice(-2)).toEqual([
      ["back-1", 1],
      ["back-0", 0],
    ]);
  });
});

describe("folding", () => {
  it("toggles a group shut and open again", () => {
    const shut = toggleAgentsGroup(view({ folded: ["b"] }), "a");
    expect(shut.folded).toEqual(["b", "a"]);

    const open = toggleAgentsGroup(shut, "a");
    expect(open.folded).toEqual(["b"]);
  });

  it("marks a folded group closed while keeping its count", () => {
    const [first, second] = layoutAgentsTab(
      sample(),
      view({ folded: ["a"] }),
    ).groups;

    expect(first.open).toBe(false);
    expect(first.count).toBe(5);
    expect(second.open).toBe(true);
  });

  it("opens the picked group and leaves the others' folds", () => {
    const picked = pickAgentsBot(
      view({ bot: null, working: true, folded: ["a", "b", "c"] }),
      "b",
    );

    expect(picked).toEqual({ bot: "b", working: true, folded: ["a", "c"] });
  });

  it("leaves every fold as it was when all bots are picked", () => {
    const picked = pickAgentsBot(view({ bot: "a", folded: ["b"] }), null);

    expect(picked).toEqual({ bot: null, working: false, folded: ["b"] });
  });
});

describe("a reveal widening the view", () => {
  it("is null when the view already shows the agent", () => {
    expect(
      agentsViewRevealing(sample(), view({ bot: "a" }), "a-run"),
    ).toBeNull();
    expect(
      agentsViewRevealing(sample(), view({ working: true }), "a-ask"),
    ).toBeNull();
    expect(
      agentsViewRevealing(sample(), DEFAULT_AGENTS_VIEW, "c-idle"),
    ).toBeNull();
  });

  it("unfolds only when only the fold hides it", () => {
    const widened = agentsViewRevealing(
      sample(),
      view({ bot: "a", working: true, folded: ["a", "c"] }),
      "a-run",
    );

    expect(widened).toEqual({ bot: "a", working: true, folded: ["c"] });
  });

  it("resets the bot only when another bot is picked", () => {
    const widened = agentsViewRevealing(
      sample(),
      view({ bot: "a", working: false, folded: ["c"] }),
      "c-idle",
    );

    expect(widened).toEqual({ bot: null, working: false, folded: [] });
    // A pick whose group is gone is already every bot: nothing to reset.
    expect(
      agentsViewRevealing(sample(), view({ bot: "removed" }), "c-idle"),
    ).toBeNull();
  });

  it("turns Working off only when the agent is not working", () => {
    const idle = agentsViewRevealing(
      sample(),
      view({ working: true, bot: "a" }),
      "a-idle",
    );
    expect(idle).toEqual({ bot: "a", working: false, folded: [] });

    const failed = agentsViewRevealing(
      sample(),
      view({ working: true }),
      "a-fail",
    );
    expect(failed?.working).toBe(false);

    // A working agent hidden by its fold keeps Working on.
    const folded = agentsViewRevealing(
      sample(),
      view({ working: true, folded: ["a"] }),
      "a-run",
    );
    expect(folded).toEqual({ bot: null, working: true, folded: [] });
  });

  it("widens every hiding reason at once", () => {
    const widened = agentsViewRevealing(
      sample(),
      view({ bot: "a", working: true, folded: ["c", "z"] }),
      "c-idle",
    );

    expect(widened).toEqual({ bot: null, working: false, folded: ["z"] });
  });

  it("is null for an unknown id and for a cloud-only row", () => {
    const hiding = view({ bot: "c", working: true, folded: ["a", "t"] });

    expect(agentsViewRevealing(sample(), hiding, "nobody")).toBeNull();
    expect(agentsViewRevealing(sample(), hiding, "a-cloud")).toBeNull();
    expect(agentsViewRevealing(sample(), hiding, "t-1")).toBeNull();
  });
});
