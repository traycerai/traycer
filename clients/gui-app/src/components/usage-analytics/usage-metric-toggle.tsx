import type { ReactNode } from "react";
import { USAGE_METRIC_LABELS } from "@/lib/usage-analytics/usage-metric-labels";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  USAGE_METRICS,
  type UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";

export interface UsageMetricToggleProps {
  readonly metric: UsageMetric;
  readonly onChange: (metric: UsageMetric) => void;
}

export function UsageMetricToggle(props: UsageMetricToggleProps): ReactNode {
  return (
    <Tabs
      value={props.metric}
      onValueChange={(value) => {
        const metric = USAGE_METRICS.find((entry) => entry === value);
        if (metric !== undefined) props.onChange(metric);
      }}
    >
      <TabsList aria-label="Metric">
        {USAGE_METRICS.map((metric) => (
          <TabsTrigger
            key={metric}
            value={metric}
            data-testid={`usage-metric-${metric}`}
            className="pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1.5"
          >
            {USAGE_METRIC_LABELS[metric]}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
