import { describe, expect, it } from "vitest";
import {
  FACTORY_METRICS_QUERIES_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryMessageOrigin,
  type FactoryMetric,
  type FactoryMetricResult,
  type FactoryTraffic,
  type FactoryWidget,
  type FactoryWorkItemKind,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import {
  factoryFreshness,
  factoryStatFigure,
  factoryWidgetTitle,
  groupTotals,
  parseWorkLabel,
  planFactoryMetrics,
  totalInTraffic,
  workLabelDisplay,
  type FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { dividedBy, okResult, workWidget } from "./factory-work-fixtures";

function originMessages(
  widgetId: string,
  traffic: FactoryTraffic,
  visualization: FactoryWorkWidget["visualization"],
): FactoryWorkWidget {
  return workWidget({
    widgetId,
    metric: "messages.received",
    groupBy: "origin",
    visualization,
    traffic,
    labels: null,
    hidden: false,
  });
}

function workMetric(
  widgetId: string,
  metric: FactoryMetric,
  visualization: FactoryWorkWidget["visualization"],
  labels: readonly FactoryWorkLabel[] | null,
): FactoryWorkWidget {
  return workWidget({
    widgetId,
    metric,
    groupBy: null,
    visualization,
    traffic: "all",
    labels,
    hidden: false,
  });
}

const ORIGIN_ROWS: readonly {
  readonly group: FactoryMessageOrigin;
  readonly count: number;
  readonly denominator: null;
}[] = [
  { group: "unknown", count: 1, denominator: null },
  { group: "a2a_internal", count: 2, denominator: null },
  { group: "a2a_external", count: 4, denominator: null },
  { group: "human", count: 3, denominator: null },
  { group: "monitor", count: 1, denominator: null },
  { group: "worker_parent", count: 5, denominator: null },
];

const ORIGIN_RESULT = okResult({
  rows: ORIGIN_ROWS,
  total: { count: 16, denominator: null },
});

function labelOf(key: string, value: string): FactoryWorkLabel {
  return { key, value };
}

describe("planFactoryMetrics", () => {
  it("skips hidden widgets and widgets that are not work widgets", () => {
    const hidden = workWidget({
      widgetId: "hidden",
      metric: "work.firstDeliveries",
      groupBy: null,
      visualization: "stat",
      traffic: "all",
      labels: null,
      hidden: true,
    });
    const usage: FactoryWidget = {
      widgetId: "usage",
      title: null,
      source: "usage",
      query: { metric: "usage.cost", bucket: "day", groupBy: null },
      visualization: "timeseries",
      layout: { order: 1, span: 4, hidden: false },
    };
    const plan = planFactoryMetrics(
      [
        hidden,
        usage,
        workMetric("shown", "work.firstDeliveries", "bars", null),
      ],
      [],
    );
    expect([...plan.primaryQueryIds.keys()]).toEqual(["shown"]);
    expect(plan.batches.flat()).toHaveLength(1);
  });

  it("asks origin-grouped messages for all traffic and keeps the rest of the query", () => {
    const plan = planFactoryMetrics(
      [originMessages("inputs", "external", "stat")],
      [],
    );
    const [query] = plan.batches.flat();
    expect(query).toMatchObject({
      metric: "messages.received",
      groupBy: "origin",
      filters: { traffic: "all", labels: null },
    });
  });

  it("sends messages that cannot switch traffic exactly as saved", () => {
    const plan = planFactoryMetrics(
      [
        workWidget({
          widgetId: "ungrouped",
          metric: "messages.received",
          groupBy: null,
          visualization: "stat",
          traffic: "internal",
          labels: null,
          hidden: false,
        }),
      ],
      [],
    );
    expect(plan.batches.flat()[0]?.filters.traffic).toBe("internal");
  });

  it("asks a stat what the line under it needs", () => {
    const plan = planFactoryMetrics(
      [
        workMetric("iterStat", "work.iterations", "stat", null),
        workMetric("rateStat", "work.defectRate", "stat", null),
        workMetric("iterBars", "work.iterations", "bars", null),
        workMetric("deliveries", "work.firstDeliveries", "stat", null),
      ],
      [],
    );
    const queries = plan.batches.flat();
    const byId = new Map(queries.map((query) => [query.queryId, query]));
    expect([...plan.companionQueryIds.keys()]).toEqual([
      "iterStat",
      "rateStat",
      "deliveries",
    ]);
    expect(
      byId.get(plan.companionQueryIds.get("iterStat") ?? ""),
    ).toMatchObject({
      metric: "work.iteratedItems",
      bucket: "total",
      groupBy: null,
    });
    expect(
      byId.get(plan.companionQueryIds.get("rateStat") ?? ""),
    ).toMatchObject({
      metric: "work.openDefects",
      bucket: "total",
      groupBy: null,
    });
    expect(
      byId.get(plan.companionQueryIds.get("deliveries") ?? ""),
    ).toMatchObject({
      metric: "work.firstDeliveries",
      bucket: "total",
      groupBy: "kind",
    });
    expect(queries).toHaveLength(7);
  });

  it("merges the label filter into work widgets once, ignoring case", () => {
    const plan = planFactoryMetrics(
      [
        workMetric("deliveries", "work.firstDeliveries", "stat", [
          labelOf("Area", "Web"),
        ]),
      ],
      [labelOf("area", "web"), labelOf("team", "core")],
    );
    expect(plan.batches.flat()[0]?.filters.labels).toEqual([
      labelOf("Area", "Web"),
      labelOf("team", "core"),
    ]);
  });

  it("applies the label filter to the companion query as well", () => {
    const plan = planFactoryMetrics(
      [workMetric("iter", "work.iterations", "stat", null)],
      [labelOf("area", "web")],
    );
    expect(plan.batches.flat().map((query) => query.filters.labels)).toEqual([
      [labelOf("area", "web")],
      [labelOf("area", "web")],
    ]);
  });

  it("refuses a widget whose merged labels pass the cap and sends no query for it", () => {
    const filter = Array.from(
      { length: FACTORY_WORK_LABEL_FILTER_MAX + 1 },
      (_, index) => labelOf("area", `v${String(index)}`),
    );
    const plan = planFactoryMetrics(
      [workMetric("deliveries", "work.firstDeliveries", "stat", null)],
      filter,
    );
    expect([...plan.tooManyLabels]).toEqual(["deliveries"]);
    expect(plan.primaryQueryIds.size).toBe(0);
    expect(plan.batches).toEqual([]);
  });

  it("splits queries into batches of the host's cap with unique query ids", () => {
    const widgets = Array.from(
      { length: FACTORY_METRICS_QUERIES_MAX + 1 },
      (_, index) =>
        workMetric(`w${String(index)}`, "work.firstDeliveries", "bars", null),
    );
    const plan = planFactoryMetrics(widgets, []);
    expect(plan.batches.map((batch) => batch.length)).toEqual([
      FACTORY_METRICS_QUERIES_MAX,
      1,
    ]);
    const ids = plan.batches.flat().map((query) => query.queryId);
    expect(new Set(ids).size).toBe(widgets.length);
    expect(new Set(plan.primaryQueryIds.values())).toEqual(new Set(ids));
  });
});

describe("planFactoryMetrics for usage and ratios", () => {
  const WIDGETS = [
    workMetric("cost", "usage.cost", "stat", null),
    dividedBy(
      workMetric("costEach", "usage.cost", "stat", null),
      "work.firstDeliveries",
    ),
    workMetric("deliveries", "work.firstDeliveries", "bars", null),
    dividedBy(
      workMetric("inputsEach", "messages.received", "stat", null),
      "work.firstDeliveries",
    ),
  ];

  it("sends only work under a label filter, and no pair with another side", () => {
    const plan = planFactoryMetrics(WIDGETS, [labelOf("area", "web")]);

    expect([...plan.hiddenByLabels]).toEqual([
      "cost",
      "costEach",
      "inputsEach",
    ]);
    expect(
      plan.batches
        .flat()
        .map((query) => [query.metric, query.per, query.filters.labels]),
    ).toEqual([["work.firstDeliveries", null, [labelOf("area", "web")]]]);
    expect([...plan.primaryQueryIds.keys()]).toEqual(["deliveries"]);
  });

  it("sends every usage figure without a label filter", () => {
    const plan = planFactoryMetrics(WIDGETS, []);

    expect(plan.hiddenByLabels.size).toBe(0);
    expect([...plan.primaryQueryIds.keys()]).toEqual(
      WIDGETS.map((widget) => widget.widgetId),
    );
  });
});

describe("factoryStatFigure for usage and ratios", () => {
  const costEach = dividedBy(
    workMetric("costEach", "usage.cost", "stat", null),
    "work.firstDeliveries",
  );

  function figureOf(
    widget: FactoryWorkWidget,
    count: number,
    denominator: number | null,
  ) {
    return factoryStatFigure({
      widget,
      result: okResult({ rows: [], total: { count, denominator } }),
      companion: null,
      traffic: "all",
    });
  }

  it("marks cost per delivery as an estimate, over every kind unless one was chosen", () => {
    expect(figureOf(costEach, 328_760_000, 11)).toEqual({
      value: "$29.89*",
      details: ["* if billed at full API rate", "average across all kinds"],
    });
    const { query } = costEach;
    const reviewsOnly: FactoryWorkWidget = {
      ...costEach,
      query: { ...query, filters: { ...query.filters, kinds: ["review"] } },
    };
    expect(figureOf(reviewsOnly, 328_760_000, 11).details).toEqual([
      "* if billed at full API rate",
    ]);
  });

  it("states what any other ratio divides", () => {
    const inputsEach = dividedBy(
      workMetric("inputsEach", "messages.received", "stat", null),
      "work.firstDeliveries",
    );
    const detailOf = (deliveries: number) =>
      figureOf(inputsEach, 12, deliveries).details;
    expect(detailOf(4)).toEqual(["12 messages ÷ 4 deliveries"]);
    expect(detailOf(1)).toEqual(["12 messages ÷ 1 delivery"]);
  });

  it("shows a dash and says why with nothing to divide by", () => {
    expect(figureOf(costEach, 328_760_000, 0)).toEqual({
      value: "—",
      details: ["No deliveries in this period"],
    });
  });

  it("states a usage figure in its own unit", () => {
    const cost = workMetric("cost", "usage.cost", "stat", null);
    expect(figureOf(cost, 2_500_000, null)).toEqual({
      value: "$2.50*",
      details: ["* if billed at full API rate"],
    });
  });
});

describe("groupTotals and totalInTraffic", () => {
  it("partitions origins into external and internal, in reading order", () => {
    const names = (traffic: FactoryTraffic) =>
      groupTotals(ORIGIN_RESULT, "origin", traffic).map((entry) => entry.group);
    expect(names("external")).toEqual(["human", "monitor", "a2a_external"]);
    expect(names("internal")).toEqual(["a2a_internal", "worker_parent"]);
  });

  it("counts an unknown origin only under all traffic, last in order", () => {
    const all = groupTotals(ORIGIN_RESULT, "origin", "all");
    expect(all.map((entry) => entry.group)).toEqual([
      "human",
      "monitor",
      "a2a_external",
      "a2a_internal",
      "worker_parent",
      "unknown",
    ]);
    expect(all.reduce((sum, entry) => sum + entry.count, 0)).toBe(16);
  });

  it("folds repeated rows of a group and sorts kinds largest first", () => {
    const kinds: readonly FactoryWorkItemKind[] = [
      "answer",
      "pull_request",
      "answer",
    ];
    const result = okResult({
      rows: kinds.map((group, index) => ({
        group,
        count: index + 1,
        denominator: null,
      })),
      total: { count: 6, denominator: null },
    });
    expect(groupTotals(result, "kind", "all")).toEqual([
      { group: "answer", count: 4, denominator: null },
      { group: "pull_request", count: 2, denominator: null },
    ]);
  });

  it("folds ungrouped rows to one total group", () => {
    const result = okResult({
      rows: [{ group: null, count: 7, denominator: null }],
      total: { count: 7, denominator: null },
    });
    expect(groupTotals(result, null, "all")).toEqual([
      { group: "total", count: 7, denominator: null },
    ]);
  });

  it("sums the origins in traffic for a switchable widget and takes the host total otherwise", () => {
    const messages = originMessages("messages", "all", "bars");
    expect(totalInTraffic(ORIGIN_RESULT, messages, "external")).toEqual({
      count: 8,
      denominator: null,
    });
    expect(totalInTraffic(ORIGIN_RESULT, messages, "internal").count).toBe(7);
    expect(totalInTraffic(ORIGIN_RESULT, messages, "all")).toEqual(
      ORIGIN_RESULT.total,
    );
    const deliveries = workMetric("d", "work.firstDeliveries", "stat", null);
    expect(totalInTraffic(ORIGIN_RESULT, deliveries, "external")).toEqual(
      ORIGIN_RESULT.total,
    );
  });
});

describe("factoryStatFigure", () => {
  const rate = workMetric("rate", "work.defectRate", "stat", null);

  it("shows a dash when the defect rate has no deliveries", () => {
    const result = okResult({
      rows: [],
      total: { count: 0, denominator: 0 },
    });
    expect(
      factoryStatFigure({
        widget: rate,
        result,
        companion: null,
        traffic: "all",
      }),
    ).toEqual({ value: "—", details: ["No deliveries in this period"] });
  });

  it("shows the defect rate with its deliveries and open defects", () => {
    const result = okResult({
      rows: [],
      total: { count: 1, denominator: 4 },
    });
    const companion = okResult({
      rows: [],
      total: { count: 2, denominator: null },
    });
    expect(
      factoryStatFigure({ widget: rate, result, companion, traffic: "all" }),
    ).toEqual({
      value: "25%",
      details: ["1 of 4 items delivered in period · 2 open"],
    });
  });

  it("omits the open count when no companion answered", () => {
    const result = okResult({
      rows: [],
      total: { count: 1, denominator: 4 },
    });
    expect(
      factoryStatFigure({
        widget: rate,
        result,
        companion: null,
        traffic: "all",
      }).details,
    ).toEqual(["1 of 4 items delivered in period"]);
  });

  it("states how many work items the iterations span", () => {
    const iterations = workMetric("iter", "work.iterations", "stat", null);
    const result = okResult({
      rows: [],
      total: { count: 9, denominator: null },
    });
    const figure = (items: number) =>
      factoryStatFigure({
        widget: iterations,
        result,
        companion: okResult({
          rows: [],
          total: { count: items, denominator: null },
        }),
        traffic: "all",
      });
    expect(figure(3)).toEqual({
      value: "9",
      details: ["Across 3 work items"],
    });
    expect(figure(1).details).toEqual(["Across 1 work item"]);
  });

  it("filters an origin stat's headline by traffic and names its largest origins", () => {
    const inputs = originMessages("inputs", "external", "stat");
    expect(
      factoryStatFigure({
        widget: inputs,
        result: ORIGIN_RESULT,
        companion: null,
        traffic: "external",
      }),
    ).toEqual({
      value: "8",
      details: ["3 Human · 1 Monitor · 4 Other tasks"],
    });
  });

  it("names the largest kind that is not Other and adds up the rest", () => {
    const total = { count: 14, denominator: null };
    const detailsOf = (counts: Partial<Record<FactoryWorkItemKind, number>>) =>
      factoryStatFigure({
        widget: workMetric("d", "work.firstDeliveries", "stat", null),
        result: okResult({ rows: [], total }),
        companion: okResult({
          rows: Object.entries(counts).map(([group, count]) => ({
            group,
            count,
            denominator: null,
          })),
          total,
        }),
        traffic: "all",
      }).details;
    expect(
      detailsOf({ pull_request: 7, review: 4, artifact: 2, answer: 1 }),
    ).toEqual(["7 pull requests, 7 other"]);
    expect(detailsOf({ pull_request: 1, review: 2 })).toEqual([
      "2 reviews, 1 pull request",
    ]);
    expect(detailsOf({ other: 7, review: 4, answer: 3 })).toEqual([
      "4 reviews, 10 other",
    ]);
    expect(detailsOf({ other: 7, review: 2 })).toEqual(["2 reviews, 7 other"]);
    expect(detailsOf({ other: 14 })).toEqual(["14 other"]);
    expect(detailsOf({ review: 14 })).toEqual(["14 reviews"]);
  });
});

describe("factoryFreshness", () => {
  function ok(
    lagging: boolean,
    ingestedThroughAt: number | null,
  ): FactoryMetricResult {
    return {
      ...okResult({ rows: [], total: { count: 0, denominator: null } }),
      freshness: { lagging, ingestedThroughAt },
    };
  }

  it("reports the oldest point among the lagging results", () => {
    expect(
      factoryFreshness([ok(true, 200), ok(true, 100), ok(false, 50)]),
    ).toEqual({ lagging: true, ingestedThroughAt: 100 });
  });

  it("has no point when any lagging result does not know its own", () => {
    expect(factoryFreshness([ok(true, 200), ok(true, null)])).toEqual({
      lagging: true,
      ingestedThroughAt: null,
    });
  });

  it("is current when nothing lags, unavailable results included", () => {
    const unavailable: FactoryMetricResult = {
      queryId: "q9",
      status: "unavailable",
      reason: "not_offered",
    };
    expect(factoryFreshness([ok(false, 5), unavailable])).toEqual({
      lagging: false,
      ingestedThroughAt: null,
    });
  });
});

describe("parseWorkLabel", () => {
  it("reads a label as a row shows it or as an agent writes it, split at the first mark", () => {
    const web = labelOf("area", "web");
    expect(parseWorkLabel(" area = web ")).toEqual(web);
    expect(parseWorkLabel("area: web")).toEqual(web);
    expect(parseWorkLabel("a=b=c")).toEqual({ key: "a", value: "b=c" });
  });

  it("rejects text with an empty side or no mark", () => {
    expect(parseWorkLabel("area")).toBeNull();
    expect(parseWorkLabel("=web")).toBeNull();
    expect(parseWorkLabel("area=")).toBeNull();
    expect(parseWorkLabel("area=  ")).toBeNull();
  });
});

describe("workLabelDisplay", () => {
  it("shortens typed references and spells out custom labels", () => {
    expect(workLabelDisplay(labelOf("github.pr", "acme/app#12"))).toBe(
      "PR #12",
    );
    expect(workLabelDisplay(labelOf("linear.issue", "ENG-4"))).toBe(
      "Linear ENG-4",
    );
    expect(
      workLabelDisplay(labelOf("sentry.issue", "https://sentry.io/issues/77")),
    ).toBe("Sentry 77");
    expect(workLabelDisplay(labelOf("traycer.work_item", "abc"))).toBe(
      "Linked item",
    );
    expect(workLabelDisplay(labelOf("team/squad", "core"))).toBe("squad: core");
  });
});

describe("factoryWidgetTitle", () => {
  it("names usage figures and pairs", () => {
    const titleOf = (widget: FactoryWorkWidget) =>
      factoryWidgetTitle(widget, "all");
    expect(titleOf(workMetric("c", "usage.cost", "stat", null))).toBe(
      "Model cost",
    );
    expect(titleOf(workMetric("t", "usage.tokens", "stat", null))).toBe(
      "Tokens",
    );
    expect(titleOf(workMetric("n", "usage.turns", "stat", null))).toBe("Turns");
    expect(
      titleOf(
        dividedBy(
          workMetric("e", "usage.tokens", "stat", null),
          "work.firstDeliveries",
        ),
      ),
    ).toBe("Tokens per delivery");
  });

  it("names the cohort of the defect figures", () => {
    const titleOf = (
      metric: FactoryMetric,
      groupBy: "kind" | null,
      visualization: FactoryWorkWidget["visualization"],
    ) =>
      factoryWidgetTitle(
        workWidget({
          widgetId: "w",
          metric,
          groupBy,
          visualization,
          traffic: "all",
          labels: null,
          hidden: false,
        }),
        "all",
      );
    expect(titleOf("work.defectRate", "kind", "bars")).toBe(
      "Defect rate by kind of items delivered in period",
    );
    expect(titleOf("work.defectRate", null, "stat")).toBe(
      "Defect rate of items delivered in period",
    );
    expect(titleOf("work.openDefects", null, "stat")).toBe(
      "Open defects on items delivered in period",
    );
    expect(titleOf("work.openDefects", "kind", "bars")).toBe(
      "Open defects by kind on items delivered in period",
    );
  });
});
