import { describe, expect, it } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { withSandboxDisplayState } from "@/hooks/sandboxes/sandbox-press-labels";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  chatAgentSandboxCounts,
  chatAgentSandboxes,
  chatAgentSandboxStateCounts,
  chatAgentSandboxSummary,
} from "@/lib/sandboxes/chat-agent-sandboxes";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";

/** A row this chat's agent created, unless an override says otherwise. */
function own(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    createdByAgentId: CHAT_ID,
    createdByTaskId: EPIC_ID,
    ...overrides,
  });
}

function listedIds(
  sandboxes: ReadonlyArray<SandboxSummary>,
): ReadonlyArray<string> {
  return chatAgentSandboxes({ sandboxes }, EPIC_ID, CHAT_ID).map(
    (sandbox) => sandbox.id,
  );
}

describe("chatAgentSandboxes", () => {
  it("keeps this chat's agent's sandbox and drops another agent's", () => {
    expect(
      listedIds([
        own({ id: "mine" }),
        own({ id: "theirs", createdByAgentId: "chat-2" }),
      ]),
    ).toEqual(["mine"]);
  });

  it("drops a row that names another task, or none", () => {
    expect(
      listedIds([
        own({ id: "here" }),
        own({ id: "elsewhere", createdByTaskId: "epic-2" }),
        own({ id: "unnamed", createdByTaskId: null }),
      ]),
    ).toEqual(["here"]);
  });

  it("drops a destroyed row and keeps a failed one and a kept one", () => {
    expect(
      listedIds([
        own({ id: "a-destroyed", state: "destroyed" }),
        own({ id: "b-failed", state: "failed" }),
        own({ id: "c-kept", burst: false }),
      ]),
    ).toEqual(["b-failed", "c-kept"]);
  });

  it("lists the oldest first", () => {
    expect(
      listedIds([
        own({ id: "newer", createdAt: 2_000 }),
        own({ id: "older", createdAt: 1_000 }),
      ]),
    ).toEqual(["older", "newer"]);
  });

  it.each([
    { answer: "unanswered", list: undefined },
    { answer: "unreadable", list: null },
  ])("has no rows while the list is $answer", ({ list }) => {
    expect(chatAgentSandboxes(list, EPIC_ID, CHAT_ID)).toEqual([]);
  });
});

describe("chatAgentSandboxCounts", () => {
  it("counts awake and between-states rows apart, and a resting one as neither", () => {
    expect(
      chatAgentSandboxCounts([
        own({ state: "awake" }),
        own({ state: "resuming" }),
        own({ state: "creating" }),
        own({ state: "suspended" }),
      ]),
    ).toEqual({ total: 4, awake: 1, moving: 2 });
  });
});

describe("chatAgentSandboxStateCounts", () => {
  it("counts each state once, awake first and the rest in state order", () => {
    expect(
      chatAgentSandboxStateCounts([
        own({ state: "failed" }),
        own({ state: "suspended" }),
        own({ state: "awake" }),
        own({ state: "creating" }),
        own({ state: "awake" }),
      ]),
    ).toEqual([
      { pill: { word: "Awake", tone: "success", dot: "solid" }, count: 2 },
      { pill: { word: "Creating", tone: "info", dot: "pulse" }, count: 1 },
      { pill: { word: "Suspended", tone: "muted", dot: "ring" }, count: 1 },
      { pill: { word: "Failed", tone: "destructive", dot: "solid" }, count: 1 },
    ]);
  });
});

describe("chatAgentSandboxStateCounts under a press", () => {
  it("orders groups by the displayed state, not the server state", () => {
    const [first, second] = [own({ state: "awake" }), own({ state: "awake" })];
    expect(
      chatAgentSandboxStateCounts([
        withSandboxDisplayState(first, first.state, "suspend"),
        second,
      ]).map(({ pill }) => pill.word),
    ).toEqual(["Awake", "Suspending"]);
  });
});

describe("chatAgentSandboxSummary", () => {
  it.each([
    { total: 1, awake: 0, words: "1 sandbox" },
    { total: 2, awake: 1, words: "2 sandboxes, 1 awake" },
    { total: 2, awake: 0, words: "2 sandboxes" },
  ])("says $words", ({ total, awake, words }) => {
    expect(chatAgentSandboxSummary({ total, awake, moving: 0 })).toBe(words);
  });
});
