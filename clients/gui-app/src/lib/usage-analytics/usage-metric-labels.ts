import type { UsageMetric } from "@/lib/usage-analytics/usage-chart-data";

/**
 * The toggle sits outside the exported image, so its labels also supply
 * the export subheading. Keep them outside the component for Fast Refresh.
 */
export const USAGE_METRIC_LABELS: Readonly<Record<UsageMetric, string>> = {
  cost: "Cost",
  tokens: "Tokens",
  turns: "Turns",
};
