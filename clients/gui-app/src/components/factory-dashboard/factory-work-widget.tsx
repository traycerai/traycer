import { useMemo, useState, type ReactNode } from "react";
import type { FactoryTraffic } from "@traycer/protocol/host/factory-dashboard";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardBarChart } from "@/components/factory-dashboard/dashboard-bar-chart";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  FactoryBarsBody,
  FactoryChoiceToggle,
  FactoryRowsTable,
  FactoryStatBody,
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import type { WorkWidgetMetrics } from "@/hooks/factory-dashboard/use-dashboard-tab-metrics";
import {
  chartDays,
  dashboardChartHeight,
  STAT_HEIGHT,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  buildFactoryChart,
  drawsWeeks,
  factoryWindowDays,
} from "@/lib/factory-dashboard/factory-dashboard-chart";
import {
  factoryStatFigure,
  factoryWidgetTitle,
  offersTrafficSwitch,
  perWeekTitle,
  unavailableCopy,
  type FactoryMetricsOkResult,
  type FactoryWorkWidget as FactoryWorkWidgetConfig,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  factoryOkResult,
  offersShareSwitch,
  workBarRows,
  workEmptyCopy,
  workTableColumns,
  workTableRows,
  workWidgetNotes,
  type BarsMode,
  type MetricsWindow,
} from "@/lib/factory-dashboard/factory-work-figures";

const TRAFFIC_OPTIONS: ReadonlyArray<{
  readonly value: FactoryTraffic;
  readonly label: string;
}> = [
  { value: "all", label: "All" },
  { value: "external", label: "External" },
  { value: "internal", label: "Internal" },
];

const BARS_MODE_OPTIONS: ReadonlyArray<{
  readonly value: BarsMode;
  readonly label: string;
}> = [
  { value: "bars", label: "Count" },
  { value: "share", label: "Share" },
];

/**
 * One work or message widget as its configuration draws it. The traffic and
 * count/share switches are the person's own view of the widget for this
 * visit; the saved configuration stays as the bot left it.
 */
export function FactoryWorkWidget(props: {
  readonly widget: FactoryWorkWidgetConfig;
}): ReactNode {
  const { widget } = props;
  const { labelFilter, metrics: tabMetrics, range } = useDashboardTabScope();
  const metrics = tabMetrics.forWidget(widget.widgetId);
  const [traffic, setTraffic] = useState<FactoryTraffic>(
    widget.query.filters.traffic,
  );
  const [barsMode, setBarsMode] = useState<BarsMode>(
    widget.visualization === "share" ? "share" : "bars",
  );
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={
        drawsWeeks(widget, range.weekly)
          ? perWeekTitle(factoryWidgetTitle(widget, traffic))
          : factoryWidgetTitle(widget, traffic)
      }
      span={widget.layout.span}
      frame="card"
      controls={
        <WorkWidgetControls
          widget={widget}
          traffic={traffic}
          onTrafficChange={setTraffic}
          barsMode={barsMode}
          onBarsModeChange={setBarsMode}
        />
      }
      notes={workWidgetNotes({
        widget,
        result: factoryOkResult(metrics.result),
        window: metrics.window,
        labelFilterActive: labelFilter.length > 0,
      })}
    >
      <WorkWidgetState
        widget={widget}
        metrics={metrics}
        weekly={drawsWeeks(widget, range.weekly)}
        traffic={traffic}
        barsMode={barsMode}
      />
    </FactoryWidgetCard>
  );
}

function WorkWidgetControls(props: {
  readonly widget: FactoryWorkWidgetConfig;
  readonly traffic: FactoryTraffic;
  readonly onTrafficChange: (traffic: FactoryTraffic) => void;
  readonly barsMode: BarsMode;
  readonly onBarsModeChange: (mode: BarsMode) => void;
}): ReactNode {
  const { widget } = props;
  const switchesTraffic = offersTrafficSwitch(widget);
  const switchesShare = offersShareSwitch(widget);
  if (!switchesTraffic && !switchesShare) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {switchesTraffic ? (
        <FactoryChoiceToggle
          label="Messages to show"
          value={props.traffic}
          options={TRAFFIC_OPTIONS}
          onChange={props.onTrafficChange}
          testIdPrefix={`factory-widget-${widget.widgetId}-traffic`}
        />
      ) : null}
      {switchesShare ? (
        <FactoryChoiceToggle
          label="Show as"
          value={props.barsMode}
          options={BARS_MODE_OPTIONS}
          onChange={props.onBarsModeChange}
          testIdPrefix={`factory-widget-${widget.widgetId}-mode`}
        />
      ) : null}
    </div>
  );
}

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

/** What the widget can show right now: a refusal, a wait, or its figures. */
function WorkWidgetState(props: {
  readonly widget: FactoryWorkWidgetConfig;
  readonly metrics: WorkWidgetMetrics;
  readonly weekly: boolean;
  readonly traffic: FactoryTraffic;
  readonly barsMode: BarsMode;
}): ReactNode {
  const { metrics, widget } = props;
  const { result } = metrics;
  // A turn belongs to no work item, so no label narrows a usage figure.
  if (metrics.hiddenByLabels) {
    return <p className={MUTED_TEXT}>Not available by label</p>;
  }
  if (metrics.tooManyLabels) {
    return (
      <p className={MUTED_TEXT}>
        Too many label filters for this widget. Remove one to see it.
      </p>
    );
  }
  if (result === null) {
    const height =
      widget.visualization === "stat"
        ? STAT_HEIGHT
        : dashboardChartHeight("wide");
    return metrics.failed ? (
      <FactoryWidgetFailed height={height} onRetry={metrics.retry} />
    ) : (
      <Skeleton className={height} />
    );
  }
  if (result.status === "unavailable") {
    return (
      <p className={MUTED_TEXT} data-testid="factory-widget-unavailable">
        {unavailableCopy(result.reason)}
      </p>
    );
  }
  return (
    <WorkWidgetFigure
      widget={widget}
      result={result}
      companion={factoryOkResult(metrics.companion)}
      window={metrics.window}
      weekly={props.weekly}
      traffic={props.traffic}
      barsMode={props.barsMode}
    />
  );
}

function WorkWidgetFigure(props: {
  readonly widget: FactoryWorkWidgetConfig;
  readonly result: FactoryMetricsOkResult;
  readonly companion: FactoryMetricsOkResult | null;
  readonly window: MetricsWindow | null;
  readonly weekly: boolean;
  readonly traffic: FactoryTraffic;
  readonly barsMode: BarsMode;
}): ReactNode {
  const { widget, result, traffic } = props;
  switch (widget.visualization) {
    case "stat": {
      const figure = factoryStatFigure({
        widget,
        result,
        companion: props.companion,
        traffic,
      });
      return (
        <FactoryStatBody
          value={figure.value}
          details={figure.detail === null ? [] : [figure.detail]}
        />
      );
    }
    case "bars":
    case "share":
      return (
        <FactoryBarsBody
          rows={workBarRows(widget, result, traffic, props.barsMode)}
          empty={workEmptyCopy(widget)}
        />
      );
    case "timeseries":
      return (
        <WorkWidgetChart
          widget={widget}
          result={result}
          window={props.window}
          weekly={props.weekly}
          traffic={traffic}
        />
      );
    case "table":
      return (
        <FactoryRowsTable
          columns={workTableColumns(widget)}
          rows={workTableRows(widget, result, traffic)}
          empty={workEmptyCopy(widget)}
        />
      );
  }
}

function WorkWidgetChart(props: {
  readonly widget: FactoryWorkWidgetConfig;
  readonly result: FactoryMetricsOkResult;
  readonly window: MetricsWindow | null;
  readonly weekly: boolean;
  readonly traffic: FactoryTraffic;
}): ReactNode {
  const { widget, result, window, weekly, traffic } = props;
  const chart = useMemo(
    () =>
      window === null
        ? null
        : buildFactoryChart({
            widget,
            result,
            days: chartDays(factoryWindowDays(window), weekly),
            traffic,
          }),
    [widget, result, window, weekly, traffic],
  );
  if (chart === null)
    return <Skeleton className={dashboardChartHeight("wide")} />;
  return (
    <DashboardBarChart
      columns={chart.columns}
      scale={chart.scale}
      weekly={weekly}
      formatValue={chart.formatValue}
      caption={factoryWidgetTitle(widget, traffic)}
      totals={chart.totals}
      size="wide"
    />
  );
}
