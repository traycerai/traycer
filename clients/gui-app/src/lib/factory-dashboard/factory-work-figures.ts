import {
  factoryMetricDomain,
  factoryMetricSides,
  type FactoryMetric,
  type FactoryMetricResult,
  type FactoryTraffic,
  type HostFactoryMetricsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import {
  factoryWidgetTitle,
  groupLabel,
  groupTotals,
  labelFilterEffect,
  originInTraffic,
  totalInTraffic,
  type FactoryMetricsOkResult,
  type FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  describeSide,
  formatMetricCount,
  formatPercent,
  formatRatioParts,
  isRatioQuery,
  metricValue,
  noDenominatorCopy,
  type FactoryMetricPair,
} from "@/lib/factory-dashboard/factory-metric-value";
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
    !isRatioQuery(widget.query) &&
    widget.query.groupBy !== null &&
    (widget.visualization === "bars" || widget.visualization === "share")
  );
}

export function workEmptyCopy(widget: FactoryWorkWidget): string {
  const { query } = widget;
  if (query.per !== null)
    return `${noDenominatorCopy(query, query.filters.traffic)}.`;
  switch (factoryMetricDomain(query.metric)) {
    case "messages":
      return "No messages in this period.";
    case "work":
      return "No work in this period.";
    case "usage":
      return "No usage in this period.";
  }
}

/** A ratio with what it is made of, or a count in its own unit. */
function figureText(
  query: FactoryMetricPair,
  counts: { readonly count: number; readonly denominator: number | null },
): string {
  return isRatioQuery(query)
    ? formatRatioParts(query, counts)
    : formatMetricCount(query.metric, counts.count);
}

function totalBarRow(
  widget: FactoryWorkWidget,
  result: FactoryMetricsOkResult,
  traffic: FactoryTraffic,
): FactoryBarRow {
  const total = totalInTraffic(result, widget, traffic);
  return {
    key: "total",
    label: factoryWidgetTitle(widget, traffic),
    magnitude: metricValue(widget.query, total) ?? 0,
    value: figureText(widget.query, total),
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
  const { query } = widget;
  const { groupBy } = query;
  if (groupBy === null) return [totalBarRow(widget, result, traffic)];
  const showsShare = mode === "share" && !isRatioQuery(query);
  const totals = groupTotals(result, groupBy, traffic);
  const sum = totals.reduce((acc, entry) => acc + entry.count, 0);
  return totals.map((entry) => ({
    key: entry.group,
    label: groupLabel(groupBy, entry.group),
    magnitude: metricValue(query, entry) ?? 0,
    value: showsShare
      ? formatPercent(sum === 0 ? 0 : entry.count / sum)
      : figureText(query, entry),
    secondary:
      groupBy === "origin" && !originInTraffic(entry.group, "external"),
  }));
}

function figureColumn(query: FactoryMetricPair): string {
  if (query.per !== null) return "Ratio";
  switch (query.metric) {
    case "work.defectRate":
      return "Rate";
    case "usage.cost":
      return "Cost";
    case "usage.tokens":
      return "Tokens";
    case "usage.turns":
      return "Turns";
    default:
      return "Count";
  }
}

export function workTableColumns(widget: FactoryWorkWidget): readonly string[] {
  const { bucket, groupBy } = widget.query;
  const groupColumn = groupBy === "kind" ? "Kind" : "Source";
  return [
    ...(bucket === "day" ? ["Day"] : []),
    ...(groupBy === null ? [] : [groupColumn]),
    figureColumn(widget.query),
  ];
}

export function workTableRows(
  widget: FactoryWorkWidget,
  result: FactoryMetricsOkResult,
  traffic: FactoryTraffic,
): readonly FactoryTableRow[] {
  const { groupBy } = widget.query;
  const columns = workTableColumns(widget);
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
        figureText(widget.query, row),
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

interface WorkNotesInput {
  readonly widget: FactoryWorkWidget;
  readonly result: FactoryMetricsOkResult | null;
  readonly window: MetricsWindow | null;
  readonly labelFilterActive: boolean;
}

function messagesNotes(input: WorkNotesInput): readonly string[] {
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

function unpricedTurnNotes(result: FactoryMetricsOkResult): readonly string[] {
  const missing = result.turnsWithoutCost ?? 0;
  if (missing === 0) return [];
  return [
    `Leaves out ${describeSide("usage.turns", missing, "all")} with no recorded cost.`,
  ];
}

/**
 * What the figures do not cover. Messages carry no work labels, so a label
 * filter leaves them whole and says so; messages captured before
 * classification began are not in any count, so a window reaching further
 * back says where counting starts. Defect figures name their cohort. Cost is
 * an estimate at list prices, and says how many turns it is missing. A pair
 * with nothing to divide by says so where the figure itself does not, and
 * names the missing turns only when the cost they lack is what it divides by.
 */
export function workWidgetNotes(input: WorkNotesInput): readonly string[] {
  const { widget, result } = input;
  const { query } = widget;
  if (input.labelFilterActive && labelFilterEffect(query) === "hides")
    return [];
  const sides = factoryMetricSides(query);
  const notes = sides.flatMap((metric) => COHORT_NOTES[metric] ?? []);
  if (sides.includes("messages.received")) notes.push(...messagesNotes(input));
  if (result === null) return notes;
  if (metricValue(query, result.total) !== null) {
    if (sides.includes("usage.cost")) {
      notes.push("If billed at full API rate.", ...unpricedTurnNotes(result));
    }
    return notes;
  }
  const saysSoItself =
    widget.visualization === "stat" ||
    (widget.visualization === "table" && result.rows.length === 0);
  if (query.per !== null && !saysSoItself) {
    notes.push(`${noDenominatorCopy(query, query.filters.traffic)}.`);
  }
  if (query.per === "usage.cost") notes.push(...unpricedTurnNotes(result));
  return notes;
}
