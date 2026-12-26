import type {
  FactoryAgentsWidgetColumn,
  FactoryAgentsWidgetQuery,
  HostWorkAgentsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  formatCount,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import { perWeekTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { formatMetricValue } from "@/lib/usage-analytics/format-metric-value";
import { sumTokenTotals } from "@/lib/usage-analytics/usage-chart-data";

type AgentDays = HostWorkAgentsResponse["totals"]["costByDay"];

/** One agent's figures. `null` is a figure its computer does not answer. */
export interface AgentFigures {
  readonly delivered: number | null;
  readonly revised: number | null;
  readonly openDefects: number | null;
  readonly turns: number | null;
  readonly tokens: number;
  readonly costUsd: number | null;
  readonly costByDay: AgentDays;
}

export interface AgentRow extends AgentFigures {
  readonly agentId: string;
  /** `null` when the answer does not say what the agent is. */
  readonly kind: "bot" | "thread" | null;
  readonly workerCount: number;
}

export interface AgentList {
  readonly rows: readonly AgentRow[];
  readonly totals: AgentFigures;
}

const AGENT_COLUMN_LABELS: Readonly<Record<FactoryAgentsWidgetColumn, string>> =
  {
    delivered: "Delivered",
    revised: "Revised",
    openDefects: "Open defects",
    turns: "Turns",
    tokens: "Tokens",
    costByDay: "Cost per day",
    cost: "Est. model cost",
    costPerDelivery: "Per delivery",
  };

/** A column's heading; the small bars are weeks where the charts' are. */
export function agentColumnLabel(
  column: FactoryAgentsWidgetColumn,
  weekly: boolean,
): string {
  const label = AGENT_COLUMN_LABELS[column];
  return weekly ? perWeekTitle(label) : label;
}

/** What a computer without `host.work.agents` still answers, from its usage. */
export const USAGE_AGENT_COLUMNS: readonly FactoryAgentsWidgetColumn[] = [
  "tokens",
  "cost",
];

type ChatBucket = UsageSummaryResponse["summary"]["chatBuckets"][number];

/** Usage with no price is unknown, not free. */
function chatCost(bucket: ChatBucket): number | null {
  return bucket.costProvenance === "unpriced" && bucket.knownCostUsd === 0
    ? null
    : bucket.knownCostUsd;
}

const NO_WORK_FIGURES = {
  delivered: null,
  revised: null,
  openDefects: null,
  costByDay: null,
} as const;

/** The list a computer without `host.work.agents` can draw. */
export function agentListFromUsage(response: UsageSummaryResponse): AgentList {
  const { chatBuckets, totals } = response.summary;
  return {
    rows: chatBuckets.map((bucket) => {
      const lineage = bucket.lineage ?? { kind: "unknown" as const };
      return {
        ...NO_WORK_FIGURES,
        agentId: bucket.chatId,
        kind: lineage.kind === "unknown" ? null : lineage.kind,
        workerCount: lineage.kind === "unknown" ? 0 : lineage.workerCount,
        turns: bucket.factCount,
        tokens: sumTokenTotals(bucket.tokens),
        costUsd: chatCost(bucket),
      };
    }),
    totals: {
      ...NO_WORK_FIGURES,
      turns: totals.factCount,
      tokens: sumTokenTotals(totals.tokens),
      costUsd: totals.knownCostUsd,
    },
  };
}

function hasUsage(figures: AgentFigures): boolean {
  return figures.tokens > 0 || (figures.turns ?? 0) > 0;
}

/** Usage at no cost is usage no price was found for, which is not free. */
function modelCost(figures: AgentFigures): number | null {
  return figures.costUsd === 0 && hasUsage(figures) ? null : figures.costUsd;
}

/** No usage and no cost to show in the period: figures no one can put at 0. */
export function agentUsageUnread(figures: AgentFigures): boolean {
  return figures.costUsd === null && !hasUsage(figures);
}

/** Model cost over deliveries; `null` with nothing delivered or no cost. */
export function costPerDelivery(figures: AgentFigures): number | null {
  const { delivered } = figures;
  const costUsd = modelCost(figures);
  return costUsd === null || delivered === null || delivered === 0
    ? null
    : costUsd / delivered;
}

function columnValue(
  figures: AgentFigures,
  column: Exclude<FactoryAgentsWidgetColumn, "costByDay">,
): number | null {
  switch (column) {
    case "cost":
      return modelCost(figures);
    case "costPerDelivery":
      return costPerDelivery(figures);
    case "turns":
    case "tokens":
      return agentUsageUnread(figures) ? null : figures[column];
    case "delivered":
    case "revised":
    case "openDefects":
      return figures[column];
  }
}

/** Largest first; an unknown figure comes after every known one. */
function byLargest(a: number | null, b: number | null): number {
  return (b ?? -1) - (a ?? -1);
}

/**
 * The rows in the order the list asks for. `attention` leads with the agents
 * that need the person, then goes by cost.
 */
export function sortAgentRows(
  rows: readonly AgentRow[],
  sortBy: FactoryAgentsWidgetQuery["sortBy"],
  needsYou: ReadonlySet<string>,
): readonly AgentRow[] {
  const column = sortBy === "attention" ? "cost" : sortBy;
  const rank = (row: AgentRow): number =>
    sortBy === "attention" && needsYou.has(row.agentId) ? 0 : 1;
  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      byLargest(columnValue(a, column), columnValue(b, column)) ||
      byLargest(a.costUsd, b.costUsd) ||
      a.agentId.localeCompare(b.agentId),
  );
}

export interface AgentCell {
  readonly text: string;
  /** Nothing to report: a zero, or a figure there is none of. */
  readonly quiet: boolean;
  /** `text` in words, where it reads as nothing. */
  readonly spoken: string | null;
}

function isCost(column: FactoryAgentsWidgetColumn): boolean {
  return column === "cost" || column === "costPerDelivery";
}

/**
 * An agent's cost can be missing because it did not run in the period or
 * because the viewer may not read it, and the answer does not say which.
 */
const MISSING_FIGURES: Readonly<
  Record<Exclude<FactoryAgentsWidgetColumn, "costByDay">, string>
> = {
  delivered: "Not known",
  revised: "Not known",
  openDefects: "Not known",
  turns: "Not known",
  tokens: "Not known",
  cost: "No cost to show for this period",
  costPerDelivery: "No cost per delivery to show for this period",
};

export function agentCell(
  figures: AgentFigures,
  column: Exclude<FactoryAgentsWidgetColumn, "costByDay">,
): AgentCell {
  const value = columnValue(figures, column);
  if (value === null) {
    return { text: NO_FIGURE, quiet: true, spoken: MISSING_FIGURES[column] };
  }
  if (isCost(column)) {
    return { text: `${formatUsd(value)}*`, quiet: false, spoken: null };
  }
  return {
    text:
      column === "tokens"
        ? formatMetricValue(value, "tokens")
        : formatCount(value),
    quiet: value === 0,
    spoken: null,
  };
}

/** `3 delivered, 1 revised`: a row's counts where its columns do not fit. */
export function agentCountsLine(
  figures: AgentFigures,
  columns: readonly FactoryAgentsWidgetColumn[],
): string {
  return columns
    .flatMap((column) => {
      if (column === "costByDay" || isCost(column)) return [];
      const value = columnValue(figures, column);
      if (value === null || (value === 0 && column !== "delivered")) return [];
      return [countPhrase(column, value)];
    })
    .join(", ");
}

function countPhrase(column: FactoryAgentsWidgetColumn, value: number): string {
  switch (column) {
    case "openDefects":
      return `${formatCount(value)} open ${value === 1 ? "defect" : "defects"}`;
    case "tokens":
      return `${formatMetricValue(value, "tokens")} tokens`;
    case "turns":
      return `${formatCount(value)} ${value === 1 ? "turn" : "turns"}`;
    default:
      return `${formatCount(value)} ${AGENT_COLUMN_LABELS[column].toLowerCase()}`;
  }
}

/** "12 min", "3 h", "2 days"; `null` in the first minute. */
export function workingTime(ms: number): string | null {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? `${String(hours)} h`
    : `${String(Math.floor(hours / 24))} days`;
}
