import type { FactoryTraffic } from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState } from "react";
import { chartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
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
  type FactoryWorkWidget,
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
import { Segmented } from "../../../parts";
import { BarChart, CHART_HEIGHT } from "../BarChart";
import {
  BarRows,
  Card,
  Failed,
  Ghost,
  Muted,
  NotByLabel,
  RowsTable,
  StatBody,
} from "../Card";
import type { WorkMetrics } from "../metrics";
import { useTabScope } from "../scope";

const TRAFFIC: readonly { value: FactoryTraffic; label: string }[] = [
  { value: "all", label: "All" },
  { value: "external", label: "External" },
  { value: "internal", label: "Internal" },
];
const MODES: readonly { value: BarsMode; label: string }[] = [
  { value: "bars", label: "Count" },
  { value: "share", label: "Share" },
];

/**
 * One work or message widget as its configuration draws it. The switches are
 * the person's own view for this visit; the saved chart stays as it is.
 */
export function WorkWidget({ widget }: { widget: FactoryWorkWidget }) {
  const { labelFilter, metrics: tab, range } = useTabScope();
  const metrics = tab.forWidget(widget.widgetId);
  const [traffic, setTraffic] = useState<FactoryTraffic>(
    widget.query.filters.traffic,
  );
  const [mode, setMode] = useState<BarsMode>(
    widget.visualization === "share" ? "share" : "bars",
  );
  const weekly = drawsWeeks(widget, range.weekly);
  const title = factoryWidgetTitle(widget, traffic);
  return (
    <Card
      widgetId={widget.widgetId}
      title={weekly ? perWeekTitle(title) : title}
      heading={null}
      controls={null}
      draws={widget.visualization === "timeseries" ? "bars" : "other"}
      notes={workWidgetNotes({
        widget,
        result: factoryOkResult(metrics.result),
        window: metrics.window,
        labelFilterActive: labelFilter.length > 0,
      })}
    >
      {offersTrafficSwitch(widget) && (
        <Segmented
          label="Messages to show"
          options={TRAFFIC}
          value={traffic}
          onChange={setTraffic}
        />
      )}
      {offersShareSwitch(widget) && (
        <Segmented
          label="Show as"
          options={MODES}
          value={mode}
          onChange={setMode}
        />
      )}
      <State
        widget={widget}
        metrics={metrics}
        weekly={weekly}
        traffic={traffic}
        mode={mode}
      />
    </Card>
  );
}

/** What the widget can show right now: a refusal, a wait, or its figures. */
function State({
  widget,
  metrics,
  weekly,
  traffic,
  mode,
}: {
  widget: FactoryWorkWidget;
  metrics: WorkMetrics;
  weekly: boolean;
  traffic: FactoryTraffic;
  mode: BarsMode;
}) {
  const { result } = metrics;
  if (metrics.hiddenByLabels) return <NotByLabel />;
  if (metrics.tooManyLabels)
    return (
      <Muted>
        Too many label filters for this widget. Remove one to see it.
      </Muted>
    );
  if (metrics.failed) return <Failed onRetry={metrics.retry} />;
  if (result === null)
    return (
      <Ghost
        height={widget.visualization === "stat" ? 48 : CHART_HEIGHT.wide}
      />
    );
  if (result.status === "unavailable")
    return <Muted>{unavailableCopy(result.reason)}</Muted>;
  switch (widget.visualization) {
    case "stat": {
      const figure = factoryStatFigure({
        widget,
        result,
        companion: factoryOkResult(metrics.companion),
        traffic,
      });
      return (
        <StatBody
          value={figure.value}
          details={figure.details}
          more={null}
          onOpen={null}
        />
      );
    }
    case "bars":
    case "share":
      return (
        <BarRows
          rows={workBarRows(widget, result, traffic, mode)}
          empty={workEmptyCopy(widget)}
        />
      );
    case "timeseries":
      return metrics.window === null ? (
        <Ghost height={CHART_HEIGHT.wide} />
      ) : (
        <Chart
          widget={widget}
          result={result}
          window={metrics.window}
          weekly={weekly}
          traffic={traffic}
        />
      );
    case "table":
      return (
        <RowsTable
          columns={workTableColumns(widget)}
          rows={workTableRows(widget, result, traffic)}
          empty={workEmptyCopy(widget)}
        />
      );
  }
}

function Chart({
  widget,
  result,
  window,
  weekly,
  traffic,
}: {
  widget: FactoryWorkWidget;
  result: FactoryMetricsOkResult;
  window: MetricsWindow;
  weekly: boolean;
  traffic: FactoryTraffic;
}) {
  const chart = useMemo(
    () =>
      buildFactoryChart({
        widget,
        result,
        days: chartDays(factoryWindowDays(window), weekly),
        traffic,
      }),
    [widget, result, window, weekly, traffic],
  );
  return (
    <BarChart
      columns={chart.columns}
      scale={chart.scale}
      weekly={weekly}
      formatValue={chart.formatValue}
      caption={factoryWidgetTitle(widget, traffic)}
      totals={chart.totals}
      size="wide"
      hides={false}
    />
  );
}
