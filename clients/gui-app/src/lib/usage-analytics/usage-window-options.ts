import type { UsageSummaryWindowDays } from "@/hooks/usage-analytics/use-usage-summary-query";

export const USAGE_WINDOW_OPTIONS: ReadonlyArray<{
  readonly value: UsageSummaryWindowDays;
  readonly label: string;
}> = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
];
