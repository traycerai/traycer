import { useEffect, useState, type ReactNode } from "react";
import { eChartsChart } from "@/components/late-parts";
import type { DashboardBarOption } from "@/lib/factory-dashboard/dashboard-bar-chart";
import type { SandboxDailyCostOption } from "@/lib/usage-analytics/sandbox-daily-cost-chart";
import type { UsageChartOption } from "@/lib/usage-analytics/usage-chart-option";

export interface EChartsContainerProps {
  readonly option:
    | UsageChartOption
    | DashboardBarOption
    | SandboxDailyCostOption;
  readonly className: string;
  /** The chart is a single opaque graphic to assistive tech - name it. */
  readonly ariaLabel: string;
  readonly testId: string;
  readonly onGridRect?: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => void;
}

/**
 * Every usage surface renders charts through this one wrapper so the
 * renderer/theming decisions live in exactly one place. It holds the chart's
 * place until the chart's code is here, and a chart that cannot load says so
 * there: the figures beside it stay usable.
 */
export function EChartsContainer(props: EChartsContainerProps): ReactNode {
  const loaded = eChartsChart.useLoaded();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let mounted = true;
    eChartsChart.preload().catch(() => {
      if (mounted) setFailed(true);
    });
    return () => {
      mounted = false;
    };
  }, []);
  if (loaded) return <eChartsChart.WhenLoaded {...props} />;
  return (
    <div
      role="img"
      aria-label={props.ariaLabel}
      aria-busy={!failed}
      data-testid={props.testId}
      className={props.className}
    >
      {failed ? (
        <p className="flex h-full items-center justify-center text-ui-sm text-muted-foreground">
          This chart could not load. Reload the app to try again.
        </p>
      ) : null}
    </div>
  );
}
