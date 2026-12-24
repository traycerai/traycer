import type {
  FactoryCustomMetricDefinition,
  FactoryCustomMetricWidget,
  FactoryMetric,
  FactoryTraffic,
  FactoryWorkLabel,
  HostFactoryMetricsCustomResponse,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import type {
  FactoryMetricsOkResult,
  FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";

/** A delivered pull request of `epic-1`, produced by a bot; `overrides` set what a case needs. */
export function workItemFixture(
  overrides: Partial<WorkItemSummary>,
): WorkItemSummary {
  return {
    itemId: "item-1",
    version: 1,
    kind: "pull_request",
    title: "Fix login",
    purpose: null,
    producer: {
      epicId: "epic-1",
      botId: null,
      agentId: null,
      agentKind: "bot",
    },
    status: "delivered",
    labels: [],
    result: null,
    createdAt: Date.UTC(2026, 7, 1, 12),
    updatedAt: Date.UTC(2026, 7, 2, 12),
    firstDeliveredAt: Date.UTC(2026, 7, 2, 12),
    iterationCount: 0,
    reports: { pending: 0, confirmedOpen: 0, resolved: 0, dismissed: 0 },
    quality: "none",
    ...overrides,
  };
}

export function workWidget(input: {
  readonly widgetId: string;
  readonly metric: FactoryMetric;
  readonly groupBy: "origin" | "kind" | null;
  readonly visualization: FactoryWorkWidget["visualization"];
  readonly traffic: FactoryTraffic;
  readonly labels: readonly FactoryWorkLabel[] | null;
  readonly hidden: boolean;
}): FactoryWorkWidget {
  return {
    widgetId: input.widgetId,
    title: null,
    source: "work",
    query: {
      metric: input.metric,
      per: null,
      bucket: "total",
      groupBy: input.groupBy,
      filters: {
        traffic: input.traffic,
        origins: null,
        kinds: null,
        labels: input.labels === null ? null : [...input.labels],
      },
    },
    visualization: input.visualization,
    layout: { order: 0, span: 1, hidden: input.hidden },
  };
}

/** `widget` with its metric divided by `per`. */
export function dividedBy(
  widget: FactoryWorkWidget,
  per: FactoryMetric,
): FactoryWorkWidget {
  return { ...widget, query: { ...widget.query, per } };
}

export function okResult(input: {
  readonly rows: readonly {
    readonly group: string | null;
    readonly count: number;
    readonly denominator: number | null;
  }[];
  readonly total: {
    readonly count: number;
    readonly denominator: number | null;
  };
}): FactoryMetricsOkResult {
  return {
    queryId: "q0",
    status: "ok",
    rows: input.rows.map((row) => ({ ...row, day: null })),
    total: input.total,
    freshness: { ingestedThroughAt: null, lagging: false },
    captureFromAt: null,
    turnsWithoutCost: null,
  };
}

/** `tickets` v2: a duration in minutes with a target of at most 30, labelled by team and area. */
export function customDefinition(
  overrides: Partial<FactoryCustomMetricDefinition>,
): FactoryCustomMetricDefinition {
  return {
    name: "tickets",
    version: 2,
    description: "Time to first triage.",
    unit: "min",
    kind: "duration",
    dimensions: ["team", "area"],
    target: { direction: "at_most", value: 30 },
    ...overrides,
  };
}

/** A custom stat of `tickets` v2 over the whole window; `overrides` change what a case needs. */
export function customWidget(
  overrides: Partial<FactoryCustomMetricWidget>,
): FactoryCustomMetricWidget {
  return {
    widgetId: "ticketsStat",
    title: null,
    source: "custom",
    query: { name: "tickets", version: 2, bucket: "total", labels: null },
    visualization: "stat",
    layout: { order: 20, span: 2, hidden: false },
    ...overrides,
  };
}

/** A three-day UTC window ending 2026-08-09, with the definition and points a case gives. */
export function customResponse(
  overrides: Partial<HostFactoryMetricsCustomResponse>,
): HostFactoryMetricsCustomResponse {
  return {
    definition: customDefinition({}),
    points: [],
    lastObservedAt: null,
    lagging: false,
    window: {
      timezone: "UTC",
      windowDays: 3,
      startAtInclusive: Date.UTC(2026, 7, 7),
      endAtExclusive: Date.UTC(2026, 7, 10),
    },
    ...overrides,
  };
}
