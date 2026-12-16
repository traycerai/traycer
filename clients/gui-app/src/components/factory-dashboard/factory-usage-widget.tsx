import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { UsageCostFigure } from "@/components/usage-analytics/usage-cost-figure";
import { UsageDailyChart } from "@/components/usage-analytics/usage-daily-chart";
import {
  FactoryBarsBody,
  FactoryChoiceToggle,
  FactoryRowsTable,
  FactoryStatBody,
  FactoryWidgetCard,
} from "@/components/factory-dashboard/factory-widget-card";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  usageMetricOfWidget,
  type FactoryUsageWidget as FactoryUsageWidgetConfig,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  USAGE_BREAKDOWNS_ID,
  USAGE_SCOPE_NOTE,
} from "@/lib/factory-dashboard/factory-dashboard-layout";
import {
  USAGE_EMPTY_COPY,
  usageBarRows,
  usageStatFigure,
  usageTable,
  usageWidgetChart,
  usageWidgetTitle,
} from "@/lib/factory-dashboard/factory-usage-figures";
import type { BarsMode } from "@/lib/factory-dashboard/factory-work-figures";
import type { UsageMetric } from "@/lib/usage-analytics/usage-chart-data";
import { USAGE_METRIC_LABELS } from "@/lib/usage-analytics/usage-metric-labels";

interface UsageBreakdowns {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * A usage widget drawn as its configuration asks, from the same
 * `host.usage.summary` answer the task's usage panel reads. Usage never takes
 * a work filter, so it is the whole task's whatever the label filter says.
 *
 * `breakdowns` is set on the widget that stands for the task's usage panel
 * when a bot has drawn it as something other than the daily chart: the
 * widget then opens the full panel (sandboxes, harness split, daily chart,
 * by agent) below itself, so the breakdowns stay one press away.
 */
export function FactoryUsageWidget(props: {
  readonly widget: FactoryUsageWidgetConfig;
  readonly data: UsageSummaryResponse | undefined;
  readonly failed: boolean;
  readonly labelFilterActive: boolean;
  readonly breakdowns: UsageBreakdowns | null;
}): ReactNode {
  const { widget } = props;
  const metric = usageMetricOfWidget(widget);
  const [barsMode, setBarsMode] = useState<BarsMode>(
    widget.visualization === "share" ? "share" : "bars",
  );
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={usageWidgetTitle(widget, metric)}
      span={widget.layout.span}
      controls={
        <UsageWidgetControls
          widget={widget}
          metric={metric}
          barsMode={barsMode}
          onBarsModeChange={setBarsMode}
          breakdowns={props.breakdowns}
        />
      }
      notes={props.labelFilterActive ? [USAGE_SCOPE_NOTE] : []}
    >
      <UsageWidgetState
        widget={widget}
        metric={metric}
        data={props.data}
        failed={props.failed}
        breakdownsOffered={props.breakdowns !== null}
        barsMode={barsMode}
      />
    </FactoryWidgetCard>
  );
}

function UsageWidgetControls(props: {
  readonly widget: FactoryUsageWidgetConfig;
  readonly metric: UsageMetric;
  readonly barsMode: BarsMode;
  readonly onBarsModeChange: (mode: BarsMode) => void;
  readonly breakdowns: UsageBreakdowns | null;
}): ReactNode {
  const { widget, breakdowns } = props;
  const switchesShare =
    widget.visualization === "bars" || widget.visualization === "share";
  if (!switchesShare && breakdowns === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {switchesShare ? (
        <FactoryChoiceToggle
          label="Show as"
          value={props.barsMode}
          options={[
            { value: "bars", label: USAGE_METRIC_LABELS[props.metric] },
            { value: "share", label: "Share" },
          ]}
          onChange={props.onBarsModeChange}
          testIdPrefix={`factory-widget-${widget.widgetId}-mode`}
        />
      ) : null}
      {breakdowns === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={breakdowns.open}
          aria-controls={USAGE_BREAKDOWNS_ID}
          data-testid="factory-usage-breakdowns-toggle"
          onClick={() => breakdowns.onOpenChange(!breakdowns.open)}
        >
          Breakdowns
          <ChevronDown data-icon="inline-end" aria-hidden />
        </Button>
      )}
    </div>
  );
}

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

/** What the widget can show right now: a failure, a wait, or its figure. */
function UsageWidgetState(props: {
  readonly widget: FactoryUsageWidgetConfig;
  readonly metric: UsageMetric;
  readonly data: UsageSummaryResponse | undefined;
  readonly failed: boolean;
  readonly breakdownsOffered: boolean;
  readonly barsMode: BarsMode;
}): ReactNode {
  const { data } = props;
  if (props.failed) {
    return (
      <p className={MUTED_TEXT}>
        {props.breakdownsOffered
          ? "Couldn't load usage. Open Breakdowns to retry."
          : "Couldn't load usage."}
      </p>
    );
  }
  if (data === undefined) return <Skeleton className="h-10 w-full" />;
  if (data.summary.totals.factCount === 0) {
    return <p className={MUTED_TEXT}>{USAGE_EMPTY_COPY}</p>;
  }
  return (
    <UsageWidgetFigure
      widget={props.widget}
      metric={props.metric}
      data={data}
      barsMode={props.barsMode}
    />
  );
}

function UsageWidgetFigure(props: {
  readonly widget: FactoryUsageWidgetConfig;
  readonly metric: UsageMetric;
  readonly data: UsageSummaryResponse;
  readonly barsMode: BarsMode;
}): ReactNode {
  const { widget, metric, data } = props;
  switch (widget.visualization) {
    case "stat":
      return <UsageStat data={data} metric={metric} />;
    case "bars":
    case "share":
      return (
        <FactoryBarsBody
          rows={usageBarRows(widget, data.summary, metric, props.barsMode)}
          empty={USAGE_EMPTY_COPY}
        />
      );
    case "timeseries":
      return <UsageChart widget={widget} data={data} metric={metric} />;
    case "table": {
      const table = usageTable(widget, data.summary, metric);
      return (
        <FactoryRowsTable
          columns={table.columns}
          rows={table.rows}
          empty={USAGE_EMPTY_COPY}
        />
      );
    }
  }
}

/** Cost keeps the usage panel's figure, with its coverage notes. */
function UsageStat(props: {
  readonly data: UsageSummaryResponse;
  readonly metric: UsageMetric;
}): ReactNode {
  const { data, metric } = props;
  if (metric === "cost") {
    return (
      <UsageCostFigure
        totals={data.summary.totals}
        coverage={data.coverage}
        servedBy={data.servedBy}
        hostScopeName={null}
        size="default"
      />
    );
  }
  const figure = usageStatFigure(data.summary, metric);
  return <FactoryStatBody value={figure.value} detail={figure.detail} />;
}

function UsageChart(props: {
  readonly widget: FactoryUsageWidgetConfig;
  readonly data: UsageSummaryResponse;
  readonly metric: UsageMetric;
}): ReactNode {
  const { widget, metric } = props;
  const chart = usageWidgetChart(widget, props.data.summary, metric);
  return (
    <UsageDailyChart
      key={`${widget.widgetId}:${chart.groupBy ?? "total"}`}
      columns={chart.columns}
      scale={chart.scale}
      metric={metric}
      groupBy={chart.groupBy ?? { caption: usageWidgetTitle(widget, metric) }}
    />
  );
}
