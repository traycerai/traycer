import { describe, expect, it } from "vitest";
import {
  HostRpcError,
  type HostRpcError as HostRpcErrorType,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import {
  buildCustomChart,
  customDefinitionFacts,
  customRefusalCopy,
  customStatFigure,
  customTargetView,
  customWidgetNotes,
} from "@/lib/factory-dashboard/factory-custom-metrics";
import { formatChangeTime } from "@/lib/factory-dashboard/factory-work-history";
import {
  customDefinition,
  customResponse,
  customWidget,
} from "./factory-work-fixtures";

function point(
  dayIndex: number,
  value: number | null,
  samples: number,
  denominator: number | null,
) {
  return { dayIndex, value, samples, denominator };
}

describe("customStatFigure", () => {
  it("shows a count with its unit and the observations behind it", () => {
    expect(
      customStatFigure(
        customResponse({
          definition: customDefinition({ kind: "count", unit: "tickets" }),
          points: [point(0, 12, 3, null)],
        }),
      ),
    ).toEqual({ value: "12 tickets", detail: "3 observations" });
  });

  it("shows a ratio as a percent with its fraction", () => {
    expect(
      customStatFigure(
        customResponse({
          definition: customDefinition({
            kind: "ratio",
            unit: "",
            target: null,
          }),
          points: [point(0, 0.75, 2, 4)],
        }),
      ),
    ).toEqual({ value: "75%", detail: "3/4 · 2 observations" });
  });

  it("rounds a duration to two decimals and omits an empty unit", () => {
    const duration = (unit: string, value: number) =>
      customStatFigure(
        customResponse({
          definition: customDefinition({ kind: "duration", unit }),
          points: [point(0, value, 1, null)],
        }),
      );
    expect(duration("ms", 12.3456)).toEqual({
      value: "12.35 ms",
      detail: "1 observation",
    });
    expect(duration("", 7).value).toBe("7");
  });

  it("shows a dash when nothing was observed", () => {
    const empty = { value: "—", detail: "No observations in this period" };
    expect(customStatFigure(customResponse({ points: [] }))).toEqual(empty);
    expect(
      customStatFigure(customResponse({ points: [point(0, null, 0, null)] })),
    ).toEqual(empty);
  });
});

describe("customTargetView", () => {
  it("states the target in the metric's own terms and whether the figure meets it", () => {
    const ratio = customDefinition({
      kind: "ratio",
      unit: "",
      target: { direction: "at_least", value: 0.95 },
    });
    expect(customTargetView(ratio, 0.96)).toEqual({
      label: "Target at least 95%",
      met: true,
    });
    expect(customTargetView(ratio, 0.5)?.met).toBe(false);
    const duration = customDefinition({});
    expect(customTargetView(duration, 30)).toEqual({
      label: "Target at most 30 min",
      met: true,
    });
    expect(customTargetView(duration, 31)?.met).toBe(false);
  });

  it("judges nothing without a figure, and shows nothing without a target", () => {
    expect(customTargetView(customDefinition({}), null)?.met).toBeNull();
    expect(customTargetView(customDefinition({ target: null }), 5)).toBeNull();
  });
});

describe("customDefinitionFacts", () => {
  it("names the version, how observations combine, the unit and the labels", () => {
    expect(
      customDefinitionFacts(
        customDefinition({ kind: "count", unit: "tickets" }),
      ),
    ).toEqual([
      "tickets, version 2",
      "Count: the sum of observations",
      "Unit: tickets",
      "Labels: team, area",
    ]);
  });

  it("leaves out an empty unit and says when there are no labels", () => {
    expect(
      customDefinitionFacts(
        customDefinition({ kind: "count", unit: "", dimensions: [] }),
      ),
    ).toEqual([
      "tickets, version 2",
      "Count: the sum of observations",
      "No labels",
    ]);
  });
});

describe("customWidgetNotes", () => {
  const observedAt = Date.UTC(2026, 7, 3, 12, 30);

  it("states the scope, with the metric's own labels named", () => {
    expect(
      customWidgetNotes({
        widget: customWidget({}),
        response: undefined,
        labelFilterActive: false,
      }),
    ).toEqual(["Covers this whole task."]);
    expect(
      customWidgetNotes({
        widget: customWidget({
          query: {
            name: "tickets",
            version: 2,
            bucket: "total",
            labels: [
              { key: "team", value: "core" },
              { key: "area", value: "pay" },
            ],
          },
        }),
        response: undefined,
        labelFilterActive: false,
      }),
    ).toEqual([
      "Covers this task's observations labelled team=core and area=pay.",
    ]);
  });

  it("says the work label filter does not apply, even before the answer", () => {
    expect(
      customWidgetNotes({
        widget: customWidget({}),
        response: undefined,
        labelFilterActive: true,
      }),
    ).toEqual([
      "Covers this whole task.",
      "Work label filters don't apply to custom metrics.",
    ]);
  });

  it("adds when it was last observed, or that nothing was, and that counts are behind", () => {
    const notes = (lastObservedAt: number | null, lagging: boolean) =>
      customWidgetNotes({
        widget: customWidget({}),
        response: customResponse({ lastObservedAt, lagging }),
        labelFilterActive: false,
      });
    expect(notes(observedAt, false)).toEqual([
      "Covers this whole task.",
      `Last observed ${formatChangeTime(observedAt)}.`,
    ]);
    expect(notes(null, true)).toEqual([
      "Covers this whole task.",
      "No observations in this period.",
      "Counts are catching up.",
    ]);
  });
});

describe("customRefusalCopy", () => {
  const widget = customWidget({});

  function refusal(code: RpcErrorCode): string | null {
    const error: HostRpcErrorType = new HostRpcError({
      code,
      message: "refused",
      requestId: "req-1",
      method: "host.factory.metrics.custom",
      fatalDetails: null,
    });
    return customRefusalCopy(error, widget);
  }

  it("states a refusal a retry cannot clear", () => {
    expect(refusal("E_FACTORY_METRICS_NOT_OFFERED")).toBe(
      "Not available here yet.",
    );
    expect(refusal("E_HOST_UNSUPPORTED")).toBe("Not available here yet.");
    expect(refusal("E_FACTORY_METRIC_NOT_FOUND")).toBe(
      "No metric tickets v2 in this task.",
    );
    expect(refusal("E_INVALID_ARGUMENT")).toBe(
      "This widget filters tickets v2 by a label it doesn't have.",
    );
    expect(refusal("FORBIDDEN")).toBe("Not available for this task.");
  });

  it("leaves any other failure to Retry", () => {
    expect(refusal("RPC_ERROR")).toBeNull();
  });
});

describe("buildCustomChart", () => {
  const timeseries = customWidget({
    widgetId: "ticketsSeries",
    visualization: "timeseries",
    query: { name: "tickets", version: 2, bucket: "day", labels: null },
  });

  it("anchors its days on the response's own window", () => {
    const chart = buildCustomChart({
      widget: timeseries,
      weekly: false,
      response: customResponse({ points: [] }),
    });
    expect(chart.columns.map((column) => column.day)).toEqual([
      "2026-08-07",
      "2026-08-08",
      "2026-08-09",
    ]);
  });

  it.each(["count", "gauge"] as const)(
    "leaves a %s day without observations as a gap and draws a published zero",
    (kind) => {
      const chart = buildCustomChart({
        widget: timeseries,
        weekly: false,
        response: customResponse({
          definition: customDefinition({ kind, unit: "tickets", target: null }),
          points: [
            point(0, 2, 1, null),
            point(1, null, 0, null),
            point(2, 0, 1, null),
          ],
        }),
      });
      expect(chart.columns.map((column) => column.segments)).toEqual([
        [{ seriesKey: "value", value: 2 }],
        [],
        [{ seriesKey: "value", value: 0 }],
      ]);
    },
  );

  it("keeps a negative gauge below zero and words it with its unit", () => {
    const chart = buildCustomChart({
      widget: timeseries,
      weekly: false,
      response: customResponse({
        definition: customDefinition({
          kind: "gauge",
          unit: "°C",
          target: null,
        }),
        points: [point(0, -3.5, 1, null)],
      }),
    });
    expect(chart.columns[0]?.segments).toEqual([
      { seriesKey: "value", value: -3.5 },
    ]);
    expect(chart.formatValue(-3.5)).toBe("-3.5 °C");
  });
});
