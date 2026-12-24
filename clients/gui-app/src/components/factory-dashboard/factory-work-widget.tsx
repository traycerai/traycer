import { useState, type ReactNode } from "react";
import type {
  FactoryMetricResult,
  FactoryTraffic,
} from "@traycer/protocol/host/factory-dashboard";
import { Skeleton } from "@/components/ui/skeleton";
import { UsageDailyChart } from "@/components/usage-analytics/usage-daily-chart";
import {
  FactoryBarsBody,
  FactoryChoiceToggle,
  FactoryRowsTable,
  FactoryStatBody,
  FactoryWidgetCard,
} from "@/components/factory-dashboard/factory-widget-card";
import {
  buildFactoryChart,
  factoryWindowDays,
} from "@/lib/factory-dashboard/factory-dashboard-chart";
import {
  factoryStatFigure,
  factoryWidgetTitle,
  offersTrafficSwitch,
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

interface FactoryWorkWidgetProps {
  readonly widget: FactoryWorkWidgetConfig;
  /** `null` while its request is on its way. */
  readonly result: FactoryMetricResult | null;
  /** The stat's second figure (`planFactoryMetrics`), when it has one. */
  readonly companion: FactoryMetricResult | null;
  readonly window: MetricsWindow | null;
  /** A request behind this dashboard failed; the dashboard offers Retry. */
  readonly failed: boolean;
  readonly tooManyLabels: boolean;
  /** A usage figure under a label filter: turns belong to no work item. */
  readonly hiddenByLabels: boolean;
  readonly labelFilterActive: boolean;
}

/**
 * One work or message widget as its configuration draws it. The traffic and
 * count/share switches are the person's own view of the widget for this
 * visit; the saved configuration stays as the bot left it.
 */
export function FactoryWorkWidget(props: FactoryWorkWidgetProps): ReactNode {
  const { widget } = props;
  const [traffic, setTraffic] = useState<FactoryTraffic>(
    widget.query.filters.traffic,
  );
  const [barsMode, setBarsMode] = useState<BarsMode>(
    widget.visualization === "share" ? "share" : "bars",
  );
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, traffic)}
      span={widget.layout.span}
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
        result: factoryOkResult(props.result),
        window: props.window,
        labelFilterActive: props.labelFilterActive,
      })}
    >
      <WorkWidgetState {...props} traffic={traffic} barsMode={barsMode} />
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
function WorkWidgetState(
  props: FactoryWorkWidgetProps & {
    readonly traffic: FactoryTraffic;
    readonly barsMode: BarsMode;
  },
): ReactNode {
  const { result } = props;
  if (props.hiddenByLabels) {
    return <p className={MUTED_TEXT}>Not shown with a label filter.</p>;
  }
  if (props.tooManyLabels) {
    return (
      <p className={MUTED_TEXT}>
        Too many label filters for this widget. Remove one to see it.
      </p>
    );
  }
  if (result === null) {
    if (props.failed) return <p className={MUTED_TEXT}>Couldn't load.</p>;
    return <Skeleton className="h-10 w-full" />;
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
      widget={props.widget}
      result={result}
      companion={factoryOkResult(props.companion)}
      window={props.window}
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
      return <FactoryStatBody value={figure.value} detail={figure.detail} />;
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
  readonly traffic: FactoryTraffic;
}): ReactNode {
  const { widget, traffic } = props;
  if (props.window === null) return <Skeleton className="h-40 w-full" />;
  const chart = buildFactoryChart({
    widget,
    result: props.result,
    days: factoryWindowDays(props.window),
    traffic,
  });
  return (
    <UsageDailyChart
      key={`${widget.widgetId}:${traffic}`}
      columns={chart.columns}
      scale={chart.scale}
      metric="turns"
      groupBy={{ caption: factoryWidgetTitle(widget, traffic) }}
      formatValue={chart.formatValue}
      missingAsGap={chart.ratio}
    />
  );
}
