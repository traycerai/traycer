import { describe, expect, it } from "vitest";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard";
import {
  customTab,
  defaultWidget,
} from "@traycer/protocol/host/factory-dashboard/__tests__/factory-dashboard-fixtures";
import {
  copiedTabsLine,
  emptyChartsLine,
  layoutDefaultLine,
  leftOutChartsLine,
} from "@/lib/factory-dashboard/dashboard-copy";

const USAGE_CHART = defaultWidget("usage", "modelCost", "usage");

function custom(
  name: string,
  overrides: { readonly hidden: boolean; readonly pullRequest: boolean },
): FactoryWidgetV2 {
  return {
    widgetId: name,
    title: null,
    layout: { order: 1, span: 2, hidden: overrides.hidden },
    source: "custom",
    visualization: "stat",
    query: {
      name,
      version: 1,
      bucket: "total",
      labels: overrides.pullRequest
        ? [{ key: "github.pr", value: "org/repo#1" }]
        : null,
    },
  };
}

const SHOWN = { hidden: false, pullRequest: false };
const PULL_REQUEST = { hidden: false, pullRequest: true };
const tab = (widgets: readonly FactoryWidgetV2[]) => [
  customTab("tab-a", widgets),
];

describe("copiedTabsLine", () => {
  it("names one tab in the singular and several as a list", () => {
    const one = customTab("tab-a", []);
    expect(copiedTabsLine([one])).toBe("Copies Release as it looks now.");
    expect(
      copiedTabsLine([
        { ...one, title: "Overview" },
        { ...one, title: "Usage" },
        one,
      ]),
    ).toBe("Copies Overview, Usage, and Release as they look now.");
  });
});

describe("emptyChartsLine", () => {
  it("says nothing without a metric chart of the agents' own", () => {
    expect(emptyChartsLine(tab([USAGE_CHART]))).toBeNull();
  });

  it("names the one chart that starts empty", () => {
    expect(emptyChartsLine(tab([USAGE_CHART, custom("triaged", SHOWN)]))).toBe(
      "triaged stays empty until an agent there reports it. The empty chart has a button to ask for it.",
    );
  });

  it("names every chart that starts empty, over all tabs", () => {
    expect(
      emptyChartsLine([
        customTab("tab-a", [custom("triaged", SHOWN), custom("closed", SHOWN)]),
        customTab("tab-b", [custom("escalated", SHOWN)]),
      ]),
    ).toBe(
      "triaged, closed, and escalated stay empty until an agent there reports them. Each empty chart has a button to ask for it.",
    );
  });

  it("does not name a hidden chart or one that is left behind", () => {
    expect(
      emptyChartsLine(
        tab([
          custom("hidden", { hidden: true, pullRequest: false }),
          custom("pinned", PULL_REQUEST),
        ]),
      ),
    ).toBeNull();
  });
});

describe("leftOutChartsLine", () => {
  it("says nothing when every chart goes along", () => {
    expect(leftOutChartsLine(tab([custom("triaged", SHOWN)]))).toBeNull();
  });

  it("counts one chart left out", () => {
    expect(leftOutChartsLine(tab([custom("pinned", PULL_REQUEST)]))).toBe(
      "1 chart is left out: it shows one item of this task, such as a pull request or an issue.",
    );
  });

  it("counts two charts left out", () => {
    expect(
      leftOutChartsLine(
        tab([custom("first", PULL_REQUEST), custom("second", PULL_REQUEST)]),
      ),
    ).toBe(
      "2 charts are left out: each shows one item of this task, such as a pull request or an issue.",
    );
  });
});

describe("layoutDefaultLine", () => {
  it("gives the day it was saved where the viewer is, and its tabs", () => {
    const layoutDefault = {
      savedAt: Date.UTC(2026, 11, 3, 23, 30),
      tabTitles: ["Overview", "Release"],
    };
    expect(layoutDefaultLine(layoutDefault, "UTC")).toBe(
      "On since Dec 3, with Overview and Release. Copying again replaces it.",
    );
    expect(layoutDefaultLine(layoutDefault, "Asia/Tokyo")).toBe(
      "On since Dec 4, with Overview and Release. Copying again replaces it.",
    );
  });
});
