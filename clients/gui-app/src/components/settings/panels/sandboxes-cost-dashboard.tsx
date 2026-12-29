import type { CSSProperties, ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SandboxDailyCostChart } from "@/components/usage-analytics/sandbox-daily-cost-chart";
import { UsageWindowPicker } from "@/components/usage-analytics/usage-window-picker";
import {
  SANDBOX_DASHBOARD_TOP_ROWS,
  type SandboxesCostDashboardState,
  type TopChargedSandboxRow,
} from "@/hooks/sandboxes/use-sandboxes-cost-dashboard";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { formatSandboxCompactDateRange } from "@/lib/usage-analytics/sandbox-daily-cost-chart";

import { cn } from "@/lib/utils";

function formatTotalLabel(state: SandboxesCostDashboardState): string {
  if (state.empty) return formatSandboxMillicredits(0);
  const totalMc = state.summary?.totals?.settledAmountMc ?? null;
  if (totalMc === null) return "—";
  return formatSandboxMillicredits(totalMc);
}

function ChartPaneBody(props: {
  readonly state: SandboxesCostDashboardState;
}): ReactNode {
  const { state } = props;
  if (state.loading) {
    return (
      <Skeleton
        className="h-36 w-full"
        data-testid="sandboxes-cost-chart-loading"
      />
    );
  }
  if (state.empty) {
    return (
      <p className="text-ui-sm text-muted-foreground">
        No sandbox usage in this period.
      </p>
    );
  }
  if (!state.dailyAvailable) {
    return (
      <div className="flex flex-1 flex-col justify-center gap-1">
        {state.catchingUp ? (
          <p className="text-ui-xs text-muted-foreground">
            Sandbox charges are still catching up.
          </p>
        ) : null}
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="sandboxes-cost-daily-unavailable"
        >
          Daily breakdown unavailable.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-1 flex-col gap-2">
      {state.catchingUp ? (
        <p className="text-ui-xs text-muted-foreground">
          Sandbox charges are still catching up.
        </p>
      ) : null}
      <SandboxDailyCostChart
        days={state.days}
        dailyTotals={state.summary?.totals?.days ?? []}
        todayDate={state.todayDate}
        caption={`Cost per day, last ${String(state.windowDays)} days`}
        size="compact"
        testId="sandboxes-cost-chart"
      />
    </div>
  );
}

function TopChargeItem(props: {
  readonly row: TopChargedSandboxRow;
  readonly maxRowMc: number;
  readonly onOpenUsage: (sandboxId: string | null) => void;
}): ReactNode {
  const { row, maxRowMc, onOpenUsage } = props;
  const ratio =
    maxRowMc > 0
      ? Math.max(0, Math.min(100, (row.settledAmountMc / maxRowMc) * 100))
      : 0;
  return (
    <li className="min-w-0">
      <div className="flex items-baseline justify-between gap-3">
        {row.name === undefined ? (
          <span className="min-w-0 truncate text-ui-sm text-muted-foreground">
            Unavailable
          </span>
        ) : (
          <button
            type="button"
            className="min-w-0 truncate text-left text-ui-sm text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
            data-sandbox-id={row.sandboxId}
            onClick={() => onOpenUsage(row.sandboxId)}
          >
            {row.name}
          </button>
        )}
        <span className="shrink-0 text-ui-sm font-medium tabular-nums">
          {formatSandboxMillicredits(row.settledAmountMc)}
        </span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-foreground/8">
        <div
          className="h-full w-(--bar-pct) rounded-full bg-(--usage-series-1)"
          style={{ "--bar-pct": `${ratio.toFixed(1)}%` } as CSSProperties}
        />
      </div>
    </li>
  );
}

function TopChargesPaneBody(props: {
  readonly state: SandboxesCostDashboardState;
}): ReactNode {
  const { state } = props;
  if (state.loading) {
    return (
      <div
        className="flex flex-col gap-2.5"
        data-testid="sandboxes-cost-top-loading"
      >
        {Array.from({ length: SANDBOX_DASHBOARD_TOP_ROWS }, (_, index) => (
          <div key={index} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-4 w-12" />
            </div>
            <Skeleton className="h-1.5 w-full" />
          </div>
        ))}
      </div>
    );
  }
  if (state.topRows.length === 0) {
    return (
      <div className="flex flex-1 items-center">
        <p className="text-ui-sm text-muted-foreground">—</p>
      </div>
    );
  }
  const maxRowMc = Math.max(
    0,
    ...state.topRows.map((row) => Math.max(0, row.settledAmountMc)),
  );
  return (
    <ul
      className="usage-chart-root flex flex-col gap-2.5"
      data-testid="sandboxes-cost-top"
    >
      {state.topRows.map((row) => (
        <TopChargeItem
          key={row.sandboxId}
          row={row}
          maxRowMc={maxRowMc}
          onOpenUsage={state.onOpenUsage}
        />
      ))}
    </ul>
  );
}

/**
 * Cost dashboard card above the sandbox list on Settings › Sandboxes:
 * left half shows the period total, 7/30/90 switch, and daily cost bars;
 * right half shows the top 5 highest-charged sandboxes with "See all".
 */
export function SandboxesCostDashboard(props: {
  readonly state: SandboxesCostDashboardState;
}): ReactNode {
  const { state } = props;
  if (!state.visible) return null;
  if (state.unavailable) {
    return (
      <section
        aria-label="Cost"
        data-testid="sandboxes-cost-dashboard"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/40 px-4 py-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-ui-sm text-muted-foreground">
            Sandbox usage unavailable.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Retry sandbox usage"
            disabled={state.retrying}
            aria-busy={state.retrying}
            onClick={state.onRetry}
          >
            {state.retrying ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Retry
          </Button>
        </div>
        {state.canSwitchWindow ? (
          <UsageWindowPicker
            windowDays={state.windowDays}
            onChange={state.onWindowDaysChange}
            triggerClassName={undefined}
          />
        ) : null}
      </section>
    );
  }
  const range = formatSandboxCompactDateRange(state.days);
  return (
    <section
      aria-label="Cost"
      data-testid="sandboxes-cost-dashboard"
      className={cn(
        "grid grid-cols-1 rounded-xl border border-border/60 bg-card/40",
        !state.empty &&
          "divide-y divide-border/60 @min-[44rem]/sandboxes:grid-cols-[1.35fr_1fr] @min-[44rem]/sandboxes:divide-x @min-[44rem]/sandboxes:divide-y-0",
      )}
    >
      <div className="flex min-w-0 flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="block text-ui-xs text-muted-foreground">
              {range === "" ? "Charged" : `Charged, ${range}`}
            </span>
            {state.loading ? (
              <Skeleton
                className="mt-1 h-7 w-24"
                data-testid="sandboxes-cost-total-loading"
              />
            ) : (
              <p
                className="text-title-md font-semibold tabular-nums"
                data-testid="sandboxes-cost-total"
              >
                {formatTotalLabel(state)}
              </p>
            )}
          </div>
          <UsageWindowPicker
            windowDays={state.windowDays}
            onChange={state.onWindowDaysChange}
            triggerClassName={undefined}
          />
        </div>
        <ChartPaneBody state={state} />
      </div>
      {state.empty ? null : (
        <div className="flex min-w-0 flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-ui-sm font-semibold">Highest charges</h2>
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              data-testid="sandboxes-cost-see-all"
              onClick={() => state.onOpenUsage(null)}
            >
              See all
            </Button>
          </div>
          <TopChargesPaneBody state={state} />
        </div>
      )}
    </section>
  );
}
