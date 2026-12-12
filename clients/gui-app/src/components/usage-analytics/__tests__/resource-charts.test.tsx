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
  requests: [] as {
    scope: HostSandboxResourcesRequest["scope"];
    window: { kind: string; days: number };
    timezone: string;
    enabled: boolean;
  }[],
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
    scope: HostSandboxResourcesRequest["scope"];
    window: { kind: string; days: number };
    timezone: string;
    enabled: boolean;
  }) => {
    calls.requests.push(input);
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
  running: [1, 0, 1],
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

function tooltipAt(option: UsageChartOption, index: number): string {
  const tooltip = option.tooltip;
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
    dataIndex: index,
    axisValue: index + 0.5,
    data: 1,
    value: 1,
    $vars: [],
  };
  const text = tooltip.formatter([point], "", () => {});
  if (typeof text !== "string") throw new Error("Expected text tooltip");
  return text;
}

describe("resource charts", () => {
  it("uses the running count rather than the capped picker roster for totals", () => {
    const measured = { ...series, sandboxes: [201, null, 1] };
    render(
      <ResourceCharts
        data={{ ...response, cpuUsed: measured, running: [250, 0, 1] }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    expect(tooltipAt(calls.options[0], 0)).toContain("201 of 250 sandboxes");
    expect(tooltipAt(calls.options[0], 3)).toBe("");
    expect(tooltipAt(calls.options[0], -1)).toBe("");
  });
  it("shows zero of running for Given-only points and no coverage for kept-only points", () => {
    const view = render(
      <ResourceCharts
        data={{
          ...response,
          cpuUsed: empty,
          cpuGiven: series,
          running: [3, 0, 1],
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    expect(tooltipAt(calls.options[0], 0)).toContain(
      "Given 1 vCPU · 0 of 3 sandboxes",
    );
    calls.options = [];
    view.rerender(
      <ResourceCharts
        data={{
          ...response,
          asleep: [false, false, false],
          cpuUsed: empty,
          cpuGiven: empty,
          diskUsed: empty,
          diskGiven: empty,
          keptAsleep: series,
          running: [3, 0, 1],
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    const disk = calls.options.find(
      (option) =>
        Array.isArray(option.series) &&
        option.series.some((entry) => entry.name === "Kept asleep"),
    );
    if (disk === undefined) throw new Error("Expected disk chart");
    expect(tooltipAt(disk, 0)).not.toContain("sandboxes");
  });
  it("omits coverage for no running sandboxes and for a single sandbox", () => {
    const view = render(
      <ResourceCharts
        data={{
          ...response,
          cpuUsed: empty,
          cpuGiven: empty,
          running: [null, 0, 0],
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    expect(tooltipAt(calls.options[0], 0)).not.toContain("sandboxes");
    expect(tooltipAt(calls.options[0], 1)).not.toContain("sandboxes");
    calls.options = [];
    view.rerender(
      <ResourceCharts
        data={response}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(tooltipAt(calls.options[0], 0)).not.toContain("sandboxes");
  });
  it("uses the read series count for a write-only activity point", () => {
    const read = { ...empty, sandboxes: [1, null, 1] };
    render(
      <ResourceCharts
        data={{
          ...response,
          diskActivityMeasured: true,
          diskRead: read,
          diskWrite: series,
          running: [2, 0, 1],
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    expect(tooltipAt(calls.options[3], 0)).toContain("1 of 2 sandboxes");
  });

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
    expect(screen.getByRole("img", { name: "Memory over time" })).toBeDefined();
    expect(screen.queryByText("Disk activity")).toBeNull();
    expect(screen.queryByText("Read")).toBeNull();
    expect(screen.getAllByText("Hourly")).toHaveLength(3);
    const cpu = calls.options[0];
    expect(cpu.series).toBeInstanceOf(Array);
    if (!Array.isArray(cpu.series)) throw new Error("Expected chart series");
    expect(cpu.series[0]).toMatchObject({
      data: [
        [0.5, 1],
        [1.5, null],
        [2.5, 3],
      ],
      connectNulls: false,
      markArea: { data: [[{ xAxis: 1, name: "Asleep" }, { xAxis: 2 }]] },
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
      axisValue: 0.5,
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
  it.each([false, true])(
    "uses the last bucket on a real axis hover with kept asleep %s",
    async (kept) => {
      const start = Date.parse("2026-12-08T12:00:00Z");
      const data = {
        ...response,
        at: [start, start + 3_600_000, start + 7_200_000],
        running: [3, 0, 3],
        memoryUsed: series,
        diskActivityMeasured: true,
        keptAsleep: kept ? series : empty,
      };
      render(
        <ResourceCharts
          data={data}
          loading={false}
          unavailable={false}
          retry={() => {}}
          totals
          layout="totals"
        />,
      );
      const [echarts, charts, components, renderers] = await Promise.all([
        vi.importActual<typeof import("echarts/core")>("echarts/core"),
        vi.importActual<typeof import("echarts/charts")>("echarts/charts"),
        vi.importActual<typeof import("echarts/components")>(
          "echarts/components",
        ),
        vi.importActual<typeof import("echarts/renderers")>(
          "echarts/renderers",
        ),
      ]);
      echarts.use([
        charts.LineChart,
        components.GridComponent,
        components.TooltipComponent,
        components.MarkAreaComponent,
        renderers.SVGRenderer,
      ]);
      const at = data.at[2];
      const expected = `${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(at)} ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at)}`;
      expect(calls.options).toHaveLength(4);
      for (const chartOption of calls.options) {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const chart = echarts.init(container, null, {
          renderer: "svg",
          width: 320,
          height: 160,
        });
        chart.setOption(chartOption);
        const x = Number(chart.convertToPixel({ xAxisIndex: 0 }, 2.1));
        chart.dispatchAction({ type: "showTip", x, y: 60 });
        const tooltip = container.lastElementChild;
        expect(tooltip?.textContent).toContain(expected);
        expect(tooltip?.textContent).toContain("1 of 3 sandboxes");
        chart.dispose();
        container.remove();
      }
    },
  );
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
    const svg = new DOMParser().parseFromString(
      chart.renderToSVGString(),
      "image/svg+xml",
    );
    const polygon = svg.querySelector('polygon[fill="var(--accent)"]');
    if (polygon === null) throw new Error("Expected asleep polygon");
    const coordinates = polygon.getAttribute("points")?.split(" ").map(Number);
    if (coordinates === undefined)
      throw new Error("Expected polygon coordinates");
    expect(coordinates[0]).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 1)),
      0,
    );
    expect(coordinates[2]).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 2)),
      0,
    );
    expect(coordinates[2] - coordinates[0]).toBeGreaterThan(0);
    expect(
      svg.querySelectorAll('path[ecmeta_series_index="0"][ecmeta_data_index]'),
    ).toHaveLength(2);
    cleanup();
    calls.options = [];
    render(
      <ResourceCharts
        data={{ ...response, asleep: [false, false, true] }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    chart.setOption(calls.options[0], { notMerge: true });
    const lastSvg = new DOMParser().parseFromString(
      chart.renderToSVGString(),
      "image/svg+xml",
    );
    const lastPolygon = lastSvg.querySelector('polygon[fill="var(--accent)"]');
    if (lastPolygon === null) throw new Error("Expected last bucket shading");
    const last = lastPolygon.getAttribute("points")?.split(" ").map(Number);
    if (last === undefined) throw new Error("Expected polygon coordinates");
    expect(last[0]).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 2)),
      0,
    );
    expect(last[2]).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 3)),
      0,
    );
    expect(last[2] - last[0]).toBeGreaterThan(0);
    cleanup();
    calls.options = [];
    const isolated = {
      avg: [null, 1, null],
      peak: [null, 1, null],
      sandboxes: [null, 1, null],
    };
    render(
      <ResourceCharts
        data={{
          ...response,
          asleep: [false, false, false],
          running: [0, 1, 0],
          cpuUsed: isolated,
          cpuGiven: empty,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    chart.setOption(calls.options[0], { notMerge: true });
    const isolatedSvg = new DOMParser().parseFromString(
      chart.renderToSVGString(),
      "image/svg+xml",
    );
    expect(
      isolatedSvg.querySelectorAll(
        'path[ecmeta_series_index="0"][ecmeta_data_index="1"]',
      ),
    ).toHaveLength(1);
    chart.dispose();
  });
  it("draws Given, Kept asleep and asleep when Used is absent, and reserves the empty state for an empty frame", () => {
    const view = render(
      <ResourceCharts
        data={{
          ...response,
          cpuUsed: empty,
          cpuGiven: series,
          diskUsed: empty,
          diskGiven: empty,
          keptAsleep: series,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getByRole("img", { name: "CPU over time" })).toBeDefined();
    expect(screen.getByRole("img", { name: "Disk over time" })).toBeDefined();
    view.rerender(
      <ResourceCharts
        data={{
          ...response,
          asleep: [false, false, false],
          memoryGiven: empty,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getByText("No resource data yet")).toBeDefined();
  });
  it("renders asleep shading even when all readings are absent", async () => {
    render(
      <ResourceCharts
        data={{
          ...response,
          cpuUsed: empty,
          cpuGiven: empty,
          memoryUsed: empty,
          memoryGiven: empty,
          diskUsed: empty,
          diskGiven: empty,
          keptAsleep: empty,
        }}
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
    const svg = new DOMParser().parseFromString(
      chart.renderToSVGString(),
      "image/svg+xml",
    );
    expect(svg.querySelector('polygon[fill="var(--accent)"]')).not.toBeNull();
    chart.dispose();
  });
  it("renders an isolated kept-asleep bucket as a filled band", async () => {
    const kept = {
      avg: [null, 1024, null],
      peak: [null, 1024, null],
      sandboxes: [null, 1, null],
    };
    render(
      <ResourceCharts
        data={{
          ...response,
          asleep: [false, false, false],
          cpuUsed: empty,
          cpuGiven: empty,
          memoryUsed: empty,
          memoryGiven: empty,
          diskUsed: empty,
          diskGiven: empty,
          keptAsleep: kept,
        }}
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
    const svg = new DOMParser().parseFromString(
      chart.renderToSVGString(),
      "image/svg+xml",
    );
    const band = svg.querySelector('path[fill="#10b981"]');
    if (band === null) throw new Error("Expected kept-asleep band");
    const path = band.getAttribute("d") ?? "";
    const edges = /^M([\d.]+) [\d.]+L([\d.]+)/.exec(path);
    if (edges === null) throw new Error("Expected a filled bucket");
    expect(Number(edges[1])).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 1)),
      0,
    );
    expect(Number(edges[2])).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 2)),
      0,
    );
    chart.dispose();
  });
  it("draws only Read and Write for disk activity", async () => {
    const read = {
      avg: [2_000_000, 2_000_000, 2_000_000],
      peak: [100_000_000, 100_000_000, 100_000_000],
      sandboxes: [1, 1, 1],
    };
    const write = {
      avg: [3_000_000, 3_000_000, 3_000_000],
      peak: [3_000_000, 3_000_000, 3_000_000],
      sandboxes: [1, 1, 1],
    };
    render(
      <ResourceCharts
        data={{
          ...response,
          diskActivityMeasured: true,
          diskRead: read,
          diskWrite: write,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(calls.options[3].series).toMatchObject([
      {
        name: "Read",
        data: [
          [0.5, 2],
          [1.5, 2],
          [2.5, 2],
        ],
      },
      {
        name: "Write",
        data: [
          [0.5, 3],
          [1.5, 3],
          [2.5, 3],
        ],
      },
    ]);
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
    chart.setOption(calls.options[3]);
    const svg = new DOMParser().parseFromString(
      chart.renderToSVGString(),
      "image/svg+xml",
    );
    const numericLabels = Array.from(
      svg.querySelectorAll("text"),
      (entry) => entry.textContent,
    )
      .filter((label) => /^\d+(?:\.\d+)?$/.test(label))
      .map(Number);
    expect(Math.max(...numericLabels)).toBeLessThan(10);
    chart.dispose();
  });
  it("keeps an unavailable response's three-frame shape", () => {
    render(
      <ResourceCharts
        data={{ ...response, coverage: "unavailable" }}
        loading={false}
        unavailable
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("Unavailable")).toHaveLength(3);
    expect(screen.queryByText("Disk activity")).toBeNull();
    expect(screen.queryByText("Read")).toBeNull();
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
        windowDays={7}
        timezone="UTC"
      />,
    );
    expect(calls.requests[0]).toMatchObject({
      scope: { kind: "owner", owner: { kind: "mine" } },
      window: { kind: "calendar", days: 7 },
      timezone: "UTC",
      enabled: true,
    });
  });
});
