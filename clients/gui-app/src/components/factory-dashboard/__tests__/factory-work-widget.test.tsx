import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FactoryWorkWidget } from "@/components/factory-dashboard/factory-work-widget";
import type { FactoryMetricResult } from "@traycer/protocol/host/factory-dashboard";
import { workWidget } from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";

afterEach(cleanup);

const WIDGET = workWidget({
  widgetId: "replies",
  metric: "messages.received",
  groupBy: "origin",
  visualization: "bars",
  traffic: "all",
  labels: null,
  hidden: false,
});

function renderWidget(result: FactoryMetricResult | null): void {
  render(
    <FactoryWorkWidget
      widget={WIDGET}
      result={result}
      companion={null}
      window={null}
      failed={false}
      tooManyLabels={false}
      labelFilterActive={false}
    />,
  );
}

describe("<FactoryWorkWidget /> switches", () => {
  it("offers the traffic and Count/Share switches only on a card that is available", () => {
    const switches = () =>
      ["External", "Share"].map((name) => screen.queryByText(name) !== null);
    renderWidget(null);
    expect(switches()).toEqual([true, true]);
    cleanup();

    renderWidget({
      queryId: "replies",
      status: "unavailable",
      reason: "not_offered",
    });
    expect(switches()).toEqual([false, false]);
  });
});
