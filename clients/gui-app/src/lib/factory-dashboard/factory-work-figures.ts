import type {
  FactoryMetric,
  FactoryMetricResult,
  FactoryTraffic,
  HostFactoryMetricsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import {
  factoryWidgetTitle,
  formatCount,
  formatPercent,
  groupLabel,
  groupTotals,
  isRatioMetric,
  originInTraffic,
  totalInTraffic,
  type FactoryMetricsOkResult,
  type FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatDayLabel } from "@/lib/usage-analytics/format-metric-value";

export type MetricsWindow = HostFactoryMetricsResponse["window"];

/** How a bars widget states each group: its count, or its share of all. */
export type BarsMode = "bars" | "share";

export interface FactoryBarRow {
  readonly key: string;
  readonly label: string;
  /** Sets the bar's length against the longest row. */
  readonly magnitude: number;
  readonly value: string;
  /** Rows outside the primary series, drawn in the secondary hue. */
  readonly secondary: boolean;
}

export interface FactoryTableRow {
  readonly key: string;
  /** One value per column, in column order. */
  readonly cells: ReadonlyArray<{
    readonly column: string;
    readonly value: string;
  }>;
}

export function factoryOkResult(
  result: FactoryMetricResult | null,
): FactoryMetricsOkResult | null {
  return result !== null && result.status === "ok" ? result : null;
}

/** Whether a widget's groups may be shown as shares; a rate's may not. */
export function offersShareSwitch(widget: FactoryWorkWidget): boolean {
  return (
    !isRatioMetric(widget.query.metric) &&
    widget.query.groupBy !== null &&
    (widget.visualization === "bars" || widget.visualization === "share")
  );
}

export function workEmptyCopy(widget: FactoryWorkWidget): string {
  return widget.query.metric === "messages.received"
    ? "No messages in this period."
    : "No work in this period.";
}

/**
 * A rate with what it is made of, `2/10 · 20%`: items with a confirmed defect
 * over the items first delivered in the period. A group with no deliveries
 * has no rate.
 */
function ratioValue(count: number, denominator: number | null): string {
  if (denominator === null || denominator === 0) return "—";
  return `${formatCount(count)}/${formatCount(denominator)} · ${formatPercent(count / denominator)}`;
}

function groupValue(input: {
  readonly ratio: boolean;
  readonly mode: BarsMode;
  readonly count: number;
  readonly denominator: number | null;
  readonly share: number;
}): string {
  if (input.ratio) return ratioValue(input.count, input.denominator);
  if (input.mode === "share") return formatPercent(input.share);
  return formatCount(input.count);
}

/** A count's bar length is the count; a rate's is the rate, 0 when unknown. */
function groupMagnitude(
  ratio: boolean,
  count: number,
  denominator: number | null,
): number {
  if (!ratio) return count;
  if (denominator === null || denominator === 0) return 0;
  return count / denominator;
}

function totalBarRow(
  widget: FactoryWorkWidget,
  result: FactoryMetricsOkResult,
  traffic: FactoryTraffic,
): FactoryBarRow {
  const ratio = isRatioMetric(widget.query.metric);
  const total = totalInTraffic(result, widget, traffic);
  return {
    key: "total",
    label: factoryWidgetTitle(widget, traffic),
    magnitude: groupMagnitude(ratio, total.count, total.denominator),
    value: ratio
      ? ratioValue(total.count, total.denominator)
      : formatCount(total.count),
    secondary: false,
  };
}

/** One bar per group in traffic; an ungrouped widget draws its total. */
export function workBarRows(
  widget: FactoryWorkWidget,
  result: FactoryMetricsOkResult,
  traffic: FactoryTraffic,
  mode: BarsMode,
): readonly FactoryBarRow[] {
  const { groupBy } = widget.query;
  if (groupBy === null) return [totalBarRow(widget, result, traffic)];
  const ratio = isRatioMetric(widget.query.metric);
  const totals = groupTotals(result, groupBy, traffic);
  const sum = totals.reduce((acc, entry) => acc + entry.count, 0);
  return totals.map((entry) => ({
    key: entry.group,
    label: groupLabel(groupBy, entry.group),
    magnitude: groupMagnitude(ratio, entry.count, entry.denominator),
    value: groupValue({
      ratio,
      mode,
      count: entry.count,
      denominator: entry.denominator,
      share: sum === 0 ? 0 : entry.count / sum,
    }),
    secondary:
      groupBy === "origin" && !originInTraffic(entry.group, "external"),
  }));
}

export function workTableColumns(widget: FactoryWorkWidget): readonly string[] {
  const { bucket, groupBy } = widget.query;
  const groupColumn = groupBy === "kind" ? "Kind" : "Source";
  return [
    ...(bucket === "day" ? ["Day"] : []),
    ...(groupBy === null ? [] : [groupColumn]),
    isRatioMetric(widget.query.metric) ? "Rate" : "Count",
  ];
}

export function workTableRows(
  widget: FactoryWorkWidget,
  result: FactoryMetricsOkResult,
  traffic: FactoryTraffic,
): readonly FactoryTableRow[] {
  const { groupBy, metric } = widget.query;
  const columns = workTableColumns(widget);
  const ratio = isRatioMetric(metric);
  return result.rows
    .filter(
      (row) =>
        groupBy !== "origin" ||
        row.group === null ||
        originInTraffic(row.group, traffic),
    )
    .map((row) => {
      const values = [
        ...(row.day === null ? [] : [formatDayLabel(row.day)]),
        ...(groupBy === null || row.group === null
          ? []
          : [groupLabel(groupBy, row.group)]),
        ratio ? ratioValue(row.count, row.denominator) : formatCount(row.count),
      ];
      return {
        key: `${row.day ?? ""}:${row.group ?? ""}`,
        cells: columns.map((column, index) => ({
          column,
          value: values.at(index) ?? "",
        })),
      };
    });
}

const CAPTURE_DATE_FORMATS = new Map<string, Intl.DateTimeFormat>();

function formatCaptureDate(at: number, timeZone: string): string {
  let format = CAPTURE_DATE_FORMATS.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      timeZone,
    });
    CAPTURE_DATE_FORMATS.set(timeZone, format);
  }
  return format.format(at);
}

/**
 * The defect figures count the items first delivered in the period, whenever
 * their defects were found, so each states its cohort.
 */
const COHORT_NOTES: Readonly<Partial<Record<FactoryMetric, string>>> = {
  "work.defectRate":
    "Items with a confirmed defect, out of the items first delivered in this period.",
  "work.openDefects":
    "Confirmed, unresolved defects on items first delivered in this period.",
};

/**
 * What the figures do not cover. Messages carry no work labels, so a label
 * filter leaves them whole and says so; messages captured before
 * classification began are not in any count, so a window reaching further
 * back says where counting starts. Defect figures name their cohort.
 */
export function workWidgetNotes(input: {
  readonly widget: FactoryWorkWidget;
  readonly result: FactoryMetricsOkResult | null;
  readonly window: MetricsWindow | null;
  readonly labelFilterActive: boolean;
}): readonly string[] {
  const cohort = COHORT_NOTES[input.widget.query.metric];
  if (cohort !== undefined) return [cohort];
  if (input.widget.query.metric !== "messages.received") return [];
  const notes: string[] = [];
  if (input.labelFilterActive) notes.push("Label filters don't apply here.");
  const from = input.result?.captureFromAt ?? null;
  if (
    from !== null &&
    input.window !== null &&
    from > input.window.startAtInclusive
  ) {
    notes.push(
      `Counted from ${formatCaptureDate(from, input.window.timezone)}.`,
    );
  }
  return notes;
}
