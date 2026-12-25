import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";

type UsageWidget = DashboardWidgetOf<"usage">;
type UsageMetric = UsageWidget["query"]["metric"];
type UsageGroupBy = UsageWidget["query"]["groupBy"];

/** What a viewer has a daily usage chart show. It is never saved. */
export interface UsageChartView {
  readonly metric: UsageMetric;
  readonly groupBy: UsageGroupBy;
}

export interface UsageChoice<Value> {
  readonly value: Value;
  readonly label: string;
}

const METRIC_WORDS: Readonly<Record<UsageMetric, string>> = {
  "usage.cost": "Cost",
  "usage.tokens": "Tokens",
  "usage.turns": "Turns",
  "usage.output": "Output",
  "usage.cacheSavings": "Cache savings",
};

const METRIC_CHOICES: readonly UsageMetric[] = [
  "usage.cost",
  "usage.tokens",
  "usage.turns",
];

const GROUP_CHOICES: ReadonlyArray<UsageChoice<UsageGroupBy>> = [
  { value: "harness", label: "harness" },
  { value: "model", label: "model" },
];

/** Cost, tokens and turns, with the agent's own figure first when it is none. */
export function usageMetricChoices(
  widget: UsageWidget,
): ReadonlyArray<UsageChoice<UsageMetric>> {
  const { metric } = widget.query;
  const metrics = METRIC_CHOICES.includes(metric)
    ? METRIC_CHOICES
    : [metric, ...METRIC_CHOICES];
  return metrics.map((value) => ({ value, label: METRIC_WORDS[value] }));
}

/** Harness and model, with "in total" first when the agent split by neither. */
export function usageGroupChoices(
  widget: UsageWidget,
): ReadonlyArray<UsageChoice<UsageGroupBy>> {
  return widget.query.groupBy === null
    ? [{ value: null, label: "in total" }, ...GROUP_CHOICES]
    : GROUP_CHOICES;
}
