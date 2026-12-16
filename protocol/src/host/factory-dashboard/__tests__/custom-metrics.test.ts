import { describe, expect, it } from "vitest";
import {
  factoryCustomMetricDefinitionSchema,
  factoryCustomObservationIssue,
  factoryCustomObservationSchema,
  hostFactoryMetricsCustomRequestSchema,
  hostFactoryMetricsCustomResponseSchema,
  hostFactoryMetricsPublishRequestSchema,
  type FactoryCustomMetricDefinition,
  type FactoryCustomObservation,
} from "@traycer/protocol/host/factory-dashboard/custom-metrics";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  factoryWidgetSchema,
} from "@traycer/protocol/host/factory-dashboard/widgets";

const DEFINITION: FactoryCustomMetricDefinition = {
  name: "triage.time",
  version: 1,
  description: "Time to triage",
  unit: "ms",
  kind: "duration",
  dimensions: ["team", "area"],
  target: null,
};

const OBSERVATION: FactoryCustomObservation = {
  name: "triage.time",
  version: 1,
  key: "PAY-1/triage",
  occurredAt: 1000,
  labels: [{ key: "team", value: "payments" }],
  value: 5,
  denominator: null,
};

function define(
  overrides: Partial<FactoryCustomMetricDefinition>,
): FactoryCustomMetricDefinition {
  return { ...DEFINITION, ...overrides };
}

function observe(
  overrides: Partial<FactoryCustomObservation>,
): FactoryCustomObservation {
  return { ...OBSERVATION, ...overrides };
}

describe("custom metric definition", () => {
  it("parses a valid definition", () => {
    expect(
      factoryCustomMetricDefinitionSchema.safeParse(DEFINITION).success,
    ).toBe(true);
  });

  it("accepts a gauge with a negative target", () => {
    expect(
      factoryCustomMetricDefinitionSchema.safeParse(
        define({ kind: "gauge", target: { direction: "at_least", value: -5 } }),
      ).success,
    ).toBe(true);
  });

  it.each([
    ["a duplicate dimension", define({ dimensions: ["team", "team"] })],
    [
      "a ratio target above 1",
      define({ kind: "ratio", target: { direction: "at_least", value: 1.5 } }),
    ],
    [
      "a ratio target below 0",
      define({ kind: "ratio", target: { direction: "at_most", value: -0.1 } }),
    ],
    [
      "a negative count target",
      define({ kind: "count", target: { direction: "at_least", value: -1 } }),
    ],
    [
      "a negative duration target",
      define({ kind: "duration", target: { direction: "at_most", value: -1 } }),
    ],
    ["an uppercase name", define({ name: "Triage" })],
    ["a 65-character name", define({ name: "a".repeat(65) })],
    ["an extra key", { ...DEFINITION, owner: "bot" }],
  ])("rejects %s", (_name, definition) => {
    expect(
      factoryCustomMetricDefinitionSchema.safeParse(definition).success,
    ).toBe(false);
  });
});

describe("factoryCustomObservationIssue", () => {
  const RATIO = define({ kind: "ratio" });
  const COUNT = define({ kind: "count" });
  const GAUGE = define({ kind: "gauge" });

  it("accepts a valid observation", () => {
    expect(factoryCustomObservationIssue(DEFINITION, OBSERVATION)).toBeNull();
  });

  it.each([
    ["another name", observe({ name: "other" })],
    ["another version", observe({ version: 2 })],
  ])("refuses %s", (_name, observation) => {
    expect(factoryCustomObservationIssue(DEFINITION, observation)).toContain(
      "another metric version",
    );
  });

  it("refuses a label key given twice", () => {
    expect(
      factoryCustomObservationIssue(
        DEFINITION,
        observe({
          labels: [
            { key: "team", value: "a" },
            { key: "team", value: "b" },
          ],
        }),
      ),
    ).toContain("given twice");
  });

  it("refuses a label key outside the dimensions", () => {
    expect(
      factoryCustomObservationIssue(
        DEFINITION,
        observe({ labels: [{ key: "region", value: "eu" }] }),
      ),
    ).toContain("region is not a dimension");
  });

  it.each([
    ["a null denominator", observe({ value: 1, denominator: null })],
    ["a zero denominator", observe({ value: 0, denominator: 0 })],
    [
      "a numerator above the denominator",
      observe({ value: 3, denominator: 2 }),
    ],
    ["a negative numerator", observe({ value: -1, denominator: 2 })],
  ])("refuses a ratio with %s", (_name, observation) => {
    expect(factoryCustomObservationIssue(RATIO, observation)).not.toBeNull();
  });

  it("accepts a ratio within 0..denominator", () => {
    expect(
      factoryCustomObservationIssue(
        RATIO,
        observe({ value: 2, denominator: 4 }),
      ),
    ).toBeNull();
  });

  it("refuses a count with a denominator", () => {
    expect(
      factoryCustomObservationIssue(
        COUNT,
        observe({ value: 1, denominator: 1 }),
      ),
    ).toContain("takes no denominator");
  });

  it.each([
    ["a non-integer", 1.5],
    ["a negative", -1],
  ])("refuses a count that is %s", (_name, value) => {
    expect(factoryCustomObservationIssue(COUNT, observe({ value }))).toContain(
      "non-negative integer",
    );
  });

  it("refuses a negative duration", () => {
    expect(
      factoryCustomObservationIssue(DEFINITION, observe({ value: -1 })),
    ).toContain("not negative");
  });

  it("accepts a negative gauge", () => {
    expect(
      factoryCustomObservationIssue(GAUGE, observe({ value: -3 })),
    ).toBeNull();
  });
});

describe("custom observation schema", () => {
  it("has a valid fixture before the rejections below", () => {
    expect(factoryCustomObservationSchema.safeParse(OBSERVATION).success).toBe(
      true,
    );
  });

  it("accepts a null denominator but requires the field", () => {
    const { denominator: _denominator, ...withoutDenominator } = OBSERVATION;

    expect(
      factoryCustomObservationSchema.safeParse(withoutDenominator).success,
    ).toBe(false);
  });

  it.each([
    ["an extra key", { ...OBSERVATION, source: "monitor" }],
    ["an empty key", { ...OBSERVATION, key: "" }],
    ["a 192-character key", { ...OBSERVATION, key: "k".repeat(192) }],
    ["a value above 1e12", { ...OBSERVATION, value: 1e12 + 1 }],
    ["a non-finite value", { ...OBSERVATION, value: Number.POSITIVE_INFINITY }],
  ])("rejects %s", (_name, observation) => {
    expect(factoryCustomObservationSchema.safeParse(observation).success).toBe(
      false,
    );
  });
});

describe("custom metrics requests", () => {
  function publish(observations: readonly FactoryCustomObservation[]) {
    return { epicId: "epic-1", observations };
  }

  it.each([0, 101])("refuses a publish of %i observations", (count) => {
    const observations = Array.from({ length: count }, (_, index) =>
      observe({ key: `key-${String(index)}` }),
    );

    expect(
      hostFactoryMetricsPublishRequestSchema.safeParse(publish(observations))
        .success,
    ).toBe(false);
  });

  it("refuses the same name, version and key twice", () => {
    expect(
      hostFactoryMetricsPublishRequestSchema.safeParse(
        publish([OBSERVATION, observe({ value: 9 })]),
      ).success,
    ).toBe(false);
  });

  it("accepts the same key under another version", () => {
    expect(
      hostFactoryMetricsPublishRequestSchema.safeParse(
        publish([OBSERVATION, observe({ version: 2 })]),
      ).success,
    ).toBe(true);
  });

  const CUSTOM_QUERY = {
    name: "triage.time",
    version: 1,
    bucket: "total",
    labels: null,
  };
  const CUSTOM_REQUEST = {
    epicId: "epic-1",
    timezone: "UTC",
    windowDays: 7,
    query: CUSTOM_QUERY,
  };

  it("accepts null labels and refuses an empty list", () => {
    expect(
      hostFactoryMetricsCustomRequestSchema.safeParse(CUSTOM_REQUEST).success,
    ).toBe(true);
    expect(
      hostFactoryMetricsCustomRequestSchema.safeParse({
        ...CUSTOM_REQUEST,
        query: { ...CUSTOM_QUERY, labels: [] },
      }).success,
    ).toBe(false);
  });

  it.each([
    ["the request", { ...CUSTOM_REQUEST, extra: 1 }],
    ["the query", { ...CUSTOM_REQUEST, query: { ...CUSTOM_QUERY, extra: 1 } }],
  ])("refuses an extra key in %s", (_name, request) => {
    expect(
      hostFactoryMetricsCustomRequestSchema.safeParse(request).success,
    ).toBe(false);
  });
});

describe("custom metrics response", () => {
  const SERIES = {
    definition: DEFINITION,
    points: [{ dayIndex: 0, value: 5, samples: 1, denominator: null }],
    lastObservedAt: 1000,
    lagging: false,
  };
  const WINDOW = {
    timezone: "UTC",
    windowDays: 7,
    startAtInclusive: 0,
    endAtExclusive: 7,
  };

  it("accepts a series with its window and refuses one without", () => {
    expect(
      hostFactoryMetricsCustomResponseSchema.safeParse({
        ...SERIES,
        window: WINDOW,
      }).success,
    ).toBe(true);
    expect(
      hostFactoryMetricsCustomResponseSchema.safeParse(SERIES).success,
    ).toBe(false);
  });
});

describe("custom widget", () => {
  function widget(visualization: string, bucket: string) {
    return {
      widgetId: "triage",
      title: null,
      source: "custom",
      query: { name: "triage.time", version: 1, bucket, labels: null },
      visualization,
      layout: { order: 0, span: 1, hidden: false },
    };
  }

  it.each([
    ["stat", "total"],
    ["timeseries", "day"],
  ])("parses a %s on bucket %s", (visualization, bucket) => {
    expect(
      factoryWidgetSchema.safeParse(widget(visualization, bucket)).success,
    ).toBe(true);
  });

  it.each([
    ["stat", "day"],
    ["timeseries", "total"],
  ])(
    "refuses a %s on bucket %s at the query bucket",
    (visualization, bucket) => {
      const parsed = factoryWidgetSchema.safeParse(
        widget(visualization, bucket),
      );

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path)).toContainEqual([
        "query",
        "bucket",
      ]);
    },
  );

  it("refuses the bars visualization", () => {
    expect(factoryWidgetSchema.safeParse(widget("bars", "total")).success).toBe(
      false,
    );
  });
});

describe("default widgets", () => {
  it("counts only external traffic in the messages widget", () => {
    const messages = DEFAULT_FACTORY_DASHBOARD_WIDGETS.find(
      (entry) => entry.widgetId === "messages",
    );

    expect(messages?.source).toBe("work");
    expect(
      messages?.source === "work" ? messages.query.filters.traffic : null,
    ).toBe("external");
  });
});
