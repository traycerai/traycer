import { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  barLabel,
  chartDays,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  buildUsageBars,
  formatUsageMetric,
  usageChartNotes,
  usageStat,
  usageWindowDays,
} from "@/lib/factory-dashboard/dashboard-usage";
import {
  usageGroupChoices,
  usageMetricChoices,
  type UsageChartView,
} from "@/lib/factory-dashboard/dashboard-usage-choices";
import {
  factoryWidgetTitle,
  perWeekTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { useAppearance } from "../../../appearance";
import { AppText, MenuButton, Symbol } from "../../../parts";
import { BarChart, CHART_HEIGHT } from "../BarChart";
import {
  BarRows,
  Card,
  Failed,
  Ghost,
  Muted,
  NotByLabel,
  StatBody,
} from "../Card";
import { useUsage, type Answer } from "../reads";
import { useTabScope } from "../scope";

type Widget = DashboardWidgetOf<"usage">;
type Summary = Answer<"host.usage.summary">;

/**
 * One figure or chart of the task's usage, all from the period's summary. A
 * daily chart starts as the agent set it, and its viewer may then have it show
 * another figure or split.
 */
export function UsageWidget({ widget: saved }: { widget: Widget }) {
  const { metric, groupBy } = saved.query;
  const [view, setView] = useState<UsageChartView>({ metric, groupBy });
  const widget = useMemo(
    () => ({ ...saved, query: { ...saved.query, ...view } }),
    [saved, view],
  );
  const { range, labelFilter } = useTabScope();
  const answer = useUsage(range, { withPrior: false, enabled: true });
  const title = factoryWidgetTitle(widget, "all");
  const chart = widget.visualization === "timeseries";
  const choices = { widget: saved, view, onChange: setView };
  return (
    <Card
      widgetId={widget.widgetId}
      title={chart && range.weekly ? perWeekTitle(title) : title}
      heading={
        chart && widget.title === null ? (
          <View style={styles.words}>
            <Metric {...choices} />
            <AppText kind="subhead" weight="600">
              {range.weekly ? "per week" : "per day"}
            </AppText>
            <Split {...choices} />
          </View>
        ) : null
      }
      controls={null}
      draws={chart ? "bars" : "other"}
      notes={
        widget.visualization !== "stat" &&
        labelFilter.length === 0 &&
        answer.data !== null
          ? usageChartNotes(answer.data, view.metric)
          : []
      }
    >
      {chart && widget.title !== null && (
        <View style={styles.words}>
          <Metric {...choices} />
          <Split {...choices} />
        </View>
      )}
      <State
        widget={widget}
        data={answer.data}
        failed={answer.error !== null && !answer.loading}
        onRetry={() => void answer.refresh()}
      />
    </Card>
  );
}

function Metric({
  widget,
  view,
  onChange,
}: {
  widget: Widget;
  view: UsageChartView;
  onChange: (view: UsageChartView) => void;
}) {
  return (
    <Word
      label="Figure"
      value={view.metric}
      options={usageMetricChoices(widget)}
      onChange={(metric) => onChange({ ...view, metric })}
    />
  );
}

function Split({
  widget,
  view,
  onChange,
}: {
  widget: Widget;
  view: UsageChartView;
  onChange: (view: UsageChartView) => void;
}) {
  return (
    <>
      {view.groupBy !== null && (
        <AppText kind="subhead" weight="600">
          by
        </AppText>
      )}
      <Word
        label="Split by"
        value={view.groupBy}
        options={usageGroupChoices(widget)}
        onChange={(groupBy) => onChange({ ...view, groupBy })}
      />
    </>
  );
}

/** One word of the heading, which chooses what the bars show. */
function Word<Value extends string | null>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { readonly value: Value; readonly label: string }[];
  onChange: (value: Value) => void;
}) {
  const { colors } = useAppearance();
  const chosen =
    options.find((option) => option.value === value)?.label ?? label;
  return (
    <MenuButton
      title={label}
      items={options.map((option) => ({
        title: option.label,
        selected: option.value === value,
        onPress: () => onChange(option.value),
      }))}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${chosen}`}
        style={styles.word}
      >
        <AppText kind="subhead" weight="600" tone="accent">
          {chosen}
        </AppText>
        <Symbol
          name="chevron.down"
          size={9}
          weight="semibold"
          color={colors.accent}
        />
      </View>
    </MenuButton>
  );
}

function State({
  widget,
  data,
  failed,
  onRetry,
}: {
  widget: Widget;
  data: Summary | null;
  failed: boolean;
  onRetry: () => void;
}) {
  const { labelFilter } = useTabScope();
  const stat = widget.visualization === "stat";
  // A turn belongs to no work item, so no label narrows usage.
  if (labelFilter.length > 0) return <NotByLabel />;
  if (data === null)
    return failed ? (
      <Failed onRetry={onRetry} />
    ) : (
      <Ghost height={stat ? 48 : CHART_HEIGHT.wide} />
    );
  if (stat)
    return <StatBody {...usageStat(data, widget.query.metric)} onOpen={null} />;
  if (data.summary.totals.factCount === 0)
    return <Muted>No usage in this period.</Muted>;
  return <Figure widget={widget} data={data} />;
}

/** Usage over time, or one row per harness, model or day. */
function Figure({ widget, data }: { widget: Widget; data: Summary }) {
  const { weekly } = useTabScope().range;
  const { metric, groupBy } = widget.query;
  const bars = useMemo(
    () =>
      buildUsageBars({
        buckets: data.summary.buckets,
        days: chartDays(usageWindowDays(data.summary.window), weekly),
        metric,
        groupBy,
      }),
    [data, weekly, metric, groupBy],
  );
  const formatValue = useCallback(
    (value: number) => formatUsageMetric(value, metric),
    [metric],
  );
  if (widget.visualization === "timeseries")
    return (
      <BarChart
        // The series a viewer hid are of one split.
        key={String(groupBy)}
        {...bars}
        weekly={weekly}
        formatValue={formatValue}
        caption={factoryWidgetTitle(widget, "all")}
        size="wide"
        hides
      />
    );
  const rows =
    groupBy === null
      ? bars.columns.map((column) => ({
          key: column.day,
          label: barLabel(column.day, weekly),
          magnitude: column.total,
        }))
      : bars.scale.order.map((key) => ({
          key,
          label: bars.scale.labelFor(key),
          magnitude: bars.totals.get(key) ?? 0,
        }));
  return (
    <BarRows
      rows={rows.map((row) => ({
        ...row,
        value: formatValue(row.magnitude),
        secondary: false,
      }))}
      empty="No usage in this period."
    />
  );
}

const styles = StyleSheet.create({
  words: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 5,
  },
  word: { flexDirection: "row", alignItems: "center", gap: 1, minHeight: 28 },
});
