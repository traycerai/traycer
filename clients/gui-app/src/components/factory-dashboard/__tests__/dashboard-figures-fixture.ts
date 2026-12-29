/**
 * One task's work and usage, and every dashboard answer worked out from it, so
 * two reads of the same period always agree. The last seven days are the ones
 * the design boards draw.
 */
import type {
  FactoryMetric,
  FactoryMetricQuery,
  FactoryMetricResult,
  FactoryMetricRow,
  FactoryWorkItemKind,
  FactoryWorkItemState,
  FactoryWorkLabel,
  HostFactoryMetricsRequest,
  HostFactoryMetricsResponse,
  HostWorkAgentsRequest,
  HostWorkAgentsResponse,
  HostWorkItemsListRequestV20,
  HostWorkItemsListResponseV20,
  HostWorkItemsReadResponseV11,
  WorkItemHistoryEntryV11,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { FACTORY_COST_UNITS_PER_USD } from "@traycer/protocol/host/factory-dashboard";
import type {
  HostSandboxUsageSummaryRequest,
  HostSandboxUsageSummaryResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import {
  response as usageSummaryAnswer,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";

export const DASHBOARD_EPIC_ID = "epic-dashboard";
export const DASHBOARD_TASK_TITLE = "Sandbox improvements";

const DAY_MS = 86_400_000;
/** Noon of the boards' last day, Dec 21; every answer is in UTC days. */
export const DASHBOARD_NOW = Date.UTC(2026, 11, 21, 12);
const TODAY_START = Date.UTC(2026, 11, 21);
/** How long the task has existed. */
const TASK_AGE_DAYS = 100;
export const DASHBOARD_TASK_CREATED_AT =
  TODAY_START - (TASK_AGE_DAYS - 1) * DAY_MS;

export interface FixtureAgent {
  readonly agentId: string;
  readonly title: string;
  readonly kind: "bot" | "thread";
  readonly workerCount: number;
  /** What the boards show for the last seven days. */
  readonly weekUsd: number;
  readonly weekTurns: number;
}

export const DASHBOARD_AGENTS: readonly FixtureAgent[] = [
  {
    agentId: "agent-canvas",
    title: "Canvas comments",
    kind: "bot",
    workerCount: 0,
    weekUsd: 61.2,
    weekTurns: 44,
  },
  {
    agentId: "agent-settings",
    title: "Sandbox settings",
    kind: "bot",
    workerCount: 3,
    weekUsd: 112.4,
    weekTurns: 81,
  },
  {
    agentId: "agent-boot",
    title: "Boot time",
    kind: "thread",
    workerCount: 0,
    weekUsd: 98.16,
    weekTurns: 71,
  },
  {
    agentId: "agent-reviews",
    title: "Reviews",
    kind: "thread",
    workerCount: 0,
    weekUsd: 38.7,
    weekTurns: 28,
  },
  {
    agentId: "agent-notes",
    title: "Release notes",
    kind: "thread",
    workerCount: 0,
    weekUsd: 18.3,
    weekTurns: 14,
  },
];

const WEEK_USD = DASHBOARD_AGENTS.reduce((sum, row) => sum + row.weekUsd, 0);

interface Delivery {
  readonly daysAgo: number;
  readonly kind: FactoryWorkItemKind;
  readonly agentId: string;
  readonly title: string;
  readonly revisions: number;
  readonly openReports: number;
  readonly fixedReports: number;
  readonly labels: readonly FactoryWorkLabel[];
}

function delivery(
  daysAgo: number,
  kind: FactoryWorkItemKind,
  agentId: string,
  item: Pick<Delivery, "title"> & Partial<Delivery>,
): Delivery {
  return {
    daysAgo,
    kind,
    agentId,
    revisions: 0,
    openReports: 0,
    fixedReports: 0,
    labels: [],
    ...item,
  };
}

const area = (value: string): FactoryWorkLabel => ({ key: "area", value });

const LAST_WEEK: readonly Delivery[] = [
  delivery(0, "pull_request", "agent-canvas", {
    title: "Canvas comments stay fast as they build up",
    labels: [area("canvas-comments")],
  }),
  delivery(0, "review", "agent-reviews", {
    title: "Review of the sidebar drag test fix",
    labels: [{ key: "github.pr", value: "acme/app#7538" }],
  }),
  delivery(1, "pull_request", "agent-settings", {
    title: "Sandbox shown like a computer in pickers",
    revisions: 3,
    openReports: 1,
    labels: [area("sandboxes")],
  }),
  delivery(1, "artifact", "agent-canvas", {
    title: "Three layouts for the History page",
    revisions: 2,
    labels: [area("history")],
  }),
  delivery(2, "pull_request", "agent-boot", {
    title: "A new sandbox is ready about 1 s sooner",
    revisions: 1,
    labels: [{ key: "github.pr", value: "acme/app#16782" }],
  }),
  delivery(2, "review", "agent-reviews", {
    title: "Review of the disk size setting",
  }),
  delivery(2, "artifact", "agent-settings", {
    title: "Where sandbox settings live",
    labels: [area("sandboxes")],
  }),
  delivery(2, "answer", "agent-boot", { title: "Why a sandbox wakes slowly" }),
  delivery(3, "pull_request", "agent-settings", {
    title: "Rename a sandbox in place",
    revisions: 1,
    fixedReports: 1,
    labels: [area("sandboxes")],
  }),
  delivery(3, "pull_request", "agent-boot", {
    title: "Start the host before the disk",
    labels: [area("boot")],
  }),
  delivery(3, "review", "agent-settings", {
    title: "Review of the idle timer",
  }),
  delivery(5, "pull_request", "agent-canvas", {
    title: "Resolve a comment thread",
    labels: [area("canvas-comments")],
  }),
  delivery(5, "review", "agent-boot", { title: "Review of the boot log" }),
  delivery(6, "pull_request", "agent-settings", {
    title: "Sandbox sizes in settings",
    labels: [area("sandboxes")],
  }),
];

const KINDS: readonly FactoryWorkItemKind[] = [
  "pull_request",
  "review",
  "artifact",
  "answer",
];

/** Nine the week before, then one on two days of every five. */
const EARLIER: readonly Delivery[] = [
  ...[7, 7, 8, 9, 9, 10, 11, 12, 13],
  ...Array.from(
    { length: TASK_AGE_DAYS - 14 },
    (_, index) => index + 14,
  ).filter((daysAgo) => (daysAgo * 7) % 5 < 2),
].map((daysAgo, index) =>
  delivery(
    daysAgo,
    KINDS[index % KINDS.length],
    DASHBOARD_AGENTS[index % 4].agentId,
    {
      title: `Earlier work ${String(index + 1)}`,
      revisions: index % 4 === 0 ? 1 : 0,
    },
  ),
);

const DELIVERIES: readonly Delivery[] = [...LAST_WEEK, ...EARLIER];

const PER_DAY_LAST_WEEK: readonly { codex: number; claude: number }[] = [
  { codex: 31.5, claude: 28.26 },
  { codex: 29, claude: 9 },
  { codex: 32, claude: 29 },
  { codex: 51, claude: 24 },
  { codex: 15, claude: 3 },
  { codex: 27, claude: 24 },
  { codex: 20, claude: 6 },
];

/** The week before cost $241.10. */
function costsOf(daysAgo: number): { codex: number; claude: number } {
  if (daysAgo < 7) return PER_DAY_LAST_WEEK[daysAgo];
  if (daysAgo < 14) return { codex: 160 / 7, claude: 81.1 / 7 };
  return { codex: 12 + ((daysAgo * 3) % 7), claude: 5 + ((daysAgo * 2) % 5) };
}

const TOKENS_PER_USD = 2_292_250;
const OUTPUT_PER_USD = 4_900;

function dayKey(daysAgo: number): string {
  return new Date(TODAY_START - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

/** The last `windowDays` days, today included. */
export function windowOf(windowDays: number) {
  return {
    timezone: "UTC",
    windowDays,
    startAtInclusive: TODAY_START - (windowDays - 1) * DAY_MS,
    endAtExclusive: TODAY_START + DAY_MS,
  };
}

/** Newest first, up to the task's first day. */
function daysOf(windowDays: number): readonly number[] {
  return Array.from(
    { length: Math.min(windowDays, TASK_AGE_DAYS) },
    (_, daysAgo) => daysAgo,
  );
}

function tokensFor(usd: number) {
  const output = Math.round(usd * OUTPUT_PER_USD);
  const input = Math.round(usd * TOKENS_PER_USD) - output;
  const cached = Math.round(input * 0.98);
  return {
    uncachedInputTokens: input - cached,
    cacheReadInputTokens: cached,
    cacheCreationTokens: 0,
    outputTokens: output,
  };
}

function tokenCount(usd: number): number {
  return Math.round(usd * TOKENS_PER_USD);
}

export function usageFigures(usd: number, factCount: number) {
  return {
    factCount,
    tokens: tokensFor(usd),
    knownCostUsd: usd,
    knownCacheSavingsUsd: usd * 3.773,
    knownReasoningTokens: Math.round(usd * 1_217),
    costProvenance: "providerReported" as const,
  };
}

/** The share of every day's cost an agent has, as in the boards' week. */
function agentUsd(agent: FixtureAgent, usd: number): number {
  return (agent.weekUsd / WEEK_USD) * usd;
}

function costOver(days: readonly number[]): number {
  return days.reduce((sum, daysAgo) => {
    const { codex, claude } = costsOf(daysAgo);
    return sum + codex + claude;
  }, 0);
}

const MODELS = { claude: "claude-sonnet-5", codex: "gpt-5" } as const;

/** A turn a day in each harness, which together cost what the agent did. */
function turnsOf(
  agent: FixtureAgent,
  days: readonly number[],
): NonNullable<UsageSummaryResponse["summary"]["turnRows"]> {
  return days.flatMap((daysAgo) =>
    (["claude", "codex"] as const).map((harnessId, index) => {
      const usd = agentUsd(agent, costsOf(daysAgo)[harnessId]);
      return {
        factId: `turn-${harnessId}-${String(daysAgo)}`,
        occurredAt: TODAY_START - daysAgo * DAY_MS + (9 + index) * 3_600_000,
        harnessId,
        model: MODELS[harnessId],
        outcome: "completed",
        usageCompleteness: "measured",
        tokens: tokensFor(usd),
        reasoningTokens: null,
        costUsd: usd,
        costProvenance: "providerReported",
        cacheSavingsUsd: null,
        toolCallCount: 12,
        toolCallErrorCount: 0,
      };
    }),
  );
}

/** The task's usage, or that of the one agent a request names. */
export function usageAnswer(
  request: UsageSummaryRequest,
): UsageSummaryResponse {
  const windowDays =
    request.window === "epic" ? TASK_AGE_DAYS : request.windowDays;
  const days = daysOf(windowDays);
  const agent =
    DASHBOARD_AGENTS.find((row) => row.agentId === request.chatId) ?? null;
  const share = (usd: number): number =>
    agent === null ? usd : agentUsd(agent, usd);
  const perDay =
    agent === null ? { claude: 14, codex: 20 } : { claude: 1, codex: 1 };
  const usd = share(costOver(days));
  const factCount = days.length * (perDay.claude + perDay.codex);
  const answer = usageSummaryAnswer({ servedBy: "cloud", hostBuckets: [] });
  return {
    ...answer,
    summary: {
      ...answer.summary,
      window: windowOf(windowDays),
      epicId: DASHBOARD_EPIC_ID,
      chatId: agent?.agentId ?? null,
      totals: {
        ...answer.summary.totals,
        ...usageFigures(usd, factCount),
        provenanceSplit: {
          ...answer.summary.totals.provenanceSplit,
          providerReported: {
            costUsd: usd,
            factCount,
            tokenCount: tokenCount(usd),
          },
        },
      },
      buckets: days.flatMap((daysAgo) => {
        const { codex, claude } = costsOf(daysAgo);
        return [
          {
            day: dayKey(daysAgo),
            harnessId: "claude",
            model: MODELS.claude,
            ...usageFigures(share(claude), perDay.claude),
          },
          {
            day: dayKey(daysAgo),
            harnessId: "codex",
            model: MODELS.codex,
            ...usageFigures(share(codex), perDay.codex),
          },
        ];
      }),
      chatBuckets: DASHBOARD_AGENTS.map((row) => ({
        chatId: row.agentId,
        epicId: DASHBOARD_EPIC_ID,
        ...usageFigures(agentUsd(row, usd), row.weekTurns),
        lineage:
          row.kind === "bot"
            ? { kind: "bot", workerCount: row.workerCount }
            : {
                kind: "thread",
                botChatId: null,
                workerCount: row.workerCount,
              },
      })),
      turnRows: agent === null ? null : turnsOf(agent, days),
    },
  };
}

function matches(
  item: Delivery,
  filter: {
    readonly kinds: readonly FactoryWorkItemKind[] | null;
    readonly labels: readonly FactoryWorkLabel[] | null;
  },
): boolean {
  return (
    (filter.kinds === null || filter.kinds.includes(item.kind)) &&
    (filter.labels ?? []).every((label) =>
      item.labels.some(
        (entry) => entry.key === label.key && entry.value === label.value,
      ),
    )
  );
}

/** One metric over some days, of some kinds of work. */
function metricOver(
  metric: FactoryMetric,
  days: readonly number[],
  work: readonly Delivery[],
): number {
  const items = work.filter((item) => days.includes(item.daysAgo));
  switch (metric) {
    case "work.firstDeliveries":
      return items.length;
    case "work.iterations":
      return items.reduce((sum, item) => sum + item.revisions, 0);
    case "work.iteratedItems":
      return items.filter((item) => item.revisions > 0).length;
    case "work.openDefects":
      return items.reduce((sum, item) => sum + item.openReports, 0);
    case "work.defectRate":
      return items.filter((item) => item.openReports + item.fixedReports > 0)
        .length;
    case "usage.cost":
      return Math.round(costOver(days) * FACTORY_COST_UNITS_PER_USD);
    case "usage.tokens":
      return tokenCount(costOver(days));
    case "usage.turns":
      return days.length * 34;
    case "messages.received":
      return days.length * 12;
  }
}

function metricResult(
  query: FactoryMetricQuery,
  days: readonly number[],
): FactoryMetricResult {
  const work = DELIVERIES.filter((item) => matches(item, query.filters));
  const per =
    query.metric === "work.defectRate" ? "work.firstDeliveries" : query.per;
  const cell = (
    of: readonly number[],
    items: readonly Delivery[],
  ): Pick<FactoryMetricRow, "count" | "denominator"> => ({
    count: metricOver(query.metric, of, items),
    denominator: per === null ? null : metricOver(per, of, items),
  });
  const groups = query.groupBy === "kind" ? KINDS : [null];
  const spans = query.bucket === "day" ? days.toReversed() : [null];
  return {
    queryId: query.queryId,
    status: "ok",
    rows: spans
      .flatMap((daysAgo) =>
        groups.map((group) => ({
          day: daysAgo === null ? null : dayKey(daysAgo),
          group,
          ...cell(
            daysAgo === null ? days : [daysAgo],
            group === null ? work : work.filter((item) => item.kind === group),
          ),
        })),
      )
      .filter((row) => row.count > 0 || (row.denominator ?? 0) > 0),
    total: cell(days, work),
    freshness: { ingestedThroughAt: DASHBOARD_NOW, lagging: false },
    captureFromAt: null,
    turnsWithoutCost:
      query.metric === "usage.cost" || query.per === "usage.cost" ? 0 : null,
  };
}

export function metricsAnswer(
  request: HostFactoryMetricsRequest,
): HostFactoryMetricsResponse {
  const days = daysOf(request.windowDays);
  return {
    epicId: request.epicId,
    window: windowOf(request.windowDays),
    asOfAt: DASHBOARD_NOW,
    results: request.queries.map((query) => metricResult(query, days)),
  };
}

const RESULTS: Partial<Record<FactoryWorkItemKind, WorkItemSummary["result"]>> =
  {
    pull_request: { type: "url", url: "https://github.com/acme/app/pull/1" },
    artifact: { type: "artifact", path: "notes/index.md" },
  };

function summaryOf(item: Delivery, index: number): WorkItemSummary {
  const deliveredAt =
    TODAY_START - item.daysAgo * DAY_MS + 9 * 3_600_000 - index;
  const agent = DASHBOARD_AGENTS.find((row) => row.agentId === item.agentId);
  return {
    itemId: `item-${String(index + 1)}`,
    version: 1 + item.revisions,
    kind: item.kind,
    title: item.title,
    purpose: null,
    producer: {
      epicId: DASHBOARD_EPIC_ID,
      botId: agent?.kind === "bot" ? item.agentId : null,
      agentId: item.agentId,
      agentKind: agent?.kind ?? "bot",
    },
    status: "delivered",
    labels: [...item.labels],
    result: RESULTS[item.kind] ?? null,
    createdAt: deliveredAt,
    updatedAt: deliveredAt,
    firstDeliveredAt: deliveredAt,
    iterationCount: item.revisions,
    reports: {
      pending: 0,
      confirmedOpen: item.openReports,
      resolved: item.fixedReports,
      dismissed: 0,
    },
    quality: item.openReports > 0 ? "confirmed_open" : "none",
  };
}

const ITEMS = DELIVERIES.map((item, index) => ({
  item,
  summary: summaryOf(item, index),
}));

function inState(item: Delivery, state: FactoryWorkItemState | null): boolean {
  switch (state) {
    case null:
      return true;
    case "revised":
      return item.revisions > 0;
    case "open_defect":
      return item.openReports > 0;
    case "fixed_defect":
      return item.fixedReports > 0 && item.openReports === 0;
  }
}

export function workItemsAnswer(
  request: HostWorkItemsListRequestV20,
): HostWorkItemsListResponseV20 {
  const search = request.search?.toLowerCase() ?? "";
  const found = ITEMS.filter(
    ({ item }) =>
      matches(item, request) &&
      item.title.toLowerCase().includes(search) &&
      (request.producerAgentId === null ||
        request.producerAgentId === item.agentId),
  );
  // Open defects are of any age.
  const inPeriod = (state: FactoryWorkItemState | null) =>
    found.filter(
      ({ item }) =>
        inState(item, state) &&
        (state === "open_defect" || item.daysAgo < request.windowDays),
    );
  const rows = inPeriod(request.state);
  const start = request.cursor === null ? 0 : Number(request.cursor);
  const end = start + request.limit;
  return {
    items: rows.slice(start, end).map(({ summary }) => summary),
    nextCursor: end < rows.length ? String(end) : null,
    counts: {
      all: inPeriod(null).length,
      revised: inPeriod("revised").length,
      openDefects: inPeriod("open_defect").length,
      fixedDefects: inPeriod("fixed_defect").length,
    },
  };
}

const HOUR_MS = 3_600_000;

/**
 * An item from its delivery on. Reviews reports its defects a day later; the
 * last revision is the one that fixed them, the others came before.
 */
export function workItemAnswer(itemId: string): HostWorkItemsReadResponseV11 {
  const { item, summary } =
    ITEMS.find((entry) => entry.summary.itemId === itemId) ?? ITEMS[0];
  const deliveredAt = summary.firstDeliveredAt ?? summary.createdAt;
  const reportedAt = deliveredAt + 24 * HOUR_MS;
  const fixedAt = item.fixedReports > 0 ? reportedAt + 2 * HOUR_MS : null;
  const reporter = {
    epicId: DASHBOARD_EPIC_ID,
    agentId: "agent-reviews",
    kind: "thread",
  } as const;
  const made = {
    actorKind: summary.producer.agentKind,
    actorEpicId: DASHBOARD_EPIC_ID,
    actorAgentId: summary.producer.agentId,
    statusAfter: "delivered",
    iterationCounted: false,
    ref: null,
  } as const;
  const reported = item.openReports + item.fixedReports > 0;
  const changes: Omit<WorkItemHistoryEntryV11, "version">[] = [
    { ...made, transition: "deliver", occurredAt: deliveredAt },
    ...Array.from({ length: item.revisions }, (_, index) => ({
      ...made,
      transition: "iterate" as const,
      iterationCounted: true,
      occurredAt:
        fixedAt !== null && index === item.revisions - 1
          ? fixedAt - HOUR_MS
          : deliveredAt + (index + 1) * HOUR_MS,
    })),
    ...(reported
      ? [
          {
            ...made,
            transition: "report" as const,
            actorKind: reporter.kind,
            actorAgentId: reporter.agentId,
            occurredAt: reportedAt,
          },
        ]
      : []),
    ...(fixedAt === null
      ? []
      : [{ ...made, transition: "resolve" as const, occurredAt: fixedAt }]),
  ];
  const history = changes
    .sort((a, b) => a.occurredAt - b.occurredAt)
    .map((change, index) => ({ ...change, version: index + 1 }));
  return {
    item: summary,
    history,
    historyTotal: history.length,
    reports: reported
      ? [
          {
            reportId: `report-${itemId}`,
            state: fixedAt === null ? "confirmed_open" : "resolved",
            reason:
              "After a restart, the picker forgets the computer you chose and shows the sandbox instead.",
            reporter,
            reportedAt,
            confirmedAt: reportedAt,
            resolvedAt: fixedAt,
            ref: null,
          },
        ]
      : [],
  };
}

function agentFigures(
  days: readonly number[],
  work: readonly Delivery[],
  usdOf: (dayUsd: number) => number,
  turns: number,
) {
  const usd = usdOf(costOver(days));
  return {
    delivered: metricOver("work.firstDeliveries", days, work),
    revised: metricOver("work.iteratedItems", days, work),
    openDefects: work.reduce((sum, item) => sum + item.openReports, 0),
    turns,
    tokens: tokenCount(usd),
    costUsd: usd,
    costByDay: days.toReversed().map((daysAgo) => ({
      day: dayKey(daysAgo),
      costUsd: usdOf(costOver([daysAgo])),
    })),
  };
}

export function agentsAnswer(
  request: HostWorkAgentsRequest,
): HostWorkAgentsResponse {
  const windowDays =
    request.window === "epic" ? TASK_AGE_DAYS : request.windowDays;
  const days = daysOf(windowDays);
  const turns = (agent: FixtureAgent): number =>
    Math.round((agent.weekTurns * days.length) / 7);
  return {
    epicId: request.epicId,
    window: windowOf(windowDays),
    rows: DASHBOARD_AGENTS.map((agent) => ({
      agentId: agent.agentId,
      kind: agent.kind,
      workerCount: agent.workerCount,
      ...agentFigures(
        days,
        DELIVERIES.filter((item) => item.agentId === agent.agentId),
        (usd) => agentUsd(agent, usd),
        turns(agent),
      ),
    })),
    totals: agentFigures(
      days,
      DELIVERIES,
      (usd) => usd,
      DASHBOARD_AGENTS.reduce((sum, agent) => sum + turns(agent), 0),
    ),
  };
}

export function sandboxesAnswer(
  request: HostSandboxUsageSummaryRequest,
): HostSandboxUsageSummaryResponse {
  return sandboxUsageAnswer(request, {
    window: { fromAtMs: TODAY_START - 6 * DAY_MS, toAtMs: DASHBOARD_NOW },
    coverage: "complete",
    sandboxes: [
      {
        sandboxId: "sandbox-alpha",
        settledAmountMc: 3100,
        awakeMinutes: 540,
        suspendedMinutes: 900,
        label: null,
        lifetimeAwakeMinutes: 2400,
        days: [{ date: dayKey(0), settledAmountMc: 3100 }],
      },
      {
        sandboxId: "sandbox-beta",
        settledAmountMc: 1100,
        awakeMinutes: 210,
        suspendedMinutes: 600,
        label: null,
        lifetimeAwakeMinutes: 800,
        days: [{ date: dayKey(1), settledAmountMc: 1100 }],
      },
    ],
  });
}
