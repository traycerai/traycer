import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HostSandboxResourcesRequest,
  HostSandboxResourcesResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import type { UsageChartOption } from "@/lib/usage-analytics/usage-chart-option";
import { ResourceCharts } from "@/components/usage-analytics/resource-charts";
import { SandboxResourcesSummary } from "@/components/usage-analytics/sandbox-usage-summary";

const calls = vi.hoisted(() => ({
  options: [] as UsageChartOption[],
  requests: [] as HostSandboxResourcesRequest[],
}));
vi.mock("@/components/usage-analytics/echarts-container", () => ({
  EChartsContainer: (props: {
    option: UsageChartOption;
    ariaLabel: string;
  }) => {
    calls.options.push(props.option);
    return <div role="img" aria-label={props.ariaLabel} />;
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-resources-query", () => ({
  useSandboxResourcesQuery: (input: {
    params: HostSandboxResourcesRequest;
  }) => {
    calls.requests.push(input.params);
    return {
      data: undefined,
      isPending: true,
      isError: false,
      refetch: vi.fn(),
    };
  },
}));

afterEach(() => {
  cleanup();
  calls.options = [];
  calls.requests = [];
});

const series = {
  avg: [1, null, 3],
  peak: [2, null, 4],
  sandboxes: [1, null, 1],
};
const empty = {
  avg: [null, null, null],
  peak: [null, null, null],
  sandboxes: [null, null, null],
};
const response: HostSandboxResourcesResponse = {
  coverage: "complete",
  grain: "hour",
  at: [0, 3_600_000, 7_200_000],
  settledThroughMs: 9_000_000,
  asleep: [false, true, false],
  cpuUsed: series,
  cpuGiven: series,
  memoryUsed: empty,
  memoryGiven: series,
  diskUsed: series,
  diskGiven: series,
  keptAsleep: series,
  diskRead: series,
  diskWrite: series,
  diskActivityMeasured: false,
  sandboxes: [{ sandboxId: "one", label: "One" }],
};

describe("resource charts", () => {
  it("breaks nulls, marks asleep, and leaves an empty frame beside the other charts", () => {
    render(
      <ResourceCharts
        data={response}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getByText("No resource data yet")).toBeDefined();
    expect(screen.queryByText("Disk activity")).toBeNull();
    expect(screen.queryByText("Read")).toBeNull();
    expect(screen.getAllByText("Hourly")).toHaveLength(3);
    const cpu = calls.options[0];
    expect(cpu.series).toBeInstanceOf(Array);
    if (!Array.isArray(cpu.series)) throw new Error("Expected chart series");
    expect(cpu.series[0]).toMatchObject({
      data: [1, null, 3],
      connectNulls: false,
      markArea: { data: [[{ xAxis: 0.5, name: "Asleep" }, { xAxis: 1.5 }]] },
    });
  });
  it("formats tooltip values and the served grain", () => {
    const view = render(
      <ResourceCharts
        data={response}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    const tooltip = calls.options[0].tooltip;
    if (
      tooltip === undefined ||
      Array.isArray(tooltip) ||
      typeof tooltip.formatter !== "function"
    )
      throw new Error("Expected tooltip formatter");
    const point = {
      componentType: "series",
      componentSubType: "line",
      componentIndex: 0,
      name: "",
      dataIndex: 0,
      data: 1,
      value: 1,
      $vars: [],
    };
    const hourly = tooltip.formatter([point], "", () => {});
    expect(hourly).toContain(
      "Used 1 · Peak 2 · Given 1 vCPU · 1 of 1 sandboxes",
    );
    expect(hourly).toMatch(/\d{2}:\d{2}/);
    calls.options = [];
    view.rerender(
      <ResourceCharts
        data={{ ...response, grain: "day" }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    expect(screen.getAllByText("Daily")).toHaveLength(3);
    const dailyTooltip = calls.options[0].tooltip;
    if (
      dailyTooltip === undefined ||
      Array.isArray(dailyTooltip) ||
      typeof dailyTooltip.formatter !== "function"
    )
      throw new Error("Expected tooltip formatter");
    expect(dailyTooltip.formatter([point], "", () => {})).not.toMatch(
      /\d{2}:\d{2}/,
    );
  });
  it("renders the asleep area through ECharts", async () => {
    render(
      <ResourceCharts
        data={response}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const [echarts, charts, components, renderers] = await Promise.all([
      vi.importActual<typeof import("echarts/core")>("echarts/core"),
      vi.importActual<typeof import("echarts/charts")>("echarts/charts"),
      vi.importActual<typeof import("echarts/components")>(
        "echarts/components",
      ),
      vi.importActual<typeof import("echarts/renderers")>("echarts/renderers"),
    ]);
    echarts.use([
      charts.LineChart,
      components.GridComponent,
      components.TooltipComponent,
      components.MarkAreaComponent,
      renderers.SVGRenderer,
    ]);
    const chart = echarts.init(null, null, {
      renderer: "svg",
      ssr: true,
      width: 320,
      height: 132,
    });
    chart.setOption(calls.options[0]);
    expect(chart.renderToSVGString()).toContain("Asleep");
    chart.dispose();
  });
  it("shows loading and unavailable states in the frames", () => {
    const view = render(
      <ResourceCharts
        data={null}
        loading
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("Loading…")).toHaveLength(4);
    view.rerender(
      <ResourceCharts
        data={null}
        loading={false}
        unavailable
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("Unavailable")).toHaveLength(4);
    expect(screen.getAllByText("Retry")).toHaveLength(4);
  });
  it("uses the caller's sandbox payer when the panel owner is none", () => {
    render(
      <SandboxResourcesSummary
        client={null}
        owner={{ kind: "none" }}
        window={{ fromAtMs: 10, toAtMs: 20 }}
        timezone="UTC"
      />,
    );
    expect(calls.requests[0]).toEqual({
      scope: { kind: "owner", owner: { kind: "mine" } },
      fromAtMs: 10,
      toAtMs: 20,
      timezone: "UTC",
    });
  });
});
