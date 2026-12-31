import { describe, expect, it } from "vitest";
import { response } from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  agentCell,
  agentCountsLine,
  agentListFromUsage,
  costPerDelivery,
  sortAgentRows,
  workingTime,
  type AgentRow,
} from "@/lib/factory-dashboard/dashboard-agents";

function row(agentId: string, overrides: Partial<AgentRow>): AgentRow {
  return {
    agentId,
    kind: "bot",
    workerCount: 0,
    delivered: 2,
    revised: 0,
    openDefects: 0,
    turns: 4,
    tokens: 100,
    costUsd: 6,
    costByDay: null,
    ...overrides,
  };
}

describe("an agent's cost figures", () => {
  it.each([
    { name: "priced", figures: {}, cost: "$6.00*", each: "$3.00*" },
    {
      name: "tokens no price was found for",
      figures: { costUsd: 0 },
      cost: "—",
      each: "—",
    },
    {
      name: "turns that reported no usage",
      figures: { costUsd: 0, tokens: 0 },
      cost: "—",
      each: "—",
    },
    {
      name: "no usage at all",
      figures: { costUsd: 0, tokens: 0, turns: 0 },
      cost: "$0.00*",
      each: "$0.00*",
    },
    {
      name: "nothing delivered",
      figures: { delivered: 0 },
      cost: "$6.00*",
      each: "—",
    },
  ])("read $cost, and $each per delivery, when $name", (entry) => {
    const figures = row("a", entry.figures);

    expect([
      agentCell(figures, "cost").text,
      agentCell(figures, "costPerDelivery").text,
    ]).toEqual([entry.cost, entry.each]);
  });
});

describe("the order of an agents list", () => {
  const rows = [
    row("cheap", { costUsd: 1, turns: 9 }),
    row("unknown", { costUsd: null, tokens: 0, turns: 0 }),
    row("dear", { costUsd: 8, turns: 1 }),
    row("unpriced", { costUsd: 0, turns: 5 }),
  ];
  const order = (
    sortBy: Parameters<typeof sortAgentRows>[1],
    needsYou: readonly string[],
  ) =>
    sortAgentRows(rows, sortBy, new Set(needsYou)).map(
      (entry) => entry.agentId,
    );

  it("puts unknown figures after every known one", () => {
    expect(order("cost", [])).toEqual(["dear", "cheap", "unpriced", "unknown"]);
    expect(order("turns", [])).toEqual([
      "cheap",
      "unpriced",
      "dear",
      "unknown",
    ]);
  });

  it("leads with the agents that need the person under attention alone", () => {
    expect(order("attention", ["cheap"])).toEqual([
      "cheap",
      "dear",
      "unpriced",
      "unknown",
    ]);
    expect(order("cost", ["cheap"])[0]).toBe("dear");
  });
});

describe("the list a computer without work figures draws", () => {
  const tokens = {
    uncachedInputTokens: 60,
    cacheReadInputTokens: 30,
    cacheCreationTokens: 0,
    outputTokens: 10,
  };
  const bucket = {
    epicId: "epic-1",
    factCount: 1,
    tokens,
    knownCacheSavingsUsd: 0,
    knownReasoningTokens: 0,
  };
  const chatBuckets: UsageSummaryResponse["summary"]["chatBuckets"] = [
    {
      ...bucket,
      chatId: "thread",
      knownCostUsd: 2,
      costProvenance: "providerReported",
      lineage: { kind: "thread", botChatId: "bot", workerCount: 2 },
    },
    {
      ...bucket,
      chatId: "unpriced",
      knownCostUsd: 0,
      costProvenance: "unpriced",
    },
  ];

  it("holds each chat's turns, tokens and cost, and no work figure", () => {
    const base = response({ servedBy: "cloud", hostBuckets: [] });
    const list = agentListFromUsage({
      ...base,
      summary: { ...base.summary, chatBuckets: [...chatBuckets] },
    });

    expect(
      list.rows.map((entry) => [
        entry.agentId,
        entry.kind,
        entry.workerCount,
        entry.tokens,
        entry.costUsd,
        entry.delivered,
        entry.turns,
      ]),
    ).toEqual([
      ["thread", "thread", 2, 100, 2, null, 1],
      ["unpriced", null, 0, 100, null, null, 1],
    ]);
  });
});

it("counts in one line what the row has, keeping a zero only for deliveries", () => {
  expect(
    agentCountsLine(
      row("a", { delivered: 0, revised: 0, openDefects: 1, turns: 1 }),
      [
        "delivered",
        "revised",
        "openDefects",
        "turns",
        "costByDay",
        "cost",
        "costPerDelivery",
      ],
    ),
  ).toBe("0 delivered, 1 open defect, 1 turn");
});

describe("figures that are not known", () => {
  it("sort last under a figure and under who needs the person", () => {
    const rows = [
      row("unknown", { costUsd: null, delivered: 1 }),
      row("cheap", { costUsd: 1, delivered: 5 }),
      row("free", { costUsd: 0, tokens: 0, turns: 0, delivered: 2 }),
      row("waiting", { costUsd: 0.5, delivered: 0 }),
      row("dear", { costUsd: 9, delivered: 3 }),
    ];
    const order = (sortBy: "attention" | "delivered") =>
      sortAgentRows(rows, sortBy, new Set(["waiting"])).map(
        (entry) => entry.agentId,
      );

    expect(order("attention")).toEqual([
      "waiting",
      "dear",
      "cheap",
      "free",
      "unknown",
    ]);
    expect(order("delivered")).toEqual([
      "cheap",
      "dear",
      "free",
      "unknown",
      "waiting",
    ]);
  });

  it.each([
    { costUsd: 9, delivered: 3, each: 3 },
    { costUsd: 9, delivered: 0, each: null },
    { costUsd: null, delivered: 3, each: null },
  ])(
    "make $costUsd over $delivered deliveries $each each",
    ({ costUsd, delivered, each }) => {
      expect(costPerDelivery(row("a", { costUsd, delivered }))).toBe(each);
    },
  );

  it("read as a dash, spoken in words, and never as $0", () => {
    expect(agentCell(row("a", { costUsd: null }), "cost")).toMatchObject({
      text: "—",
      quiet: true,
      spoken: "No cost to show for this period",
    });
  });
});

describe("how long an agent has worked", () => {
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
