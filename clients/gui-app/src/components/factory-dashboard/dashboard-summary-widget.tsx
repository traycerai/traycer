import { useMemo, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { FactoryBuiltInTabId } from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardBarChart } from "@/components/factory-dashboard/dashboard-bar-chart";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import { useDashboardSandboxes } from "@/hooks/factory-dashboard/use-dashboard-sandboxes";
import { TASK_SANDBOX_PAGE_ROWS } from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import { useDashboardUsageQuery } from "@/hooks/factory-dashboard/use-dashboard-usage-query";
import {
  useWorkSummary,
  type WorkSummary,
} from "@/hooks/factory-dashboard/use-work-summary";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  chartDays,
  dashboardChartHeight,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import { DELIVERIES_WIDGET } from "@/lib/factory-dashboard/dashboard-summary";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  buildUsageBars,
  formatUsageMetric,
  usageCostFigure,
  usageCostGaps,
  usageWindowDays,
} from "@/lib/factory-dashboard/dashboard-usage";
import {
  buildFactoryChart,
  factoryWindowDays,
} from "@/lib/factory-dashboard/factory-dashboard-chart";
import {
  factoryWidgetTitle,
  freshnessNote,
  perWeekTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { cn } from "@/lib/utils";

type SummaryWidget = DashboardWidgetOf<"summary">;

/** One of Overview's two cards: the period's work, or its usage. */
export function DashboardSummaryWidget(props: {
  readonly widget: SummaryWidget;
}): ReactNode {
  return props.widget.query.of === "work" ? (
    <WorkSummaryCard widget={props.widget} />
  ) : (
    <UsageSummaryCard widget={props.widget} />
  );
}

const CAPTION = "text-ui-xs text-muted-foreground";

/** The way to the tab a card sums up; nothing while that tab is removed. */
function OpenTabLink(props: {
  readonly tabId: Extract<FactoryBuiltInTabId, "work" | "usage">;
}): ReactNode {
  const open = useDashboardTabScope().openerFor(props.tabId);
  if (open === null) return null;
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      className="-mr-2"
      data-testid={`dashboard-open-${props.tabId}`}
      data-usage-export-exclude=""
      onClick={open}
    >
      {props.tabId === "work" ? "Open Work" : "Open Usage"}
      <ChevronRight data-icon="inline-end" aria-hidden />
    </Button>
  );
}

/** A card's own figure, with the period before beside it. */
function HeroFigure(props: {
  readonly value: string;
  readonly before: string | null;
}): ReactNode {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span
        className="text-title-lg font-semibold"
        data-testid="dashboard-summary-value"
      >
        {props.value}
      </span>
      {props.before === null ? null : (
        <span className={CAPTION} data-testid="dashboard-summary-before">
          {props.before}
        </span>
      )}
    </p>
  );
}

function SummaryLoading(): ReactNode {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-1.5">
      <Skeleton className="h-9 w-1/2" />
      <Skeleton className="my-1 h-4 w-1/3" />
      <Skeleton className={dashboardChartHeight("half")} />
    </div>
  );
}

function WorkSummaryCard(props: { readonly widget: SummaryWidget }): ReactNode {
  const { widget } = props;
  const scope = useDashboardTabScope();
  const work = useWorkSummary(scope);
  const delivered = work.deliveries?.result.total.count ?? null;
  const nothingYet = delivered === 0 && scope.range.coversTask;
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      frame="card"
      controls={
        delivered === null || nothingYet ? null : <OpenTabLink tabId="work" />
      }
      notes={[
        scope.range.workCapped && delivered !== null ? "Last 366 days" : null,
        freshnessNote(work.freshness),
      ].filter((note) => note !== null)}
    >
      <WorkSummaryState work={work} nothingYet={nothingYet} />
    </FactoryWidgetCard>
  );
}

function WorkSummaryState(props: {
  readonly work: WorkSummary;
  readonly nothingYet: boolean;
}): ReactNode {
  const { work, nothingYet } = props;
  const { range, labelFilter } = useDashboardTabScope();
  if (work.failed) {
    return <FactoryWidgetFailed height="h-48" onRetry={work.retry} />;
  }
  if (work.deliveries === null) return <SummaryLoading />;
  if (nothingYet) {
    return labelFilter.length > 0 ? (
      <p className={CAPTION}>No work with this label.</p>
    ) : (
      <div className="flex flex-1 flex-col justify-center gap-1.5 py-6">
        <p className="text-ui-sm font-medium">Nothing delivered yet</p>
        <p className={CAPTION}>
          Pull requests, reviews, artifacts and answers show here once an agent
          delivers one.
        </p>
      </div>
    );
  }
  const { total } = work.deliveries.result;
  return (
    <>
      <HeroFigure
        value={`${formatCount(total.count)} delivered`}
        before={
          work.before === null
            ? null
            : `${formatCount(work.before)} ${range.priorLabel ?? ""}`
        }
      />
      <WorkChanges revised={work.revised} openDefects={work.openDefects} />
      <DeliveriesChart deliveries={work.deliveries} />
    </>
  );
}

/** What was revised, and the defects still open, each a way into Work. */
function WorkChanges(props: {
  readonly revised: number | null;
  readonly openDefects: number | null;
}): ReactNode {
  const { openWorkList } = useDashboardTabScope();
  const { revised, openDefects } = props;
  if (revised === null || openDefects === null) return null;
  const revisedText = `${formatCount(revised)} revised`;
  const defectsText = `${formatCount(openDefects)} open ${openDefects === 1 ? "defect" : "defects"}`;
  return (
    <p className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
      {openWorkList === null || revised === 0 ? (
        <span>{revisedText}</span>
      ) : (
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          data-testid="dashboard-summary-revised"
          onClick={() => openWorkList("revised")}
        >
          {revisedText}
        </Button>
      )}
      {openDefects > 0 && openWorkList === null ? (
        <span>{defectsText}</span>
      ) : null}
      {openDefects === 0 || openWorkList === null ? null : (
        <Button
          type="button"
          variant="warning"
          size="pill"
          data-testid="dashboard-summary-defects"
          onClick={() => openWorkList("open_defect")}
        >
          {defectsText}
          <ChevronRight
            data-icon="inline-end"
            aria-hidden
            data-usage-export-exclude=""
          />
        </Button>
      )}
    </p>
  );
}

function FirstDayNote(): ReactNode {
  return <p className={CAPTION}>Daily bars start tomorrow.</p>;
}

function DeliveriesChart(props: {
  readonly deliveries: NonNullable<WorkSummary["deliveries"]>;
}): ReactNode {
  const { result, window } = props.deliveries;
  const { weekly, firstDay } = useDashboardTabScope().range;
  const chart = useMemo(
    () =>
      buildFactoryChart({
        widget: DELIVERIES_WIDGET,
        result,
        days: chartDays(factoryWindowDays(window), weekly),
        traffic: "all",
      }),
    [result, weekly, window],
  );
  if (firstDay) return <FirstDayNote />;
  const title = factoryWidgetTitle(DELIVERIES_WIDGET, "all");
  return (
    <DashboardBarChart
      columns={chart.columns}
      scale={chart.scale}
      weekly={weekly}
      formatValue={chart.formatValue}
      caption={weekly ? perWeekTitle(title) : title}
      totals={chart.totals}
      size="half"
    />
  );
}

function UsageSummaryCard(props: {
  readonly widget: SummaryWidget;
}): ReactNode {
  const { widget } = props;
  const scope = useDashboardTabScope();
  const { range, labelFilter } = scope;
  const usage = useDashboardUsageQuery(scope, {
    withPrior: false,
    enabled: true,
  });
  const both = useDashboardUsageQuery(scope, {
    withPrior: true,
    enabled: range.priorLabel !== null,
  });
  const body = (): ReactNode => {
    if (labelFilter.length > 0)
      return (
        <p className="text-ui-sm text-muted-foreground">
          Not available by label
        </p>
      );
    if (usage.error !== null)
      return (
        <FactoryWidgetFailed
          height="h-48"
          onRetry={() => retryDashboardRead(scope.hostId, usage.refetch)}
        />
      );
    if (usage.data === undefined)
      return (
        <>
          <SummaryLoading />
          <SandboxesLine />
        </>
      );
    return (
      <UsageSummaryFigures
        usage={usage.data}
        withPrior={range.priorLabel === null ? undefined : both.data}
      />
    );
  };
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      frame="card"
      controls={
        usage.data === undefined || range.firstDay ? null : (
          <OpenTabLink tabId="usage" />
        )
      }
      notes={[]}
    >
      {body()}
    </FactoryWidgetCard>
  );
}

/** What the period before cost, out of an answer that covers both. */
function costBefore(
  withPrior: UsageSummaryResponse,
  days: readonly string[],
): number {
  return withPrior.summary.buckets.reduce(
    (sum, bucket) => (bucket.day < days[0] ? sum + bucket.knownCostUsd : sum),
    0,
  );
}

function UsageSummaryFigures(props: {
  readonly usage: UsageSummaryResponse;
  readonly withPrior: UsageSummaryResponse | undefined;
}): ReactNode {
  const { usage, withPrior } = props;
  const { range } = useDashboardTabScope();
  const days = usageWindowDays(usage.summary.window);
  const before =
    withPrior === undefined
      ? null
      : `${formatUsageMetric(costBefore(withPrior, days), "usage.cost")} ${range.priorLabel ?? ""}`;
  return (
    <>
      <HeroFigure value={usageCostFigure(usage)} before={before} />
      <p className={cn(CAPTION, "flex min-h-6 items-center")}>
        * Estimated model cost, if billed at full API rate
      </p>
      {usageCostGaps(usage).map((note) => (
        <p key={note} className={CAPTION}>
          {note}
        </p>
      ))}
      <CostChart usage={usage} days={days} />
      <SandboxesLine />
    </>
  );
}

function CostChart(props: {
  readonly usage: UsageSummaryResponse;
  readonly days: readonly string[];
}): ReactNode {
  const { usage, days } = props;
  const { weekly, firstDay } = useDashboardTabScope().range;
  if (firstDay) return <FirstDayNote />;
  return (
    <DashboardBarChart
      {...buildUsageBars({
        buckets: usage.summary.buckets,
        days: chartDays(days, weekly),
        metric: "usage.cost",
        groupBy: "harness",
      })}
      weekly={weekly}
      formatValue={formatCost}
      caption={
        weekly
          ? "Est. model cost per week by harness"
          : "Est. model cost per day by harness"
      }
      size="half"
    />
  );
}

function formatCost(value: number): string {
  return formatUsageMetric(value, "usage.cost");
}

/**
 * Sandboxes are charged for real, so their amount never joins the estimate.
 * The line keeps its place while the amount is read, unless the task is known
 * to have had no sandbox.
 */
function SandboxesLine(): ReactNode {
  const { openerFor } = useDashboardTabScope();
  const { view, without, hasNone } = useDashboardSandboxes({
    sortBy: "charge",
    limit: TASK_SANDBOX_PAGE_ROWS,
  });
  const charged = view?.chargedMc ?? null;
  const loading = view?.loading ?? without === "loading";
  if (charged === null)
    return loading && !hasNone ? <p className="h-4" /> : null;
  if (charged === 0) return null;
  const amount = formatSandboxMillicredits(charged);
  const open = openerFor("usage");
  return (
    <p className={cn(CAPTION, "h-4")} data-testid="dashboard-summary-sandboxes">
      Sandboxes{" "}
      {open === null ? (
        amount
      ) : (
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          onClick={open}
        >
          {amount}
        </Button>
      )}
      , charged separately
    </p>
  );
}
