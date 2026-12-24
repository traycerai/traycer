import {
  FACTORY_MESSAGE_ORIGINS,
  FACTORY_METRICS_QUERIES_MAX,
  FACTORY_TRAFFIC_ORIGINS,
  FACTORY_WORK_LABEL_FILTER_MAX,
  factoryMetricDomain,
  factoryMetricSides,
  type FactoryMessageOrigin,
  type FactoryMetric,
  type FactoryMetricQuery,
  type FactoryMetricResult,
  type FactoryMetricUnavailableReason,
  type FactoryTraffic,
  type FactoryWidgetV2,
  type FactoryWorkItemKind,
  type FactoryWorkItemState,
  type FactoryWorkLabel,
  type HostFactoryMetricsResponse,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  denominatorNoun,
  describeSide,
  formatCount,
  formatMetricCount,
  formatMetricFigure,
  isRatioQuery,
  metricValue,
  NO_FIGURE,
  noDenominatorCopy,
  type FactoryMetricPair,
} from "@/lib/factory-dashboard/factory-metric-value";
import { ownValue } from "@/lib/own-value";

export type FactoryMetricsOkResult = Extract<
  FactoryMetricResult,
  { readonly status: "ok" }
>;
export type FactoryWorkWidget = DashboardWidgetOf<"work">;

const ORIGIN_LABELS: Readonly<Record<FactoryMessageOrigin, string>> = {
  human: "Human",
  monitor: "Monitor",
  a2a_external: "Other tasks",
  a2a_internal: "Bot ↔ thread",
  worker_parent: "Worker ↔ parent",
  unknown: "Unknown source",
};

const WORK_KIND_LABELS: Readonly<Record<FactoryWorkItemKind, string>> = {
  pull_request: "Pull requests",
  review: "Reviews",
  artifact: "Artifacts",
  answer: "Answers",
  other: "Other",
};

/** A row's group key as a person reads it: an origin or a work kind. */
export function groupLabel(groupBy: "origin" | "kind", group: string): string {
  if (groupBy === "kind") return ownValue(WORK_KIND_LABELS, group) ?? group;
  return ownValue(ORIGIN_LABELS, group) ?? group;
}

export function originInTraffic(
  origin: string,
  traffic: FactoryTraffic,
): boolean {
  return FACTORY_TRAFFIC_ORIGINS[traffic].some((entry) => entry === origin);
}

function isMessagesMetric(metric: FactoryMetric): boolean {
  return metric === "messages.received";
}

/**
 * Whether the person may switch a widget between all, external and internal
 * traffic in place. Only an origin breakdown can: origins partition the
 * messages, so its rows already hold every answer and the switch is a
 * client-side filter with no new request.
 */
export function offersTrafficSwitch(widget: FactoryWorkWidget): boolean {
  return (
    isMessagesMetric(widget.query.metric) && widget.query.groupBy === "origin"
  );
}

/**
 * What the person's label filter does to a widget. Only work carries labels:
 * a message or a turn belongs to no work item, and narrowing one side of a
 * pair would divide two scopes. Such a figure has no answer under a filter.
 */
export function labelFilterEffect(
  query: FactoryMetricPair,
): "narrows" | "hides" {
  return factoryMetricSides(query)
    .map(factoryMetricDomain)
    .every((domain) => domain === "work")
    ? "narrows"
    : "hides";
}

/** Labels compared the way the ledger's column does: case-insensitively. */
export function workLabelKey(label: FactoryWorkLabel): string {
  return `${label.key.toLowerCase()}\u0000${label.value.toLowerCase()}`;
}

export function sameWorkLabel(
  a: FactoryWorkLabel,
  b: FactoryWorkLabel,
): boolean {
  return workLabelKey(a) === workLabelKey(b);
}

/**
 * The labels on `items` that are not filtered by yet and read like `draft`,
 * commonest first.
 */
export function suggestedWorkLabels(
  items: readonly Pick<WorkItemSummary, "labels">[],
  filter: readonly FactoryWorkLabel[],
  draft: string,
): readonly FactoryWorkLabel[] {
  const words = draft.trim().toLowerCase();
  const chosen = new Set(filter.map(workLabelKey));
  const seen = new Map<string, { label: FactoryWorkLabel; items: number }>();
  for (const label of items.flatMap((item) => item.labels)) {
    const key = workLabelKey(label);
    if (chosen.has(key)) continue;
    if (!workLabelDisplay(label).toLowerCase().includes(words)) continue;
    const entry = seen.get(key);
    seen.set(key, { label, items: (entry?.items ?? 0) + 1 });
  }
  return [...seen.values()]
    .sort((a, b) => b.items - a.items)
    .map((entry) => entry.label);
}

/** A widget's own labels with the person's filter, each once. */
export function mergeWorkLabels(
  own: readonly FactoryWorkLabel[] | null,
  filter: readonly FactoryWorkLabel[],
): FactoryWorkLabel[] | null {
  const merged: FactoryWorkLabel[] = [];
  const seen = new Set<string>();
  for (const label of [...(own ?? []), ...filter]) {
    const key = workLabelKey(label);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(label);
  }
  return merged.length === 0 ? null : merged;
}

/**
 * A label typed into the filter field, as it reads on a row (`area: web`) or
 * as an agent writes it (`area=web`); `null` when either side is empty.
 */
export function parseWorkLabel(text: string): FactoryWorkLabel | null {
  const at = text.search(/[:=]/);
  if (at <= 0) return null;
  const key = text.slice(0, at).trim();
  const value = text.slice(at + 1).trim();
  if (key.length === 0 || value.length === 0) return null;
  return { key, value };
}

function referenceNumber(value: string): string {
  const hash = value.lastIndexOf("#");
  return hash === -1 ? value : value.slice(hash);
}

/** A label in the words every row and chip uses; see {@link workLabelTitle}. */
export function workLabelDisplay(label: FactoryWorkLabel): string {
  switch (label.key) {
    case "github.pr":
      return `PR ${referenceNumber(label.value)}`;
    case "github.issue":
      return `Issue ${referenceNumber(label.value)}`;
    case "linear.issue":
      return `Linear ${label.value}`;
    case "sentry.issue":
    case "sentry.event":
      return `Sentry ${label.value.split("/").at(-1) ?? label.value}`;
    case "incident":
      return `Incident ${label.value.split("/").at(-1) ?? label.value}`;
    case "traycer.work_item":
      return "Linked item";
    default: {
      const name = label.key.split("/").at(-1) ?? label.key;
      return `${name}: ${label.value}`;
    }
  }
}

/** What {@link workLabelDisplay} shortens: which repository, which team. */
export function workLabelTitle(label: FactoryWorkLabel): string {
  switch (label.key) {
    case "github.pr":
    case "github.issue":
    case "linear.issue":
    case "sentry.issue":
    case "sentry.event":
    case "incident":
      return label.value;
    default:
      return `${label.key}: ${label.value}`;
  }
}

/**
 * The queries one dashboard sends, keyed back to the widgets that read them.
 *
 * A stat for iterations or the defect rate carries a second, total-only query
 * for the figure under its headline (the items iterated, the defects still
 * open). An origin breakdown asks for all traffic and filters by origin on
 * the client: see {@link offersTrafficSwitch}. A widget whose own labels and
 * the person's label filter exceed the host's cap is refused here rather than
 * sent with labels dropped, which would widen the count without saying so. A
 * widget a label filter hides sends nothing: see {@link labelFilterEffect}.
 */
export interface FactoryMetricsPlan {
  readonly batches: readonly (readonly FactoryMetricQuery[])[];
  readonly primaryQueryIds: ReadonlyMap<string, string>;
  readonly companionQueryIds: ReadonlyMap<string, string>;
  readonly tooManyLabels: ReadonlySet<string>;
  readonly hiddenByLabels: ReadonlySet<string>;
}

type CompanionQuery = Pick<FactoryMetricQuery, "metric" | "groupBy">;

/** What a stat asks besides its figure, for the line under it. */
function companionOf(query: FactoryWorkWidget["query"]): CompanionQuery | null {
  if (query.per !== null) return null;
  switch (query.metric) {
    case "work.iterations":
      return { metric: "work.iteratedItems", groupBy: null };
    case "work.defectRate":
      return { metric: "work.openDefects", groupBy: null };
    case "work.firstDeliveries":
      return query.groupBy === null
        ? { metric: "work.firstDeliveries", groupBy: "kind" }
        : null;
    default:
      return null;
  }
}

export function planFactoryMetrics(
  widgets: readonly FactoryWidgetV2[],
  labelFilter: readonly FactoryWorkLabel[],
): FactoryMetricsPlan {
  const queries: FactoryMetricQuery[] = [];
  const primaryQueryIds = new Map<string, string>();
  const companionQueryIds = new Map<string, string>();
  const tooManyLabels = new Set<string>();
  const hiddenByLabels = new Set<string>();
  const add = (query: Omit<FactoryMetricQuery, "queryId">): string => {
    const queryId = `q${String(queries.length)}`;
    queries.push({ ...query, queryId });
    return queryId;
  };
  for (const widget of widgets) {
    if (widget.source !== "work" || widget.layout.hidden) continue;
    const { query } = widget;
    const effect = labelFilterEffect(query);
    if (effect === "hides" && labelFilter.length > 0) {
      hiddenByLabels.add(widget.widgetId);
      continue;
    }
    if (effect !== "narrows") {
      primaryQueryIds.set(
        widget.widgetId,
        add(
          offersTrafficSwitch(widget)
            ? { ...query, filters: { ...query.filters, traffic: "all" } }
            : query,
        ),
      );
      continue;
    }
    const labels = mergeWorkLabels(query.filters.labels, labelFilter);
    if (labels !== null && labels.length > FACTORY_WORK_LABEL_FILTER_MAX) {
      tooManyLabels.add(widget.widgetId);
      continue;
    }
    const filters = { ...query.filters, labels };
    primaryQueryIds.set(widget.widgetId, add({ ...query, filters }));
    const companion =
      widget.visualization === "stat" ? companionOf(query) : null;
    if (companion !== null) {
      companionQueryIds.set(
        widget.widgetId,
        add({
          ...companion,
          per: null,
          bucket: "total",
          filters: { ...filters, traffic: "all" },
        }),
      );
    }
  }
  const batches: FactoryMetricQuery[][] = [];
  for (let at = 0; at < queries.length; at += FACTORY_METRICS_QUERIES_MAX) {
    batches.push(queries.slice(at, at + FACTORY_METRICS_QUERIES_MAX));
  }
  return {
    batches,
    primaryQueryIds,
    companionQueryIds,
    tooManyLabels,
    hiddenByLabels,
  };
}

/**
 * Every answered result by its query id, and the window the answers share
 * (each batch is the same epic, zone and window).
 */
export function indexFactoryMetrics(
  responses: readonly (HostFactoryMetricsResponse | undefined)[],
): {
  readonly results: ReadonlyMap<string, FactoryMetricResult>;
  readonly window: HostFactoryMetricsResponse["window"] | null;
} {
  const results = new Map<string, FactoryMetricResult>();
  let window: HostFactoryMetricsResponse["window"] | null = null;
  for (const response of responses) {
    if (response === undefined) continue;
    window ??= response.window;
    for (const result of response.results) results.set(result.queryId, result);
  }
  return { results, window };
}

/** One group's total over the window, or over the day when bucketed. */
export interface FactoryGroupTotal {
  readonly group: string;
  readonly count: number;
  readonly denominator: number | null;
}

/**
 * A result's rows folded to one value per group, in traffic, in reading
 * order: origins external first, then internal, then unknown; kinds largest
 * first. Ungrouped rows fold to a single `total` group.
 */
export function groupTotals(
  result: FactoryMetricsOkResult,
  groupBy: "origin" | "kind" | null,
  traffic: FactoryTraffic,
): readonly FactoryGroupTotal[] {
  const byGroup = new Map<string, { count: number; denominator: number }>();
  let hasDenominator = false;
  for (const row of result.rows) {
    const group = row.group ?? "total";
    if (groupBy === "origin" && !originInTraffic(group, traffic)) continue;
    const entry = byGroup.get(group) ?? { count: 0, denominator: 0 };
    entry.count += row.count;
    if (row.denominator !== null) {
      hasDenominator = true;
      entry.denominator += row.denominator;
    }
    byGroup.set(group, entry);
  }
  const totals = [...byGroup].map(([group, entry]) => ({
    group,
    count: entry.count,
    denominator: hasDenominator ? entry.denominator : null,
  }));
  if (groupBy === "origin") {
    const rank = (group: string): number => {
      const index = FACTORY_MESSAGE_ORIGINS.findIndex(
        (origin) => origin === group,
      );
      return index === -1 ? FACTORY_MESSAGE_ORIGINS.length : index;
    };
    return totals.sort((a, b) => rank(a.group) - rank(b.group));
  }
  return totals.sort((a, b) => b.count - a.count);
}

/**
 * The window total in traffic. An origin breakdown sums its filtered rows,
 * since the host's total covers every origin it was asked for; anything else
 * takes the host's total, which for distinct counts is not a sum of rows.
 */
export function totalInTraffic(
  result: FactoryMetricsOkResult,
  widget: FactoryWorkWidget,
  traffic: FactoryTraffic,
): { readonly count: number; readonly denominator: number | null } {
  if (!offersTrafficSwitch(widget) || traffic === "all") return result.total;
  return {
    count: groupTotals(result, "origin", traffic).reduce(
      (sum, entry) => sum + entry.count,
      0,
    ),
    denominator: null,
  };
}

export interface FactoryStatFigure {
  readonly value: string;
  /** What the figure covers, a line each. */
  readonly details: readonly string[];
}

const WORK_KIND_NOUNS: Readonly<
  Record<FactoryWorkItemKind, { readonly one: string; readonly many: string }>
> = {
  pull_request: { one: "pull request", many: "pull requests" },
  review: { one: "review", many: "reviews" },
  artifact: { one: "artifact", many: "artifacts" },
  answer: { one: "answer", many: "answers" },
  other: { one: "other", many: "other" },
};

/** `7 pull requests, 7 other`: the largest kind, and the rest together. */
function kindsDetail(totals: readonly FactoryGroupTotal[]): string {
  const [largest, ...rest] = totals;
  const named = (total: FactoryGroupTotal): string => {
    const nouns = ownValue(WORK_KIND_NOUNS, total.group);
    if (nouns === undefined) return `${formatCount(total.count)} other`;
    return `${formatCount(total.count)} ${total.count === 1 ? nouns.one : nouns.many}`;
  };
  if (rest.length === 0) return named(largest);
  if (rest.length === 1) return `${named(largest)}, ${named(rest[0])}`;
  const others = rest.reduce((sum, total) => sum + total.count, 0);
  return `${named(largest)}, ${formatCount(others)} other`;
}

function breakdownDetail(
  totals: readonly FactoryGroupTotal[],
  groupBy: "origin" | "kind",
): string | null {
  const counted = totals.filter((entry) => entry.count > 0);
  if (counted.length === 0) return null;
  return counted
    .slice(0, 3)
    .map(
      (entry) =>
        `${formatCount(entry.count)} ${groupLabel(groupBy, entry.group)}`,
    )
    .join(" · ");
}

/** A ratio's figure over the two counts it is made of. */
function ratioStatFigure(
  query: FactoryWorkWidget["query"],
  total: Omit<FactoryGroupTotal, "group">,
  companion: FactoryMetricsOkResult | null,
  traffic: FactoryTraffic,
): FactoryStatFigure {
  const { kinds } = query.filters;
  const value = metricValue(query, total);
  if (value === null || total.denominator === null)
    return { value: NO_FIGURE, details: [noDenominatorCopy(query, traffic)] };
  const figure = formatMetricFigure(query, value);
  if (query.metric === "usage.cost" && query.per === "work.firstDeliveries") {
    return {
      value: figure,
      details: kinds === null ? ["average across all kinds"] : [],
    };
  }
  if (query.per !== null) {
    return {
      value: figure,
      details: [
        `${describeSide(query.metric, total.count, traffic)} ÷ ${describeSide(query.per, total.denominator, traffic)}`,
      ],
    };
  }
  const open =
    companion === null ? "" : ` · ${formatCount(companion.total.count)} open`;
  return {
    value: figure,
    details: [
      `${formatCount(total.count)} of ${formatCount(total.denominator)} items delivered in period${open}`,
    ],
  };
}

function countStatDetail(
  metric: FactoryMetric,
  breakdown: string | null,
  companion: FactoryMetricsOkResult | null,
): string | null {
  switch (metric) {
    case "work.iterations":
      return companion === null
        ? breakdown
        : `Across ${formatCount(companion.total.count)} work ${companion.total.count === 1 ? "item" : "items"}`;
    case "work.firstDeliveries": {
      const kinds =
        companion === null
          ? []
          : groupTotals(companion, "kind", "all").filter(
              (entry) => entry.count > 0,
            );
      if (breakdown !== null) return breakdown;
      return kinds.length === 0 ? "Distinct work items" : kindsDetail(kinds);
    }
    case "work.openDefects":
      return breakdown ?? "Confirmed and not yet resolved";
    default:
      return breakdown;
  }
}

/** A cost figure is an estimate, and says so beside it and under it. */
function withCostMark(
  query: FactoryMetricPair,
  figure: FactoryStatFigure,
): FactoryStatFigure {
  const costs = factoryMetricSides(query).includes("usage.cost");
  if (!costs || figure.value === NO_FIGURE) return figure;
  return {
    value: `${figure.value}*`,
    details: ["* if billed at full API rate", ...figure.details],
  };
}

/** The headline and the lines under it for a stat widget. */
export function factoryStatFigure(input: {
  readonly widget: FactoryWorkWidget;
  readonly result: FactoryMetricsOkResult;
  readonly companion: FactoryMetricsOkResult | null;
  readonly traffic: FactoryTraffic;
}): FactoryStatFigure {
  const { widget, result, companion, traffic } = input;
  const { query } = widget;
  const { metric, groupBy } = query;
  const total = totalInTraffic(result, widget, traffic);
  if (isRatioQuery(query)) {
    return withCostMark(
      query,
      ratioStatFigure(query, total, companion, traffic),
    );
  }
  const breakdown =
    groupBy === null
      ? null
      : breakdownDetail(groupTotals(result, groupBy, traffic), groupBy);
  const detail = countStatDetail(metric, breakdown, companion);
  return withCostMark(query, {
    value: formatMetricCount(metric, total.count),
    details: detail === null ? [] : [detail],
  });
}

export const METRIC_TITLES: Readonly<Record<FactoryMetric, string>> = {
  "messages.received": "Messages received",
  "work.firstDeliveries": "First deliveries",
  "work.iterations": "Iterations",
  "work.iteratedItems": "Revised items",
  "work.defectRate": "Defect rate",
  "work.openDefects": "Open defects",
  "usage.cost": "Model cost",
  "usage.tokens": "Tokens",
  "usage.turns": "Turns",
};

/**
 * The defect figures count the items first delivered in the period, not the
 * defects found in it, so their titles name that cohort.
 */
const COHORT_TITLE_SUFFIXES: Readonly<Partial<Record<FactoryMetric, string>>> =
  {
    "work.defectRate": " of items delivered in period",
    "work.openDefects": " on items delivered in period",
  };

function groupTitleSuffix(widget: FactoryWorkWidget): string {
  const { groupBy } = widget.query;
  if (widget.visualization === "stat" || groupBy === null) return "";
  return groupBy === "kind" ? " by kind" : " by source";
}

const TRAFFIC_MESSAGE_TITLES: Readonly<Record<FactoryTraffic, string>> = {
  all: "Messages received",
  external: "External inputs",
  internal: "Internal messages",
};

function metricTitle(metric: FactoryMetric, traffic: FactoryTraffic): string {
  return isMessagesMetric(metric)
    ? TRAFFIC_MESSAGE_TITLES[traffic]
    : METRIC_TITLES[metric];
}

/** `Tokens per delivery`: one metric over another, named for both. */
export function ratioTitle(
  metric: FactoryMetric,
  per: FactoryMetric,
  traffic: FactoryTraffic,
): string {
  return `${metricTitle(metric, traffic)} per ${denominatorNoun(per, traffic)}`;
}

const ITEMS_STAT_TITLES: Readonly<Record<FactoryWorkItemState, string>> = {
  revised: "Revised",
  open_defect: "Open defects",
  fixed_defect: "Fixed defects",
};

function itemsWidgetTitle(widget: DashboardWidgetOf<"items">): string {
  const { state } = widget.query;
  if (state !== null) return ITEMS_STAT_TITLES[state];
  return widget.visualization === "stat" ? "Delivered" : "Recent work";
}

export const USAGE_METRIC_TITLES: Readonly<
  Record<DashboardWidgetOf<"usage">["query"]["metric"], string>
> = {
  "usage.cost": "Est. model cost",
  "usage.tokens": "Tokens",
  "usage.turns": "Turns",
  "usage.output": "Output",
  "usage.cacheSavings": "Cache savings",
};

function usageWidgetTitle(widget: DashboardWidgetOf<"usage">): string {
  const { metric, bucket, groupBy } = widget.query;
  const name = USAGE_METRIC_TITLES[metric];
  const days = bucket === "day" ? " per day" : "";
  return `${name}${days}${groupBy === null ? "" : ` by ${groupBy}`}`;
}

/** A widget's own title, else one named for what it shows. */
export function factoryWidgetTitle(
  widget: FactoryWidgetV2,
  traffic: FactoryTraffic,
): string {
  if (widget.title !== null) return widget.title;
  switch (widget.source) {
    case "items":
      return itemsWidgetTitle(widget);
    case "custom":
      return widget.query.name;
    case "agents":
      return "By agent";
    case "sandboxes":
      return "Sandboxes";
    case "summary":
      return widget.query.of === "work" ? "Work" : "Usage";
    case "usage":
      return usageWidgetTitle(widget);
    case "work": {
      const { metric, per } = widget.query;
      if (per !== null) return ratioTitle(metric, per, traffic);
      const cohort = COHORT_TITLE_SUFFIXES[metric] ?? "";
      return `${metricTitle(metric, traffic)}${groupTitleSuffix(widget)}${cohort}`;
    }
  }
}

/** A chart's title once its bars are weeks. */
export function perWeekTitle(title: string): string {
  return title.replace(/\bper day\b/i, "per week");
}

const UNAVAILABLE_COPY: Readonly<
  Record<FactoryMetricUnavailableReason, string>
> = {
  not_offered: "Not available here yet.",
  projection_failed: "Can't be shown right now.",
  restricted: "Message counts aren't available in shared environments yet.",
  temporarily_unavailable: "Temporarily unavailable. Try again shortly.",
};

export function unavailableCopy(
  reason: FactoryMetricUnavailableReason,
): string {
  return UNAVAILABLE_COPY[reason];
}

export interface FactoryFreshness {
  readonly lagging: boolean;
  readonly ingestedThroughAt: number | null;
}

/**
 * Whether any count is behind its source, and how far it has caught up: the
 * oldest point among the lagging results, so the note never claims more
 * than every widget has.
 */
export function factoryFreshness(
  results: Iterable<FactoryMetricResult>,
): FactoryFreshness {
  let lagging = false;
  let ingestedThroughAt: number | null = null;
  let unknownPoint = false;
  for (const result of results) {
    if (result.status !== "ok" || !result.freshness.lagging) continue;
    lagging = true;
    const at = result.freshness.ingestedThroughAt;
    if (at === null) unknownPoint = true;
    else ingestedThroughAt = Math.min(ingestedThroughAt ?? at, at);
  }
  return {
    lagging,
    ingestedThroughAt: unknownPoint ? null : ingestedThroughAt,
  };
}

const CLOCK_FORMAT = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

/** The note a lagging dashboard carries; `null` when every count is current. */
export function freshnessNote(freshness: FactoryFreshness): string | null {
  if (!freshness.lagging) return null;
  if (freshness.ingestedThroughAt === null) return "Counts are catching up.";
  return `Counts are catching up. Current to ${CLOCK_FORMAT.format(freshness.ingestedThroughAt)}.`;
}
