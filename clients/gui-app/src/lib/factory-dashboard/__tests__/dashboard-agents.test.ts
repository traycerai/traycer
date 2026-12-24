import { describe, expect, it } from "vitest";
import {
  agentCell,
  agentListFromUsage,
  costPerDelivery,
  sortAgentRows,
  workingTime,
  type AgentRow,
} from "@/lib/factory-dashboard/dashboard-agents";
import { usageAnswer } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";

function agent(agentId: string, figures: Partial<AgentRow>): AgentRow {
  return {
    agentId,
    kind: "bot",
    workerCount: 0,
    delivered: 0,
    revised: 0,
    openDefects: 0,
    turns: 0,
    tokens: 0,
    costUsd: 0,
    costByDay: [],
    ...figures,
  };
}

describe("sortAgentRows", () => {
  const rows = [
    agent("unknown", { costUsd: null, delivered: 1 }),
    agent("cheap", { costUsd: 1, delivered: 5 }),
    agent("free", { costUsd: 0, delivered: 2 }),
    agent("waiting", { costUsd: 0.5, delivered: 0 }),
    agent("dear", { costUsd: 9, delivered: 3 }),
  ];
  const ids = (sorted: readonly AgentRow[]) => sorted.map((row) => row.agentId);

  it("leads with who needs the person, then goes by cost, unknown last", () => {
    expect(ids(sortAgentRows(rows, "attention", new Set(["waiting"])))).toEqual(
      ["waiting", "dear", "cheap", "free", "unknown"],
    );
  });

  it("goes by the asked column alone otherwise", () => {
    expect(ids(sortAgentRows(rows, "delivered", new Set(["waiting"])))).toEqual(
      ["cheap", "dear", "free", "unknown", "waiting"],
    );
  });
});

describe("costPerDelivery", () => {
  it.each([
    { costUsd: 9, delivered: 3, each: 3 },
    { costUsd: 9, delivered: 0, each: null },
    { costUsd: null, delivered: 3, each: null },
  ])(
    "is $each for $costUsd over $delivered deliveries",
    ({ costUsd, delivered, each }) => {
      expect(costPerDelivery(agent("a", { costUsd, delivered }))).toBe(each);
    },
  );
});

describe("an unknown figure", () => {
  it("reads as a dash, spoken in words, and never as $0", () => {
    expect(agentCell(agent("a", { costUsd: null }), "cost")).toEqual({
      text: "—",
      quiet: true,
      spoken: "No cost to show for this period",
    });
  });

  it("is what usage with no price is, on a computer with usage alone", () => {
    const answer = usageAnswer({
      window: "epic",
      windowDays: 7,
      epicId: "epic-dashboard",
      timezone: "UTC",
      owner: null,
    });
    const [first, second] = answer.summary.chatBuckets;

    const list = agentListFromUsage({
      ...answer,
      summary: {
        ...answer.summary,
        chatBuckets: [
          { ...first, costProvenance: "unpriced", knownCostUsd: 0 },
          { ...second, costProvenance: "providerReported", knownCostUsd: 0 },
        ],
      },
    });

    expect(list.rows.map((row) => row.costUsd)).toEqual([null, 0]);
  });
});

describe("workingTime", () => {
  const MINUTE = 60_000;

  it.each([
    { ms: MINUTE - 1, words: null },
    { ms: 12 * MINUTE, words: "12 min" },
    { ms: 60 * MINUTE, words: "1 h" },
    { ms: 47 * 60 * MINUTE, words: "47 h" },
    { ms: 48 * 60 * MINUTE, words: "2 days" },
  ])("says $words after $ms ms", ({ ms, words }) => {
    expect(workingTime(ms)).toBe(words);
  });
});
