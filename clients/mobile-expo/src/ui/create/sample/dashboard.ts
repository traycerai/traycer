import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  FACTORY_DASHBOARD_TABS_MAX,
  FACTORY_DASHBOARD_WIDGETS_MAX,
  FACTORY_TRAFFIC_ORIGINS,
  type FactoryCustomMetricDefinition,
  type FactoryDashboardEdit,
  type FactoryDashboardPreview,
  type FactoryDashboardRefusal,
  type FactoryDashboardRequest,
  type FactoryDashboardTab,
  type FactoryDashboardV2,
  type FactoryDashboardVersions,
  type FactoryMessageOrigin,
  type FactoryMetric,
  type FactoryMetricQuery,
  type FactoryMetricResult,
  type FactoryWidgetV2,
  type FactoryWorkItemKind,
  type FactoryWorkItemState,
  type FactoryWorkLabel,
  type HostFactoryDashboardWriteResponse,
  type WorkAgentRow,
  type WorkItemHistoryEntryV11,
  type WorkItemQuality,
  type WorkItemRef,
  type WorkItemReport,
  type WorkItemStatus,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { refuse, type SampleAnswers } from "../../../live/sample/host/answers";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How far back the figures go. */
const HISTORY_DAYS = 35;

/** The sample's factory, and its chats. */
const FACTORY = "factory";
const REVIEW = "factory";
const FIXER = "factory-fixer";
const TRIAGE = "factory-triage";
const TESTS = "factory-tests";

interface Agent {
  readonly chatId: string;
  readonly kind: "bot" | "thread" | "worker";
  /** The bot or thread whose figures this chat's work counts in. */
  readonly row: string;
  readonly harnessId: string;
  readonly model: string;
  /** Turns on an ordinary day. */
  readonly pace: number;
}

const AGENTS: readonly Agent[] = [
  agent(REVIEW, "bot", REVIEW, "claude", "claude-sonnet-4-5", 9),
  agent(FIXER, "bot", FIXER, "codex", "gpt-5-codex", 6),
  agent(TRIAGE, "thread", TRIAGE, "claude", "claude-haiku-4-5", 4),
  agent(TESTS, "worker", REVIEW, "codex", "gpt-5-codex", 5),
];

function agent(
  chatId: string,
  kind: Agent["kind"],
  row: string,
  harnessId: string,
  model: string,
  pace: number,
): Agent {
  return { chatId, kind, row, harnessId, model, pace };
}

interface Turns {
  readonly ago: number;
  readonly agent: Agent;
  readonly turns: number;
  readonly uncachedInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  /** Millionths of a dollar, so sums are exact. */
  readonly cost: number;
}

/** The same numbers every time, spread enough that charts have a shape. */
function spread(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/** Every day of every chat that ran; weekends are quiet. */
function usageFacts(now: number): readonly Turns[] {
  return Array.from({ length: HISTORY_DAYS }, (_, ago) => ago).flatMap(
    (ago) => {
      const weekday = new Date(now - ago * DAY).getDay();
      const busy = weekday === 0 || weekday === 6 ? 0.25 : 1;
      return AGENTS.flatMap((one, index) => {
        const seed = ago * 7 + index + 1;
        const turns = Math.round(one.pace * busy * (0.4 + spread(seed) * 1.2));
        if (turns === 0) return [];
        return [
          {
            ago,
            agent: one,
            turns,
            uncachedInputTokens: turns * 2_100,
            cacheReadInputTokens: turns * 18_400,
            cacheCreationTokens: turns * 900,
            outputTokens: turns * 760,
            cost: turns * (one.harnessId === "claude" ? 41_000 : 33_000),
          },
        ];
      });
    },
  );
}

const tokensOf = (fact: Turns) =>
  fact.uncachedInputTokens +
  fact.cacheReadInputTokens +
  fact.cacheCreationTokens +
  fact.outputTokens;

interface Messages {
  readonly ago: number;
  readonly origin: FactoryMessageOrigin;
  readonly count: number;
}

const ORIGINS: readonly (readonly [FactoryMessageOrigin, number])[] = [
  ["human", 5],
  ["monitor", 3],
  ["a2a_internal", 4],
  ["worker_parent", 6],
];

const MESSAGES: readonly Messages[] = Array.from(
  { length: HISTORY_DAYS },
  (_, ago) => ago,
).flatMap((ago) =>
  ORIGINS.flatMap(([origin, pace], index) => {
    const count = Math.round(pace * spread(ago * 11 + index + 3) * 1.6);
    return count === 0 ? [] : [{ ago, origin, count }];
  }),
);

interface ReportPlan {
  readonly state: WorkItemReport["state"];
  readonly ago: number;
  readonly reason: string;
  readonly by: string | null;
}

interface ItemPlan {
  readonly id: string;
  readonly kind: FactoryWorkItemKind;
  readonly title: string;
  readonly by: string;
  readonly labels: readonly FactoryWorkLabel[];
  readonly createdAgo: number;
  /** Null while it is a draft. */
  readonly deliveredAgo: number | null;
  /** Days ago it was changed again after delivery, oldest first. */
  readonly revisedAgo: readonly number[];
  readonly reports: readonly ReportPlan[];
  readonly recalledAgo: number | null;
  readonly result: WorkItemRef | null;
}

const area = (value: string): FactoryWorkLabel => ({ key: "area", value });
const pull = (value: string): FactoryWorkLabel => ({
  key: "github.pr",
  value,
});
const prUrl = (number: number): WorkItemRef => ({
  type: "url",
  url: `https://example.com/sample/storefront/pull/${String(number)}`,
});

function item(
  plan: Pick<ItemPlan, "id" | "kind" | "title" | "by" | "createdAgo"> &
    Partial<ItemPlan>,
): ItemPlan {
  return {
    labels: [],
    deliveredAgo: plan.createdAgo,
    revisedAgo: [],
    reports: [],
    recalledAgo: null,
    result: null,
    ...plan,
  };
}

const ITEMS: readonly ItemPlan[] = [
  item({
    id: "w1",
    kind: "review",
    title: "Review the saved-address change",
    by: REVIEW,
    createdAgo: 0,
    labels: [area("checkout"), pull("sample/storefront#214")],
    result: prUrl(214),
  }),
  item({
    id: "w2",
    kind: "pull_request",
    title: "Keep the pay button above the keyboard",
    by: FIXER,
    createdAgo: 2,
    deliveredAgo: 1,
    revisedAgo: [0],
    labels: [area("checkout"), pull("sample/storefront#215")],
    result: prUrl(215),
  }),
  item({
    id: "w3",
    kind: "answer",
    title: "Why does the cart total jump?",
    by: TRIAGE,
    createdAgo: 2,
    labels: [area("cart")],
  }),
  item({
    id: "w4",
    kind: "review",
    title: "Review the search filters",
    by: REVIEW,
    createdAgo: 3,
    reports: [
      {
        state: "confirmed_open",
        ago: 1,
        reason: "The price filter was not checked with an empty result.",
        by: null,
      },
    ],
    labels: [area("search"), pull("sample/storefront#209")],
    result: prUrl(209),
  }),
  item({
    id: "w5",
    kind: "artifact",
    title: "Checklist for checkout reviews",
    by: REVIEW,
    createdAgo: 8,
    deliveredAgo: 5,
    revisedAgo: [4, 2],
    labels: [area("checkout")],
    result: { type: "artifact", path: "checkout-review-checklist" },
  }),
  item({
    id: "w6",
    kind: "pull_request",
    title: "Round discounts the same way everywhere",
    by: FIXER,
    createdAgo: 9,
    deliveredAgo: 8,
    revisedAgo: [6],
    reports: [
      {
        state: "resolved",
        ago: 7,
        reason: "A two-item cart still showed a cent too much.",
        by: TRIAGE,
      },
    ],
    labels: [area("cart"), pull("sample/storefront#197")],
    result: prUrl(197),
  }),
  item({
    id: "w7",
    kind: "review",
    title: "Review the holiday banner",
    by: REVIEW,
    createdAgo: 9,
    reports: [
      {
        state: "pending",
        ago: 0,
        reason: "The banner hides the menu button on a small phone.",
        by: null,
      },
    ],
    labels: [area("home")],
  }),
  item({
    id: "w8",
    kind: "other",
    title: "Tidy up stale branches",
    by: TRIAGE,
    createdAgo: 12,
    recalledAgo: 11,
  }),
  item({
    id: "w9",
    kind: "answer",
    title: "Which tests cover refunds?",
    by: TRIAGE,
    createdAgo: 13,
    labels: [area("payments")],
  }),
  item({
    id: "w10",
    kind: "pull_request",
    title: "Retry a failed refund once",
    by: FIXER,
    createdAgo: 18,
    deliveredAgo: 16,
    reports: [
      {
        state: "dismissed",
        ago: 15,
        reason: "The second try looked unnecessary.",
        by: REVIEW,
      },
    ],
    labels: [area("payments"), pull("sample/payments-api#88")],
    result: prUrl(88),
  }),
  item({
    id: "w11",
    kind: "review",
    title: "Review the refund webhooks",
    by: REVIEW,
    createdAgo: 22,
    revisedAgo: [21],
    labels: [area("payments")],
  }),
  item({
    id: "w12",
    kind: "artifact",
    title: "Notes on slow product pages",
    by: REVIEW,
    createdAgo: 29,
    labels: [area("search")],
    result: { type: "artifact", path: "slow-product-pages" },
  }),
  item({
    id: "w13",
    kind: "pull_request",
    title: "Draft: cache the product list",
    by: FIXER,
    createdAgo: 1,
    deliveredAgo: null,
    labels: [area("search")],
  }),
];

const rowOf = (chatId: string): string =>
  AGENTS.find((one) => one.chatId === chatId)?.row ?? chatId;

/** One item as of `now`, with its history oldest first. */
function workItem(plan: ItemPlan, now: number) {
  const at = (ago: number, minutes: number) =>
    now - ago * DAY - (90 - minutes) * MINUTE;
  const producer = AGENTS.find((one) => one.chatId === plan.by) ?? AGENTS[0];
  const history: WorkItemHistoryEntryV11[] = [];
  let status: WorkItemStatus = "draft";
  const record = (
    transition: WorkItemHistoryEntryV11["transition"],
    occurredAt: number,
    actor: string | null,
    ref: WorkItemRef | null,
  ) => {
    history.push({
      version: history.length,
      transition,
      actorKind:
        actor === null
          ? "person"
          : (AGENTS.find((one) => one.chatId === actor)?.kind ?? "bot"),
      actorEpicId: FACTORY,
      actorAgentId: actor,
      statusAfter: status,
      occurredAt,
      iterationCounted: transition === "iterate",
      ref,
    });
  };
  record("register", at(plan.createdAgo, 0), plan.by, null);
  if (plan.deliveredAgo !== null) {
    status = "delivered";
    record("deliver", at(plan.deliveredAgo, 20), plan.by, plan.result);
  }
  for (const ago of plan.revisedAgo)
    record("iterate", at(ago, 40), plan.by, plan.result);
  const reports: WorkItemReport[] = plan.reports.map((report, index) => {
    const reportedAt = at(report.ago, 50);
    record("report", reportedAt, report.by, null);
    const confirmed =
      report.state === "confirmed_open" || report.state === "resolved";
    if (confirmed) record("confirm", reportedAt + MINUTE, null, null);
    if (report.state === "resolved")
      record("resolve", reportedAt + HOUR, plan.by, plan.result);
    if (report.state === "dismissed")
      record("dismiss", reportedAt + HOUR, null, null);
    return {
      reportId: `${plan.id}-r${String(index + 1)}`,
      state: report.state,
      reason: report.reason,
      reporter: {
        epicId: FACTORY,
        agentId: report.by,
        kind:
          report.by === null
            ? "person"
            : (AGENTS.find((one) => one.chatId === report.by)?.kind ?? "bot"),
      },
      reportedAt,
      confirmedAt: confirmed ? reportedAt + MINUTE : null,
      resolvedAt: report.state === "resolved" ? reportedAt + HOUR : null,
      ref: report.state === "resolved" ? plan.result : null,
    };
  });
  if (plan.recalledAgo !== null) {
    status = "recalled";
    record("recall", at(plan.recalledAgo, 60), null, null);
  }
  history.sort((a, b) => a.occurredAt - b.occurredAt);
  const count = (state: WorkItemReport["state"]) =>
    reports.filter((report) => report.state === state).length;
  const counts = {
    pending: count("pending"),
    confirmedOpen: count("confirmed_open"),
    resolved: count("resolved"),
    dismissed: count("dismissed"),
  };
  const quality: WorkItemQuality =
    counts.confirmedOpen > 0
      ? "confirmed_open"
      : counts.pending > 0
        ? "reported"
        : counts.resolved > 0
          ? "resolved"
          : counts.dismissed > 0
            ? "dismissed"
            : "none";
  const summary: WorkItemSummary = {
    itemId: plan.id,
    version: history.length,
    kind: plan.kind,
    title: plan.title,
    purpose: null,
    producer: {
      epicId: FACTORY,
      botId: producer.row,
      agentId: producer.chatId,
      agentKind: producer.kind,
    },
    status,
    labels: [...plan.labels],
    result: plan.result,
    createdAt: history[0].occurredAt,
    updatedAt: history[history.length - 1].occurredAt,
    firstDeliveredAt:
      plan.deliveredAgo === null ? null : at(plan.deliveredAgo, 20),
    iterationCount: plan.revisedAgo.length,
    reports: counts,
    quality,
  };
  return { plan, summary, history, reports };
}

interface Filter {
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
}

function matches(plan: ItemPlan, { kinds, labels }: Filter): boolean {
  return (
    (kinds === null || kinds.includes(plan.kind)) &&
    (labels === null ||
      labels.some((wanted) =>
        plan.labels.some(
          (label) => label.key === wanted.key && label.value === wanted.value,
        ),
      ))
  );
}

const openDefect = (plan: ItemPlan) =>
  plan.reports.some((report) => report.state === "confirmed_open");
const hasDefect = (plan: ItemPlan) =>
  plan.reports.some(
    (report) =>
      report.state === "confirmed_open" || report.state === "resolved",
  );
const fixedDefect = (plan: ItemPlan) => hasDefect(plan) && !openDefect(plan);

function inState(plan: ItemPlan, state: FactoryWorkItemState): boolean {
  switch (state) {
    case "revised":
      return plan.revisedAgo.length > 0;
    case "open_defect":
      return openDefect(plan);
    case "fixed_defect":
      return fixedDefect(plan);
  }
}

/** One thing counted, on the day it happened. */
interface Count {
  readonly ago: number;
  readonly group: string | null;
  readonly count: number;
}

/** What a metric counts in the factory's own records. */
function counted(
  metric: FactoryMetric,
  query: FactoryMetricQuery,
  facts: readonly Turns[],
): readonly Count[] {
  const { filters, groupBy } = query;
  const delivered = ITEMS.flatMap((plan) =>
    plan.deliveredAgo !== null && matches(plan, filters)
      ? [{ plan, ago: plan.deliveredAgo }]
      : [],
  );
  const of = (plan: ItemPlan, ago: number, count: number): Count => ({
    ago,
    group: groupBy === "kind" ? plan.kind : null,
    count,
  });
  switch (metric) {
    case "messages.received":
      return MESSAGES.filter(
        ({ origin }) =>
          FACTORY_TRAFFIC_ORIGINS[filters.traffic].includes(origin) &&
          (filters.origins === null || filters.origins.includes(origin)),
      ).map(({ ago, origin, count }) => ({
        ago,
        group: groupBy === "origin" ? origin : null,
        count,
      }));
    case "work.firstDeliveries":
      return delivered.map(({ plan, ago }) => of(plan, ago, 1));
    case "work.iterations":
      return ITEMS.filter((plan) => matches(plan, filters)).flatMap((plan) =>
        plan.revisedAgo.map((ago) => of(plan, ago, 1)),
      );
    case "work.iteratedItems":
      return delivered
        .filter(({ plan }) => plan.revisedAgo.length > 0)
        .map(({ plan, ago }) => of(plan, ago, 1));
    case "work.defectRate":
      return delivered
        .filter(({ plan }) => hasDefect(plan))
        .map(({ plan, ago }) => of(plan, ago, 1));
    case "work.openDefects":
      return delivered
        .filter(({ plan }) => openDefect(plan))
        .map(({ plan, ago }) => of(plan, ago, 1));
    case "usage.cost":
    case "usage.tokens":
    case "usage.turns":
      return facts.map((fact) => ({
        ago: fact.ago,
        group: null,
        count:
          metric === "usage.cost"
            ? fact.cost
            : metric === "usage.turns"
              ? fact.turns
              : tokensOf(fact),
      }));
  }
}

function answerQuery(
  query: FactoryMetricQuery,
  facts: readonly Turns[],
  days: readonly string[],
): FactoryMetricResult {
  const over =
    query.metric === "work.defectRate" ? "work.firstDeliveries" : query.per;
  const cells = new Map<
    string,
    { day: string | null; group: string | null; count: number; over: number }
  >();
  const total = { count: 0, over: 0 };
  const add = (entry: Count, side: "count" | "over") => {
    if (entry.ago >= days.length) return;
    const day =
      query.bucket === "day" ? days[days.length - 1 - entry.ago] : null;
    const key = `${day ?? ""}/${entry.group ?? ""}`;
    const cell = cells.get(key) ?? {
      day,
      group: entry.group,
      count: 0,
      over: 0,
    };
    cell[side] += entry.count;
    total[side] += entry.count;
    cells.set(key, cell);
  };
  for (const entry of counted(query.metric, query, facts)) add(entry, "count");
  if (over !== null)
    for (const entry of counted(over, query, facts)) add(entry, "over");
  return {
    queryId: query.queryId,
    status: "ok",
    rows: [...cells.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, cell]) => ({
        day: cell.day,
        group: cell.group,
        count: cell.count,
        denominator: over === null ? null : cell.over,
      })),
    total: {
      count: total.count,
      denominator: over === null ? null : total.over,
    },
    freshness: { ingestedThroughAt: Date.now(), lagging: false },
    captureFromAt: null,
    turnsWithoutCost:
      query.metric === "usage.cost" || query.per === "usage.cost" ? 0 : null,
  };
}

function windowOf(timezone: string, windowDays: number) {
  const endAtExclusive = Date.now() + 1;
  return {
    timezone,
    windowDays,
    startAtInclusive: endAtExclusive - windowDays * DAY,
    endAtExclusive,
  };
}

const dayKeys = (timezone: string, windowDays: number) =>
  lastNCalendarDays(windowDays, timezone, Date.now());

function sum<Row>(rows: readonly Row[], of: (row: Row) => number): number {
  return rows.reduce((total, row) => total + of(row), 0);
}

function grouped<Row>(
  rows: readonly Row[],
  key: (row: Row) => string,
): readonly (readonly Row[])[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group === undefined) groups.set(key(row), [row]);
    else group.push(row);
  }
  return [...groups.values()];
}

/** The figures every usage grouping carries. */
function used(facts: readonly Turns[]) {
  return {
    factCount: sum(facts, (fact) => fact.turns),
    tokens: {
      uncachedInputTokens: sum(facts, (fact) => fact.uncachedInputTokens),
      cacheReadInputTokens: sum(facts, (fact) => fact.cacheReadInputTokens),
      cacheCreationTokens: sum(facts, (fact) => fact.cacheCreationTokens),
      outputTokens: sum(facts, (fact) => fact.outputTokens),
    },
    knownCostUsd: sum(facts, (fact) => fact.cost) / 1_000_000,
    knownCacheSavingsUsd:
      sum(facts, (fact) => fact.cacheReadInputTokens) / 400_000,
    knownReasoningTokens: 0,
  };
}

function usageSummary(
  facts: readonly Turns[],
  asked: {
    readonly timezone: string;
    readonly windowDays: number;
    readonly epicId: string | null;
    readonly chatId: string | null;
  },
): HostUsageSummaryResponse {
  const days = dayKeys(asked.timezone, asked.windowDays);
  const dayOf = (fact: Turns) => days[days.length - 1 - fact.ago];
  const seen = facts.filter(
    (fact) =>
      fact.ago < days.length &&
      (asked.chatId === null || fact.agent.chatId === asked.chatId),
  );
  const all = used(seen);
  const empty = { costUsd: 0, factCount: 0, tokenCount: 0 };
  const chats = grouped(seen, (fact) => fact.agent.chatId);
  return {
    servedBy: "local",
    coverage: {
      pricedFactCount: all.factCount,
      unpricedFactCount: 0,
      pricedTokenCount: sum(seen, tokensOf),
      unpricedTokenCount: 0,
    },
    summary: {
      window: windowOf(asked.timezone, asked.windowDays),
      epicId: asked.epicId,
      chatId: asked.chatId,
      totals: {
        ...all,
        costProvenance: seen.length === 0 ? null : "providerReported",
        provenanceSplit: {
          unpriced: empty,
          modelPriced: empty,
          providerReported: {
            costUsd: all.knownCostUsd,
            factCount: all.factCount,
            tokenCount: sum(seen, tokensOf),
          },
        },
      },
      buckets: grouped(
        seen,
        (fact) => `${dayOf(fact)}/${fact.agent.harnessId}/${fact.agent.model}`,
      ).map((group) => ({
        day: dayOf(group[0]),
        harnessId: group[0].agent.harnessId,
        model: group[0].agent.model,
        ...used(group),
        costProvenance: "providerReported",
      })),
      chatBuckets: chats.map((group) => {
        const { agent: one } = group[0];
        const workerCount = AGENTS.filter(
          (other) => other.kind === "worker" && other.row === one.chatId,
        ).length;
        return {
          chatId: one.chatId,
          epicId: FACTORY,
          ...used(group),
          costProvenance: "providerReported",
          lineage:
            one.kind === "bot"
              ? { kind: "bot", workerCount }
              : one.kind === "thread"
                ? { kind: "thread", botChatId: REVIEW, workerCount }
                : { kind: "unknown" },
        };
      }),
      hostBuckets:
        seen.length === 0
          ? []
          : [{ hostId: "sample", ...all, costProvenance: "providerReported" }],
      distinctEpicCount: seen.length === 0 ? 0 : 1,
      distinctChatCount: chats.length,
      outcomeBreakdown: {
        completed: all.factCount,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: {
        measured: all.factCount,
        partial: 0,
        absent: 0,
      },
      turnRows: asked.chatId === null ? null : turnRows(seen),
      turnRowsTruncated: false,
    },
  };
}

/** A chat's days, one row a turn, newest first. */
function turnRows(facts: readonly Turns[]) {
  return facts
    .flatMap((fact) =>
      Array.from({ length: fact.turns }, (_, index) => ({
        factId: `${fact.agent.chatId}-${String(fact.ago)}-${String(index)}`,
        occurredAt: Date.now() - fact.ago * DAY - (index + 1) * 11 * MINUTE,
        harnessId: fact.agent.harnessId,
        model: fact.agent.model,
        outcome: "completed" as const,
        usageCompleteness: "measured" as const,
        tokens: {
          uncachedInputTokens: fact.uncachedInputTokens / fact.turns,
          cacheReadInputTokens: fact.cacheReadInputTokens / fact.turns,
          cacheCreationTokens: fact.cacheCreationTokens / fact.turns,
          outputTokens: fact.outputTokens / fact.turns,
        },
        reasoningTokens: null,
        costUsd: fact.cost / fact.turns / 1_000_000,
        costProvenance: "providerReported" as const,
        cacheSavingsUsd: fact.cacheReadInputTokens / fact.turns / 400_000,
        toolCallCount: 3 + (index % 5),
        toolCallErrorCount: 0,
      })),
    )
    .slice(0, 500);
}

/** The figures of one row of the agents table, or of them all. */
function agentFigures(
  facts: readonly Turns[],
  days: readonly string[],
  row: string | null,
) {
  const seen = facts.filter(
    (fact) =>
      fact.ago < days.length && (row === null || fact.agent.row === row),
  );
  const own = ITEMS.filter((plan) => row === null || rowOf(plan.by) === row);
  const delivered = own.filter(
    (plan) => plan.deliveredAgo !== null && plan.deliveredAgo < days.length,
  );
  return {
    delivered: delivered.length,
    revised: delivered.filter((plan) => plan.revisedAgo.length > 0).length,
    openDefects: own.filter(openDefect).length,
    turns: sum(seen, (fact) => fact.turns),
    tokens: sum(seen, tokensOf),
    costUsd: sum(seen, (fact) => fact.cost) / 1_000_000,
    costByDay: grouped(seen, (fact) => String(fact.ago))
      .map((group) => ({
        day: days[days.length - 1 - group[0].ago],
        costUsd: sum(group, (fact) => fact.cost) / 1_000_000,
      }))
      .sort((a, b) => a.day.localeCompare(b.day)),
  };
}

const METRICS: readonly FactoryCustomMetricDefinition[] = [
  {
    name: "review.wait_minutes",
    version: 1,
    description: "Minutes from a pull request to its first review",
    unit: "min",
    kind: "duration",
    dimensions: ["area"],
    target: { direction: "at_most", value: 30 },
  },
  {
    name: "tests.pass_rate",
    version: 1,
    description: "Test runs that passed",
    unit: "",
    kind: "ratio",
    dimensions: [],
    target: { direction: "at_least", value: 0.9 },
  },
];

/** One metric's series: a point for each day that was observed. */
function series(
  definition: FactoryCustomMetricDefinition,
  bucket: "total" | "day",
  windowDays: number,
) {
  const ratio = definition.kind === "ratio";
  const days = Array.from({ length: windowDays }, (_, dayIndex) => {
    const ago = windowDays - 1 - dayIndex;
    const samples =
      ago < HISTORY_DAYS ? Math.round(spread(ago * 5 + 2) * 6) : 0;
    const value = ratio
      ? Math.round(samples * 8 * (0.82 + spread(ago * 3 + 1) * 0.18))
      : 14 + Math.round(spread(ago * 3 + 4) * 30);
    return {
      dayIndex,
      samples,
      value,
      denominator: ratio ? samples * 8 : null,
    };
  }).filter((point) => point.samples > 0);
  const points = days.map((point) => ({
    ...point,
    value: ratio ? point.value / (point.samples * 8) : point.value,
  }));
  if (bucket === "day") return points;
  if (days.length === 0) return [];
  const samples = sum(days, (point) => point.samples);
  return [
    {
      dayIndex: 0,
      samples,
      value: ratio
        ? sum(days, (point) => point.value) / (samples * 8)
        : sum(days, (point) => point.value * point.samples) / samples,
      denominator: ratio ? samples * 8 : null,
    },
  ];
}

const chart = (
  widgetId: string,
  title: string,
  name: string,
  visualization: "stat" | "timeseries",
  order: number,
): FactoryWidgetV2 => ({
  widgetId,
  title,
  source: "custom",
  query: {
    name,
    version: 1,
    bucket: visualization === "stat" ? "total" : "day",
    labels: null,
  },
  visualization,
  layout: { order, span: visualization === "stat" ? 2 : 4, hidden: false },
});

/** The tab an agent added. */
const QUALITY_TAB: FactoryDashboardTab = customTab(
  "quality",
  "Review quality",
  [
    chart("wait", "Wait for a review", "review.wait_minutes", "stat", 0),
    chart("passing", "Tests passing", "tests.pass_rate", "stat", 1),
    chart("waitByDay", "Wait by day", "review.wait_minutes", "timeseries", 2),
    chart("passingByDay", "Passing by day", "tests.pass_rate", "timeseries", 3),
  ],
);

function customTab(
  tabId: string,
  title: string,
  widgets: readonly FactoryWidgetV2[],
): FactoryDashboardTab {
  return {
    tabId,
    title,
    builtIn: false,
    version: 1,
    inherited: [],
    overrides: { widgets: {} },
    effective: [...widgets],
    overriddenWidgetIds: [],
  };
}

function builtInTabs(): FactoryDashboardTab[] {
  return DEFAULT_FACTORY_DASHBOARD_TABS.map((tab) => ({
    tabId: tab.tabId,
    title: tab.title,
    builtIn: true,
    version: 0,
    inherited: [...tab.widgets],
    overrides: { widgets: {} },
    effective: [...tab.widgets],
    overriddenWidgetIds: [],
  }));
}

/** A change waiting to be kept or discarded, as an agent leaves one. */
function triagePreview(): FactoryDashboardPreview {
  const widgets: FactoryWidgetV2[] = [
    {
      widgetId: "waiting",
      title: "Open defects",
      source: "items",
      query: {
        kinds: null,
        labels: null,
        limit: 10,
        columns: ["agent", "openDefects", "delivered"],
        sortBy: "delivered",
        state: "open_defect",
      },
      visualization: "table",
      layout: { order: 0, span: 4, hidden: false },
    },
  ];
  return {
    requestId: "preview-triage",
    agentId: FIXER,
    at: Date.now() - 25 * MINUTE,
    edits: [
      {
        op: "addTab",
        tabId: "triage",
        title: "Triage",
        widgets,
        copyOf: null,
      },
    ],
    tabs: [customTab("triage", "Triage", widgets)],
    removedTabIds: [],
    stale: false,
  };
}

function starting(epicId: string): FactoryDashboardV2 {
  const own = epicId === FACTORY;
  return {
    epicId,
    kind: own ? "factory" : "task",
    layoutVersion: own ? 1 : 0,
    tabs: own ? [...builtInTabs(), QUALITY_TAB] : builtInTabs(),
    notices: own
      ? [
          {
            changeSetId: "added-quality",
            at: Date.now() - 2 * DAY,
            actor: { kind: "bot", agentId: REVIEW },
            items: [
              {
                action: "added",
                tabId: QUALITY_TAB.tabId,
                tabTitle: QUALITY_TAB.title,
                widgetId: null,
                widgetTitle: null,
              },
            ],
            undoable: true,
          },
        ]
      : [],
    previews: own ? [triagePreview()] : [],
    requests: [],
  };
}

type Edited =
  | { readonly dashboard: FactoryDashboardV2 }
  | { readonly refusal: FactoryDashboardRefusal };

/** One edit applied, or the rule it would break. */
function edited(
  dashboard: FactoryDashboardV2,
  edit: FactoryDashboardEdit,
): Edited {
  const { tabs } = dashboard;
  const refused = (rule: FactoryDashboardRefusal["rule"]): Edited => ({
    refusal: { rule, tabId: edit.tabId },
  });
  const tab = tabs.find((one) => one.tabId === edit.tabId);
  const titled = (title: string) =>
    tabs.some(
      (one) =>
        one.tabId !== edit.tabId &&
        one.title.toLowerCase() === title.toLowerCase(),
    );
  const row = (next: FactoryDashboardTab[]): Edited => ({
    dashboard: {
      ...dashboard,
      layoutVersion: dashboard.layoutVersion + 1,
      tabs: next,
    },
  });
  const inPlace = (next: FactoryDashboardTab): Edited => ({
    dashboard: {
      ...dashboard,
      tabs: tabs.map((one) =>
        one.tabId === next.tabId ? { ...next, version: one.version + 1 } : one,
      ),
    },
  });

  if (edit.op === "addTab" || edit.op === "bringBackTab") {
    if (tab !== undefined) return refused("tab_exists");
    if (tabs.length >= FACTORY_DASHBOARD_TABS_MAX)
      return refused("too_many_tabs");
    // The sample keeps no removed tab to bring back.
    if (edit.op === "bringBackTab") return refused("tab_missing");
    if (titled(edit.title)) return refused("title_taken");
    const copied = tabs.find((one) => one.tabId === edit.copyOf);
    return row([
      ...tabs,
      customTab(edit.tabId, edit.title, [
        ...(copied?.effective ?? []),
        ...edit.widgets,
      ]),
    ]);
  }
  if (tab === undefined) return refused("tab_missing");
  switch (edit.op) {
    case "renameTab":
      return titled(edit.title)
        ? refused("title_taken")
        : inPlace({ ...tab, title: edit.title });
    case "moveTab": {
      const rest = tabs.filter((one) => one !== tab);
      return row([
        ...rest.slice(0, edit.index),
        tab,
        ...rest.slice(edit.index),
      ]);
    }
    case "removeTab":
      return tabs.length === 1
        ? refused("last_tab")
        : row(tabs.filter((one) => one !== tab));
    case "putWidget": {
      const { widget } = edit;
      const known = tab.effective.some(
        (one) => one.widgetId === widget.widgetId,
      );
      if (!known && tab.effective.length >= FACTORY_DASHBOARD_WIDGETS_MAX)
        return refused("too_many_widgets");
      const effective = (
        known
          ? tab.effective.map((one) =>
              one.widgetId === widget.widgetId ? widget : one,
            )
          : [...tab.effective, widget]
      ).toSorted((a, b) => a.layout.order - b.layout.order);
      return inPlace(
        tab.builtIn
          ? {
              ...tab,
              effective,
              overrides: {
                widgets: {
                  ...tab.overrides.widgets,
                  [widget.widgetId]: widget,
                },
              },
              overriddenWidgetIds: [
                ...new Set([...tab.overriddenWidgetIds, widget.widgetId]),
              ],
            }
          : { ...tab, effective },
      );
    }
  }
}

/** A built-in tab with some or all of its charts as a new task has them. */
function reset(
  tab: FactoryDashboardTab,
  widgetIds: readonly string[] | null,
): FactoryDashboardTab {
  const kept =
    widgetIds === null
      ? []
      : Object.entries(tab.overrides.widgets).filter(
          ([widgetId]) => !widgetIds.includes(widgetId),
        );
  const overrides = new Map(kept);
  const inherited = new Set(tab.inherited.map((widget) => widget.widgetId));
  return {
    ...tab,
    version: tab.version + 1,
    overrides: { widgets: Object.fromEntries(overrides) },
    overriddenWidgetIds: [...overrides.keys()],
    effective: [
      ...tab.inherited.map(
        (widget) => overrides.get(widget.widgetId) ?? widget,
      ),
      ...[...overrides.values()].filter(
        (widget) => !inherited.has(widget.widgetId),
      ),
    ].sort((a, b) => a.layout.order - b.layout.order),
  };
}

function stale(
  dashboard: FactoryDashboardV2,
  versions: FactoryDashboardVersions,
): boolean {
  return (
    (versions.layout !== null && versions.layout !== dashboard.layoutVersion) ||
    Object.entries(versions.tabs).some(
      ([tabId, version]) =>
        dashboard.tabs.find((tab) => tab.tabId === tabId)?.version !== version,
    )
  );
}

/**
 * The sample factory's dashboard, its work and its usage. Every figure is
 * counted from the same records, so a total is the sum of its days.
 */
export function sampleDashboard(): SampleAnswers {
  const facts = usageFacts(Date.now());
  const boards = new Map<string, FactoryDashboardV2>();
  let layoutDefault: {
    savedAt: number;
    tabTitles: string[];
  } | null = null;

  const board = (epicId: string): FactoryDashboardV2 => {
    const held = boards.get(epicId) ?? starting(epicId);
    boards.set(epicId, held);
    return held;
  };
  const save = (
    next: FactoryDashboardV2,
    outcome: HostFactoryDashboardWriteResponse["outcome"],
    refusal: FactoryDashboardRefusal | null,
  ): HostFactoryDashboardWriteResponse => {
    boards.set(next.epicId, next);
    return { outcome, refusal, dashboard: next };
  };
  /** All of the edits, or none of them. */
  const apply = (
    current: FactoryDashboardV2,
    edits: readonly FactoryDashboardEdit[],
  ): HostFactoryDashboardWriteResponse => {
    let next = current;
    for (const edit of edits) {
      const result = edited(next, edit);
      if ("refusal" in result) return save(current, "refused", result.refusal);
      next = result.dashboard;
    }
    return save(next, "applied", null);
  };
  const factoryOnly = <Row>(epicId: string | null, rows: readonly Row[]) =>
    epicId === FACTORY ? rows : [];
  const items = () => {
    const now = Date.now();
    return ITEMS.map((plan) => workItem(plan, now));
  };

  return {
    "host.factory.dashboard.get": ({ epicId }) => board(epicId),
    "host.factory.dashboard.edit": ({ epicId, versions, edits }) => {
      const current = board(epicId);
      return stale(current, versions)
        ? save(current, "stale", null)
        : apply(current, edits);
    },
    "host.factory.dashboard.reset": ({
      epicId,
      versions,
      tabId,
      widgetIds,
    }) => {
      const current = board(epicId);
      if (stale(current, versions)) return save(current, "stale", null);
      if (tabId === null) {
        const fresh = builtInTabs().map((tab) => ({
          ...tab,
          version:
            (current.tabs.find((one) => one.tabId === tab.tabId)?.version ??
              0) + 1,
        }));
        return save(
          {
            ...current,
            layoutVersion: current.layoutVersion + 1,
            tabs: fresh,
            notices: [],
          },
          "applied",
          null,
        );
      }
      const tab = current.tabs.find((one) => one.tabId === tabId);
      if (tab === undefined || !tab.builtIn)
        return save(current, "refused", {
          rule: tab === undefined ? "tab_missing" : "not_built_in",
          tabId,
        });
      return save(
        {
          ...current,
          tabs: current.tabs.map((one) =>
            one === tab ? reset(tab, widgetIds) : one,
          ),
        },
        "applied",
        null,
      );
    },
    "host.factory.dashboard.undo": ({ epicId, changeSetId }) => {
      const current = board(epicId);
      const notice = current.notices.find(
        (one) => one.changeSetId === changeSetId,
      );
      const added = current.tabs.find((tab) => tab.tabId === QUALITY_TAB.tabId);
      if (
        notice === undefined ||
        added === undefined ||
        added.version !== QUALITY_TAB.version
      )
        return save(current, "stale", null);
      return save(
        {
          ...current,
          layoutVersion: current.layoutVersion + 1,
          tabs: current.tabs.filter((tab) => tab !== added),
          notices: current.notices.filter((one) => one !== notice),
        },
        "applied",
        null,
      );
    },
    "host.factory.dashboard.request": (asked) => {
      const current = board(asked.epicId);
      const now = Date.now();
      if (asked.action === "create") {
        const request: FactoryDashboardRequest = {
          requestId: `request-${asked.operationId}`,
          about: asked.about,
          note: asked.note,
          agentId: asked.agentId,
          state: "draft",
          reason: null,
          createdAt: now,
          updatedAt: now,
        };
        const written = save(
          { ...current, requests: [...current.requests, request] },
          "applied",
          null,
        );
        return { ...written, request };
      }
      const { action, requestId } = asked;
      const open = current.requests.find((one) => one.requestId === requestId);
      const preview = current.previews.find(
        (one) => one.requestId === requestId,
      );
      const request: FactoryDashboardRequest = {
        ...(open ?? {
          requestId,
          about: { kind: "newTab", copyOf: null },
          note: "Show what still needs a fix.",
          agentId: preview?.agentId ?? null,
          createdAt: preview?.at ?? now,
        }),
        state:
          action === "keep"
            ? "kept"
            : action === "discard"
              ? "discarded"
              : "cancelled",
        reason: null,
        updatedAt: now,
      };
      const written =
        action === "keep" && preview !== undefined
          ? apply(current, preview.edits)
          : save(current, "applied", null);
      if (written.outcome !== "applied") return { ...written, request };
      const after = save(
        {
          ...written.dashboard,
          requests: current.requests.filter(
            (one) => one.requestId !== requestId,
          ),
          previews: current.previews.filter(
            (one) => one.requestId !== requestId,
          ),
        },
        "applied",
        null,
      );
      return { ...after, request };
    },
    "host.factory.dashboard.layoutDefault": ({ action, epicId }) => {
      if (action === "clear") layoutDefault = null;
      if (action === "save")
        layoutDefault = {
          savedAt: Date.now(),
          tabTitles: board(epicId).tabs.map((tab) => tab.title),
        };
      return { layoutDefault };
    },
    "host.factory.dashboard.copyLayout": ({ epicId, toEpicId }) => {
      const target = board(toEpicId);
      save(
        {
          ...target,
          layoutVersion: target.layoutVersion + 1,
          tabs: board(epicId).tabs,
        },
        "applied",
        null,
      );
      return { outcome: "applied", refusal: null };
    },
    "host.factory.metrics": ({ epicId, timezone, windowDays, queries }) => {
      const days = dayKeys(timezone, windowDays);
      return {
        epicId,
        window: windowOf(timezone, windowDays),
        asOfAt: Date.now(),
        results: queries.map((query) =>
          epicId === FACTORY
            ? answerQuery(query, facts, days)
            : {
                queryId: query.queryId,
                status: "unavailable" as const,
                reason: "not_offered" as const,
              },
        ),
      };
    },
    "host.factory.metrics.custom": ({ timezone, windowDays, query }) => {
      const definition =
        METRICS.find((one) => one.name === query.name) ?? METRICS[0];
      return {
        definition,
        points: series(definition, query.bucket, windowDays),
        lastObservedAt: Date.now() - 40 * MINUTE,
        lagging: false,
        window: windowOf(timezone, windowDays),
      };
    },
    "host.usage.summary": (asked) => {
      const { epicId } = asked;
      const chatId = asked.chatId ?? null;
      return usageSummary(epicId === null || epicId === FACTORY ? facts : [], {
        timezone: asked.timezone,
        windowDays: asked.window === "epic" ? HISTORY_DAYS : asked.windowDays,
        epicId,
        chatId,
      });
    },
    "host.work.agents": ({ epicId, timezone, windowDays, window }) => {
      const length = window === "epic" ? HISTORY_DAYS : windowDays;
      const days = dayKeys(timezone, length);
      const seen = factoryOnly(epicId, facts);
      const rows: WorkAgentRow[] = AGENTS.flatMap((one) =>
        one.kind === "worker" || epicId !== FACTORY
          ? []
          : [
              {
                agentId: one.chatId,
                kind: one.kind,
                workerCount: AGENTS.filter(
                  (other) =>
                    other.kind === "worker" && other.row === one.chatId,
                ).length,
                ...agentFigures(seen, days, one.chatId),
              },
            ],
      );
      return {
        epicId,
        window: windowOf(timezone, length),
        rows,
        totals:
          epicId === FACTORY
            ? agentFigures(seen, days, null)
            : {
                delivered: 0,
                revised: 0,
                openDefects: 0,
                turns: 0,
                tokens: 0,
                costUsd: 0,
                costByDay: [],
              },
      };
    },
    "host.usage.sandboxSummary": ({ epicId, timezone, windowDays, page }) => {
      const days = dayKeys(timezone, windowDays);
      const charges = factoryOnly(epicId, [
        { sandboxId: "sample-build", every: 1, mc: 4_200, minutes: 95 },
        { sandboxId: "sample-nightly", every: 3, mc: 2_600, minutes: 40 },
      ]).map(({ sandboxId, every, mc, minutes }) => {
        const charged = days.flatMap((date, index) =>
          (days.length - 1 - index) % every === 0 &&
          days.length - 1 - index < HISTORY_DAYS
            ? [{ date, settledAmountMc: mc }]
            : [],
        );
        return {
          sandboxId,
          settledAmountMc: sum(charged, (day) => day.settledAmountMc),
          awakeMinutes: charged.length * minutes,
          suspendedMinutes: charged.length * 30,
          lifetimeAwakeMinutes: HISTORY_DAYS * minutes,
          days: charged,
        };
      });
      const sortBy = page?.sortBy ?? "charge";
      return {
        window: {
          fromAtMs: Date.now() - windowDays * DAY,
          toAtMs: Date.now(),
        },
        coverage: "complete",
        totals:
          page === null
            ? null
            : {
                settledAmountMc: sum(charges, (one) => one.settledAmountMc),
                sandboxCount: charges.length,
              },
        nextCursor: null,
        sandboxes: charges.toSorted((a, b) =>
          sortBy === "awake"
            ? b.awakeMinutes - a.awakeMinutes
            : b.settledAmountMc - a.settledAmountMc,
        ),
        sortedBy: page === null ? null : sortBy,
      };
    },
    "host.work.items.list": (asked) => {
      const { epicId, windowDays, limit, cursor, basis, state } = asked;
      const since = Date.now() - windowDays * DAY;
      const at = (summary: WorkItemSummary) =>
        basis === "delivered" ? summary.firstDeliveredAt : summary.updatedAt;
      const wanted = factoryOnly(epicId, items()).filter(
        ({ plan }) =>
          matches(plan, asked) &&
          (asked.producerAgentId === null ||
            rowOf(plan.by) === asked.producerAgentId) &&
          (asked.search === null ||
            plan.title.toLowerCase().includes(asked.search.toLowerCase())),
      );
      const within = wanted.filter(
        ({ summary }) => (at(summary) ?? 0) >= since,
      );
      // An open defect is listed however old its item is.
      const listed = (state === "open_defect" ? wanted : within)
        .filter(({ plan }) => state === null || inState(plan, state))
        .map(({ summary }) => summary)
        .sort((a, b) => (at(b) ?? 0) - (at(a) ?? 0));
      const start = cursor === null ? 0 : Number(cursor);
      return {
        items: listed.slice(start, start + limit),
        nextCursor:
          start + limit < listed.length ? String(start + limit) : null,
        counts: {
          all: within.length,
          revised: within.filter(({ plan }) => inState(plan, "revised")).length,
          openDefects: wanted.filter(({ plan }) => openDefect(plan)).length,
          fixedDefects: within.filter(({ plan }) => fixedDefect(plan)).length,
        },
      };
    },
    "host.work.items.read": ({ epicId, itemId }) => {
      const found = factoryOnly(epicId, items()).find(
        (one) => one.summary.itemId === itemId,
      );
      if (found === undefined)
        refuse("E_NOT_FOUND", "This work item no longer exists.");
      return {
        item: found.summary,
        history: found.history,
        historyTotal: found.history.length,
        reports: found.reports,
      };
    },
  };
}
