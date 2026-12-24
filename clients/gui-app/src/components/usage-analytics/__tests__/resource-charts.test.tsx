import {
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HostSandboxResourcesRequest,
  HostSandboxResourcesResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import type { LineSeriesOption } from "echarts/charts";
import type { EChartsType } from "echarts/core";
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

function emptySeries(length: number) {
  return {
    avg: Array<number | null>(length).fill(null),
    peak: Array<number | null>(length).fill(null),
    sandboxes: Array<number | null>(length).fill(null),
  };
}

function polygonBounds(polygon: Element) {
  const coordinates = (polygon.getAttribute("points") ?? "")
    .trim()
    .split(/\s+/)
    .map(Number);
  const xs = coordinates.filter((_, index) => index % 2 === 0);
  const ys = coordinates.filter((_, index) => index % 2 === 1);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    area:
      (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)),
  };
}

function chartSeries(option: UsageChartOption): readonly LineSeriesOption[] {
  if (!Array.isArray(option.series)) throw new Error("Expected chart series");
  return option.series;
}

async function svgFor(option: UsageChartOption, width: number, height: number) {
  const [echarts, charts, components, renderers] = await Promise.all([
    vi.importActual<typeof import("echarts/core")>("echarts/core"),
    vi.importActual<typeof import("echarts/charts")>("echarts/charts"),
    vi.importActual<typeof import("echarts/components")>("echarts/components"),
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
    width,
    height,
  });
  chart.setOption(option);
  const svg = new DOMParser().parseFromString(
    chart.renderToSVGString(),
    "image/svg+xml",
  );
  return { chart, svg };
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
  it("shows the retained disk size when a sandbox is asleep", () => {
    const keptAsleep = 750 * 1024;
    render(
      <ResourceCharts
        data={{
          ...response,
          diskUsed: empty,
          diskGiven: empty,
          keptAsleep: {
            avg: [null, keptAsleep, null],
            peak: [null, keptAsleep, null],
            sandboxes: [null, 1, null],
          },
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const diskTip = tooltipAt(calls.options[2], 1);
    expect(diskTip).toContain("Kept asleep 750 GiB");
    expect(diskTip).not.toContain("Used");
    expect(diskTip).not.toContain("Given");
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
  it("draws Given, Kept asleep and asleep when Used is absent, and shows text for an empty frame", () => {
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
    const band = svg.querySelector('polygon[fill="#10b981"]');
    if (band === null) throw new Error("Expected kept-asleep band");
    const edges = polygonBounds(band);
    expect(edges.area).toBeGreaterThan(0);
    expect(edges.minX).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 1)),
      0,
    );
    expect(edges.maxX).toBeCloseTo(
      Number(chart.convertToPixel({ xAxisIndex: 0 }, 2)),
      0,
    );
    chart.dispose();
  });
  it("keeps Given, asleep, Kept, and the legend under the missing-data text in both layouts", async () => {
    const data = {
      ...response,
      cpuUsed: empty,
      cpuGiven: series,
      diskUsed: empty,
      diskGiven: empty,
      keptAsleep: series,
    };
    const view = render(
      <ResourceCharts
        data={data}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(3);
    expect(screen.getByText("Given")).toBeDefined();
    expect(screen.getByText("Asleep")).toBeDefined();
    expect(screen.getByText("Kept asleep")).toBeDefined();
    expect(calls.options).toHaveLength(3);
    expect(chartSeries(calls.options[0])[3]).toMatchObject({ name: "Given" });
    expect(chartSeries(calls.options[0])[0]).toMatchObject({
      markArea: { data: [[{ xAxis: 1, name: "Asleep" }, { xAxis: 2 }]] },
    });
    expect(chartSeries(calls.options[2])[4]).toMatchObject({
      name: "Kept asleep",
    });
    const cpu = await svgFor(calls.options[0], 420, 160);
    expect(
      cpu.svg.querySelector('polygon[fill="var(--accent)"]'),
    ).not.toBeNull();
    expect(
      cpu.svg.querySelector('path[ecmeta_series_index="3"]'),
    ).not.toBeNull();
    cpu.chart.dispose();
    const disk = await svgFor(calls.options[2], 420, 160);
    expect(disk.svg.querySelector('polygon[fill="#10b981"]')).not.toBeNull();
    disk.chart.dispose();

    calls.options = [];
    view.rerender(
      <ResourceCharts
        data={data}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals
        layout="totals"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(3);
    expect(screen.getByText("Given")).toBeDefined();
    expect(screen.getByText("Asleep")).toBeDefined();
    expect(screen.getByText("Kept asleep")).toBeDefined();
    expect(calls.options).toHaveLength(3);
    expect(chartSeries(calls.options[0])[3]).toMatchObject({ name: "Given" });
    expect(chartSeries(calls.options[0])[0]).toMatchObject({
      markArea: { data: [[{ xAxis: 1, name: "Asleep" }, { xAxis: 2 }]] },
    });
    expect(chartSeries(calls.options[2])[4]).toMatchObject({
      name: "Kept asleep",
    });
    const totalsCpu = await svgFor(calls.options[0], 420, 160);
    expect(
      totalsCpu.svg.querySelector('polygon[fill="var(--accent)"]'),
    ).not.toBeNull();
    expect(
      totalsCpu.svg.querySelector('path[ecmeta_series_index="3"]'),
    ).not.toBeNull();
    totalsCpu.chart.dispose();
    const totalsDisk = await svgFor(calls.options[2], 420, 160);
    expect(
      totalsDisk.svg.querySelector('polygon[fill="#10b981"]'),
    ).not.toBeNull();
    totalsDisk.chart.dispose();
  });
  it("keeps every all-null awake frame text-only", () => {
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
          keptAsleep: empty,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(3);
    expect(screen.queryByRole("img", { name: /over time/ })).toBeNull();
    expect(calls.options).toHaveLength(0);
  });
  it("keeps Given and Kept marks without missing-data text when every point is asleep", async () => {
    render(
      <ResourceCharts
        data={{
          ...response,
          asleep: [true, true, true],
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
    expect(screen.queryByText("No resource data yet")).toBeNull();
    expect(screen.getByRole("img", { name: "CPU over time" })).toBeDefined();
    const cpu = await svgFor(calls.options[0], 420, 160);
    expect(
      cpu.svg.querySelector('polygon[fill="var(--accent)"]'),
    ).not.toBeNull();
    expect(
      cpu.svg.querySelector('path[ecmeta_series_index="3"]'),
    ).not.toBeNull();
    cpu.chart.dispose();
    const disk = await svgFor(calls.options[2], 420, 160);
    expect(disk.svg.querySelector('polygon[fill="#10b981"]')).not.toBeNull();
    disk.chart.dispose();
  });
  it("shows missing-data text after 22 asleep buckets and two awake buckets", () => {
    const asleep = [...Array<boolean>(22).fill(true), false, false];
    const noValues = emptySeries(24);
    render(
      <ResourceCharts
        data={{
          ...response,
          at: Array.from({ length: 24 }, (_, index) => index * 3_600_000),
          asleep,
          running: Array<number | null>(24).fill(0),
          cpuUsed: noValues,
          cpuGiven: noValues,
          memoryUsed: noValues,
          memoryGiven: noValues,
          diskUsed: noValues,
          diskGiven: noValues,
          keptAsleep: noValues,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(3);
    expect(calls.options).toHaveLength(3);
    expect(chartSeries(calls.options[0])[0]).toMatchObject({
      markArea: { data: [[{ xAxis: 0, name: "Asleep" }, { xAxis: 22 }]] },
    });
  });
  it("draws a Used reading and suppresses missing-data text when any point has data", async () => {
    const oneUsed = {
      avg: [null, 5, null],
      peak: [null, 7, null],
      sandboxes: [null, 1, null],
    };
    render(
      <ResourceCharts
        data={{
          ...response,
          asleep: [false, false, false],
          cpuUsed: oneUsed,
          cpuGiven: empty,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const cpuFrame = screen.getByRole("img", { name: "CPU over time" });
    if (cpuFrame.parentElement === null)
      throw new Error("Expected the CPU chart frame");
    expect(
      within(cpuFrame.parentElement).queryByText("No resource data yet"),
    ).toBeNull();
    expect(chartSeries(calls.options[0])[0]).toMatchObject({
      data: [
        [0.5, null],
        [1.5, 5],
        [2.5, null],
      ],
    });
    const cpu = await svgFor(calls.options[0], 420, 160);
    expect(
      cpu.svg.querySelector('path[ecmeta_series_index="0"]'),
    ).not.toBeNull();
    cpu.chart.dispose();
  });
  it("tests both disk-activity series while keeping other Used frames independent", () => {
    const noActivity = empty;
    render(
      <ResourceCharts
        data={{
          ...response,
          diskActivityMeasured: true,
          cpuUsed: series,
          memoryUsed: series,
          diskUsed: series,
          diskRead: noActivity,
          diskWrite: noActivity,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(1);
    expect(
      screen.getByRole("img", { name: "Disk activity over time" }),
    ).toBeDefined();
    expect(calls.options).toHaveLength(4);
    expect(calls.options[3]).toMatchObject({
      series: [
        {
          name: "Read",
          data: [
            [0.5, null],
            [1.5, null],
            [2.5, null],
          ],
        },
        {
          name: "Write",
          data: [
            [0.5, null],
            [1.5, null],
            [2.5, null],
          ],
        },
      ],
    });
  });
  it("keeps the text when the response has zero points", () => {
    const none = emptySeries(0);
    render(
      <ResourceCharts
        data={{
          ...response,
          at: [],
          asleep: [],
          running: [],
          cpuUsed: none,
          cpuGiven: none,
          memoryUsed: none,
          memoryGiven: none,
          diskUsed: none,
          diskGiven: none,
          keptAsleep: none,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(3);
    expect(screen.queryByRole("img", { name: /over time/ })).toBeNull();
    expect(calls.options).toHaveLength(0);
  });
  it("lets the tooltip open under the non-interactive missing-data overlay", async () => {
    const given = { ...series, avg: [1, 2, 3] };
    render(
      <ResourceCharts
        data={{
          ...response,
          asleep: [false, false, false],
          cpuUsed: empty,
          cpuGiven: given,
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const overlay = screen.getAllByText("No resource data yet")[0]
      ?.parentElement;
    expect(overlay?.className).toContain("pointer-events-none");
    const container = document.createElement("div");
    document.body.appendChild(container);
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
    const chart = echarts.init(container, null, {
      renderer: "svg",
      width: 420,
      height: 160,
    });
    chart.setOption(calls.options[0]);
    const x = Number(chart.convertToPixel({ xAxisIndex: 0 }, 1.5));
    const y = Number(chart.convertToPixel({ yAxisIndex: 0 }, 2));
    chart.dispatchAction({ type: "showTip", x, y });
    expect(container.lastElementChild?.textContent).toContain("Given 2 vCPU");
    chart.dispose();
    container.remove();
  });
  it("shows a Given-only timestamp and totals coverage without Used or Peak", () => {
    const data = {
      ...response,
      cpuUsed: empty,
      cpuGiven: series,
      running: [1, 0, 1],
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
    const totalsTip = tooltipAt(calls.options[0], 0);
    expect(totalsTip).toMatch(/\d{2}:\d{2}/);
    expect(totalsTip).toContain("Given 1 vCPU · 0 of 1 sandboxes");
    expect(totalsTip).not.toContain("Used");
    expect(totalsTip).not.toContain("Peak");
    expect(chartSeries(calls.options[0])[3]).toMatchObject({
      data: [
        [0.5, 1],
        [1.5, null],
        [2.5, 3],
      ],
    });
    calls.options = [];
    render(
      <ResourceCharts
        data={data}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const sandboxTip = tooltipAt(calls.options[0], 0);
    expect(sandboxTip).toContain("Given 1 vCPU");
    expect(sandboxTip).not.toContain("sandboxes");
  });
  it("renders a long Kept run as one band and splits a run at a null", async () => {
    const keptValues = Array<number | null>(120).fill(1024);
    const kept = {
      avg: keptValues,
      peak: keptValues,
      sandboxes: Array<number | null>(120).fill(1),
    };
    const data = {
      ...response,
      at: Array.from({ length: 120 }, (_, index) => index * 60_000),
      asleep: Array<boolean>(120).fill(false),
      running: Array<number | null>(120).fill(0),
      cpuUsed: emptySeries(120),
      cpuGiven: emptySeries(120),
      memoryUsed: emptySeries(120),
      memoryGiven: emptySeries(120),
      diskUsed: emptySeries(120),
      diskGiven: emptySeries(120),
      keptAsleep: kept,
    };
    const view = render(
      <ResourceCharts
        data={data}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    expect(screen.getAllByText("No resource data yet")).toHaveLength(3);
    expect(calls.options).toHaveLength(1);
    const option = calls.options[0];
    expect(chartSeries(option)[4]).toMatchObject({ name: "Kept asleep" });
    const continuous = await svgFor(option, 420, 160);
    const longBands = continuous.svg.querySelectorAll(
      'polygon[fill="#10b981"]',
    );
    expect(longBands).toHaveLength(1);
    const longBand = polygonBounds(longBands[0]);
    expect(longBand.area).toBeGreaterThan(0);
    expect(longBand.minX).toBeCloseTo(
      Number(continuous.chart.convertToPixel({ xAxisIndex: 0 }, 0)),
      0,
    );
    expect(longBand.maxX).toBeCloseTo(
      Number(continuous.chart.convertToPixel({ xAxisIndex: 0 }, 120)),
      0,
    );
    continuous.chart.dispose();

    const splitValues = [
      ...Array<number | null>(60).fill(1024),
      null,
      ...Array<number | null>(59).fill(1024),
    ];
    calls.options = [];
    view.rerender(
      <ResourceCharts
        data={{
          ...data,
          keptAsleep: {
            avg: splitValues,
            peak: splitValues,
            sandboxes: splitValues.map((value) => (value === null ? null : 1)),
          },
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const splitOption = calls.options[0];
    expect(chartSeries(splitOption)[4]).toMatchObject({ name: "Kept asleep" });
    const split = await svgFor(splitOption, 420, 160);
    const splitBands = split.svg.querySelectorAll('polygon[fill="#10b981"]');
    expect(splitBands).toHaveLength(2);
    for (const [index, start, end] of [
      [0, 0, 60],
      [1, 61, 120],
    ] as const) {
      const bounds = polygonBounds(splitBands[index]);
      expect(bounds.area).toBeGreaterThan(0);
      expect(bounds.minX).toBeCloseTo(
        Number(split.chart.convertToPixel({ xAxisIndex: 0 }, start)),
        0,
      );
      expect(bounds.maxX).toBeCloseTo(
        Number(split.chart.convertToPixel({ xAxisIndex: 0 }, end)),
        0,
      );
    }
    split.chart.dispose();
  });
  it("gives an isolated Kept bucket area at minute, hour, and day grain", async () => {
    const grains = [
      { grain: "hour", length: 24, bucket: 17, step: 3_600_000 },
      { grain: "day", length: 30, bucket: 21, step: 86_400_000 },
      { grain: "minute", length: 1440, bucket: 1020, step: 60_000 },
    ] as const;
    let view: RenderResult | undefined;
    for (const { grain, length, bucket, step } of grains) {
      const keptValues = Array<number | null>(length).fill(null);
      for (let index = 0; index < Math.floor(length / 2); index++)
        keptValues[index] = 1024;
      keptValues[bucket] = 2048;
      const kept = {
        avg: keptValues,
        peak: keptValues,
        sandboxes: keptValues.map((value) => (value === null ? null : 1)),
      };
      const noValues = emptySeries(length);
      const data = {
        ...response,
        grain,
        at: Array.from({ length }, (_, index) => index * step),
        asleep: Array<boolean>(length).fill(false),
        running: Array<number | null>(length).fill(0),
        cpuUsed: noValues,
        cpuGiven: noValues,
        memoryUsed: noValues,
        memoryGiven: noValues,
        diskUsed: noValues,
        diskGiven: noValues,
        keptAsleep: kept,
      };
      if (view === undefined) {
        view = render(
          <ResourceCharts
            data={data}
            loading={false}
            unavailable={false}
            retry={() => {}}
            totals={false}
            layout="detail"
          />,
        );
      } else {
        calls.options = [];
        view.rerender(
          <ResourceCharts
            data={data}
            loading={false}
            unavailable={false}
            retry={() => {}}
            totals={false}
            layout="detail"
          />,
        );
      }
      const option = calls.options[0];
      expect(chartSeries(option)[4]).toMatchObject({ name: "Kept asleep" });
      const rendered = await svgFor(
        option,
        grain === "minute" ? 319 : 420,
        160,
      );
      const bands = rendered.svg.querySelectorAll('polygon[fill="#10b981"]');
      expect(bands).toHaveLength(2);
      const expectedX = Number(
        rendered.chart.convertToPixel({ xAxisIndex: 0 }, bucket),
      );
      const isolated = Array.from(bands, polygonBounds).find(
        (bounds) => Math.abs(bounds.minX - expectedX) < 1,
      );
      if (isolated === undefined)
        throw new Error(`Expected isolated ${grain} bucket path`);
      expect(isolated.minX).toBeCloseTo(expectedX, 0);
      expect(isolated.maxX).toBeCloseTo(
        Number(rendered.chart.convertToPixel({ xAxisIndex: 0 }, bucket + 1)),
        0,
      );
      expect(isolated.area, `${grain} isolated Kept area`).toBeGreaterThan(0);
      rendered.chart.dispose();
    }
  });
  it("confines first- and last-point tooltips to the chart frame", async () => {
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
    const tooltip = calls.options[0].tooltip;
    expect(tooltip && !Array.isArray(tooltip) && tooltip.confine).toBe(true);
    expect(
      tooltip && !Array.isArray(tooltip) && tooltip.extraCssText,
    ).toContain("max-width: 100%");
    const container = document.createElement("div");
    container.style.width = "420px";
    container.style.height = "160px";
    document.body.appendChild(container);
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
    const chart = echarts.init(container, null, {
      renderer: "svg",
      width: 420,
      height: 160,
    });
    chart.setOption(calls.options[0]);
    for (const xValue of [0.1, 2.9]) {
      const x = Number(chart.convertToPixel({ xAxisIndex: 0 }, xValue));
      chart.dispatchAction({ type: "showTip", x, y: 70 });
      const tip = container.lastElementChild;
      expect(tip?.textContent).toMatch(/\d{2}:\d{2}/);
      const left = Number.parseFloat(
        tip?.getAttribute("style")?.match(/left:\s*([\d.-]+)px/)?.[1] ?? "NaN",
      );
      const top = Number.parseFloat(
        tip?.getAttribute("style")?.match(/top:\s*([\d.-]+)px/)?.[1] ?? "NaN",
      );
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThanOrEqual(420);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThanOrEqual(160);
    }
    chart.dispose();
    container.remove();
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
  it("draws one line in place of the frames for an unavailable response", () => {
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
    expect(
      screen.getByText("Couldn't load CPU, memory or disk usage."),
    ).toBeTruthy();
    expect(screen.queryByText("Disk activity")).toBeNull();
    expect(screen.queryByText("Read")).toBeNull();
  });
  it("shows loading in the frames, and one line with one Retry when unavailable", () => {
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
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(
      screen.getByText("Couldn't load CPU, memory or disk usage."),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });
  it("uses the caller's sandbox payer when the panel owner is none", () => {
    render(
      <SandboxResourcesSummary
        client={null}
        owner={{ kind: "none" }}
        windowDays={7}
        timezone="UTC"
        pageRetries={false}
        retryRef={null}
      />,
    );
    expect(calls.requests[0]).toMatchObject({
      scope: { kind: "owner", owner: { kind: "mine" } },
      window: { kind: "calendar", days: 7 },
      timezone: "UTC",
      enabled: true,
    });
  });
  function xAxisDateLabels(chart: EChartsType): Array<{
    readonly text: string;
    readonly left: number;
    readonly right: number;
  }> {
    const labels: Array<{
      readonly text: string;
      readonly left: number;
      readonly right: number;
    }> = [];
    for (const element of chart.getZr().storage.getDisplayList()) {
      if (
        (element.type !== "tspan" && element.type !== "text") ||
        element.ignore ||
        element.invisible
      )
        continue;
      const text: unknown = element.style["text"];
      if (typeof text !== "string" || text.length === 0) continue;
      const rect = element.getBoundingRect().clone();
      element.updateTransform();
      rect.applyTransform(element.transform);
      if (rect.y <= 100 || /^\d+(?:,\d+)*(?:\.\d+)?$/.test(text)) continue;
      labels.push({
        text,
        left: rect.x,
        right: rect.x + rect.width,
      });
    }
    return labels;
  }

  it("keeps x-axis date labels inside the chart bounds on narrow hourly windows", async () => {
    const start = Date.parse("2026-12-15T17:00:00Z");
    const cases: ReadonlyArray<{
      readonly length: number;
      readonly width: number;
      readonly peakValue: number;
    }> = [
      { length: 162, width: 185, peakValue: 5 },
      { length: 168, width: 180, peakValue: 5 },
      { length: 168, width: 190, peakValue: 5 },
    ];
    for (const scenario of cases) {
      cleanup();
      calls.options = [];
      const at = Array.from(
        { length: scenario.length },
        (_, index) => start + index * 3_600_000,
      );
      const used = emptySeries(scenario.length);
      used.avg[0] = scenario.peakValue;
      used.peak[0] = scenario.peakValue;
      used.sandboxes[0] = 1;
      render(
        <ResourceCharts
          data={{
            ...response,
            grain: "hour",
            at,
            asleep: Array<boolean>(scenario.length).fill(false),
            running: Array<number>(scenario.length).fill(1),
            cpuUsed: used,
            cpuGiven: emptySeries(scenario.length),
            memoryUsed: emptySeries(scenario.length),
            memoryGiven: emptySeries(scenario.length),
            diskUsed: emptySeries(scenario.length),
            diskGiven: emptySeries(scenario.length),
            keptAsleep: emptySeries(scenario.length),
          }}
          loading={false}
          unavailable={false}
          retry={() => {}}
          totals={false}
          layout="detail"
        />,
      );
      const rendered = await svgFor(calls.options[0], scenario.width, 132);
      try {
        const labels = xAxisDateLabels(rendered.chart);
        expect(labels.length).toBeGreaterThan(0);
        for (const label of labels) {
          expect(label.left).toBeGreaterThanOrEqual(0);
          expect(label.right).toBeLessThanOrEqual(scenario.width);
        }
      } finally {
        rendered.chart.dispose();
      }
    }
  });

  it("shows one x-axis date label for a single-bucket window", async () => {
    const start = Date.parse("2026-12-15T17:00:00Z");
    render(
      <ResourceCharts
        data={{
          ...response,
          grain: "hour",
          at: [start],
          asleep: [false],
          running: [1],
          cpuUsed: { avg: [1], peak: [1], sandboxes: [1] },
          cpuGiven: emptySeries(1),
          memoryUsed: emptySeries(1),
          memoryGiven: emptySeries(1),
          diskUsed: emptySeries(1),
          diskGiven: emptySeries(1),
          keptAsleep: emptySeries(1),
        }}
        loading={false}
        unavailable={false}
        retry={() => {}}
        totals={false}
        layout="detail"
      />,
    );
    const single = await svgFor(calls.options[0], 240, 132);
    try {
      const labels = xAxisDateLabels(single.chart);
      expect(labels).toHaveLength(1);
      expect(labels[0].left).toBeGreaterThanOrEqual(0);
      expect(labels[0].right).toBeLessThanOrEqual(240);
    } finally {
      single.chart.dispose();
    }
  });

  it("shows first, middle and last date labels on daily windows without clipping", async () => {
    const start = Date.parse("2026-09-24T00:00:00Z");
    const cases: ReadonlyArray<{
      readonly length: number;
      readonly width: number;
    }> = [
      { length: 7, width: 185 },
      { length: 30, width: 330 },
      { length: 90, width: 330 },
      { length: 90, width: 490 },
    ];
    for (const scenario of cases) {
      cleanup();
      calls.options = [];
      const at = Array.from(
        { length: scenario.length },
        (_, index) => start + index * 86_400_000,
      );
      const used = emptySeries(scenario.length);
      used.avg[0] = 5;
      used.peak[0] = 5;
      used.sandboxes[0] = 1;
      render(
        <ResourceCharts
          data={{
            ...response,
            grain: "day",
            at,
            asleep: Array<boolean>(scenario.length).fill(false),
            running: Array<number>(scenario.length).fill(1),
            cpuUsed: used,
            cpuGiven: emptySeries(scenario.length),
            memoryUsed: emptySeries(scenario.length),
            memoryGiven: emptySeries(scenario.length),
            diskUsed: emptySeries(scenario.length),
            diskGiven: emptySeries(scenario.length),
            keptAsleep: emptySeries(scenario.length),
          }}
          loading={false}
          unavailable={false}
          retry={() => {}}
          totals={false}
          layout="detail"
        />,
      );
      const rendered = await svgFor(calls.options[0], scenario.width, 132);
      try {
        const labels = xAxisDateLabels(rendered.chart);
        expect(labels).toHaveLength(3);
        expect(new Set(labels.map((label) => label.text)).size).toBe(3);
        for (const label of labels) {
          expect(label.left).toBeGreaterThanOrEqual(0);
          expect(label.right).toBeLessThanOrEqual(scenario.width);
        }
      } finally {
        rendered.chart.dispose();
      }
    }
  });
});
