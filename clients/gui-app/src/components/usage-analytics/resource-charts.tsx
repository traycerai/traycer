import { useRef, useState, type ReactNode } from "react";
import type { HostSandboxResourcesResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { LineSeriesOption } from "echarts/charts";
import { EChartsContainer } from "@/components/usage-analytics/echarts-container";
import type { UsageChartOption } from "@/lib/usage-analytics/usage-chart-option";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Response = HostSandboxResourcesResponse;
type Series = Response["cpuUsed"];
type Metric = {
  title: string;
  unit: string;
  divisor: number;
  used: Series;
  given: Series | null;
  write: Series | null;
  kept: Series | null;
};

const usedColor = "#3b82f6";
const writeColor = "#f59e0b";
const keptColor = "#10b981";

/** The least width of an asleep band that holds the word above it. */
const ASLEEP_WORD_PX = 36;
/** The dot for a reading with none on either side, which no line shows. */
const LONE_READING_PX = 3;
const DAY_MS = 86_400_000;

const numberFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});
const dayFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function number(value: number): string {
  return numberFormatter.format(value);
}

function date(at: number, grain: Response["grain"]): string {
  const day = dayFormatter.format(at);
  return grain === "day" ? day : `${day} ${timeFormatter.format(at)}`;
}

/** The day or the time: two ends with both do not fit under a narrow chart. */
function endDate(at: number, data: Response): string {
  if (data.grain === "day" || data.at.length === 1) return date(at, data.grain);
  return data.at[data.at.length - 1] - data.at[0] >= DAY_MS
    ? dayFormatter.format(at)
    : timeFormatter.format(at);
}

interface Band {
  readonly start: number;
  readonly end: number;
}

function asleepBands(data: Response): Band[] {
  const bands: Band[] = [];
  for (let i = 0; i < data.asleep.length; i++) {
    if (!data.asleep[i]) continue;
    const start = i;
    while (i + 1 < data.asleep.length && data.asleep[i + 1]) i++;
    bands.push({ start, end: i + 1 });
  }
  return bands;
}

function widest(bands: readonly Band[]): Band | null {
  return bands.reduce<Band | null>(
    (best, band) =>
      best === null || band.end - band.start > best.end - best.start
        ? band
        : best,
    null,
  );
}

function option(
  data: Response,
  metric: Metric,
  nameAsleep: boolean,
): UsageChartOption {
  const values = (series: Series, field: "avg" | "peak") =>
    series[field].map((v) => (v === null ? null : v / metric.divisor));
  const avg = values(metric.used, "avg");
  const peak = values(metric.used, "peak");
  const asleep = asleepBands(data);
  const named = nameAsleep ? widest(asleep) : null;
  const line = (
    name: string,
    points: (number | null)[],
    color: string,
  ): LineSeriesOption => ({
    name,
    type: "line",
    data: points.map((point, index) => [index + 0.5, point]),
    symbol: "none",
    connectNulls: false,
    lineStyle: { color, width: 1.75 },
    itemStyle: { color },
  });
  const reading = (
    name: string,
    points: (number | null)[],
    color: string,
  ): LineSeriesOption => ({
    ...line(name, points, color),
    symbol: "circle",
    symbolSize: (_value, params) => {
      const index = params.dataIndex;
      return points[index] !== null &&
        (index === 0 || points[index - 1] === null) &&
        (index === points.length - 1 || points[index + 1] === null)
        ? LONE_READING_PX
        : 0;
    },
  });
  const series: LineSeriesOption[] = [
    {
      ...reading(metric.write === null ? "Used" : "Read", avg, usedColor),
      markArea: {
        silent: true,
        itemStyle: { color: "var(--accent)", opacity: 0.45 },
        label: { color: "var(--muted-foreground)", fontSize: 10 },
        data: asleep.map((band) => [
          { xAxis: band.start, name: band === named ? "Asleep" : "" },
          { xAxis: band.end },
        ]),
      },
    },
  ];
  if (metric.write === null)
    series.push(
      {
        ...line(
          "Peak base",
          avg.map((v, i) => (peak[i] === null ? null : v)),
          usedColor,
        ),
        stack: "peak",
        lineStyle: { opacity: 0 },
        silent: true,
      },
      {
        ...line(
          "Peak",
          peak.map((v, i) =>
            v === null || avg[i] === null
              ? null
              : Math.max(0, v - (avg[i] ?? 0)),
          ),
          usedColor,
        ),
        stack: "peak",
        lineStyle: { opacity: 0 },
        areaStyle: { color: usedColor, opacity: 0.18 },
        silent: true,
      },
    );
  if (metric.given !== null)
    series.push({
      ...line("Given", values(metric.given, "avg"), "var(--muted-foreground)"),
      step: "end",
      lineStyle: {
        color: "var(--muted-foreground)",
        type: "dashed",
        width: 1.25,
      },
    });
  if (metric.kept !== null) {
    const kept = values(metric.kept, "avg");
    const areas: Array<
      [{ xAxis: number; yAxis: number }, { xAxis: number; yAxis: number }]
    > = [];
    for (let i = 0; i < kept.length; i++) {
      const value = kept[i];
      if (value === null) continue;
      const start = i;
      while (i + 1 < kept.length && kept[i + 1] === value) i++;
      areas.push([
        { xAxis: start, yAxis: 0 },
        { xAxis: i + 1, yAxis: value },
      ]);
    }
    series.push({
      ...line("Kept asleep", kept, keptColor),
      silent: true,
      tooltip: { show: false },
      lineStyle: { opacity: 0 },
      markArea: {
        silent: true,
        label: { show: false },
        itemStyle: { color: keptColor, opacity: 0.32 },
        data: areas,
      },
    });
  }
  if (metric.write !== null)
    series.push(reading("Write", values(metric.write, "avg"), writeColor));
  const span = Math.max(1, data.at.length);
  const interval =
    data.grain === "day" && span > 3 ? Math.ceil(span / 2) : span;
  return {
    animation: false,
    grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
    xAxis: {
      type: "value",
      min: 0,
      max: span,
      interval,
      axisLabel: {
        color: "var(--muted-foreground)",
        fontSize: 10,
        hideOverlap: true,
        alignMinLabel: "left",
        alignMaxLabel: "right",
        formatter: (value: number) => {
          if (data.at.length <= 1 && value > 0) return "";
          const index = Math.min(data.at.length - 1, Math.floor(value));
          return index < 0 ? "" : endDate(data.at[index], data);
        },
      },
      axisTick: { show: false },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      axisLabel: { color: "var(--muted-foreground)", fontSize: 10 },
      splitLine: { lineStyle: { color: "var(--border)" } },
    },
    tooltip: {
      trigger: "axis",
      confine: true,
      extraCssText:
        "max-width: 100%; box-sizing: border-box; white-space: normal; overflow-wrap: anywhere;",
      formatter: (params) => {
        if (Array.isArray(params) && params.length === 0) return "";
        const first = Array.isArray(params) ? params[0] : params;
        const axis = "axisValue" in first ? first.axisValue : null;
        if (
          typeof axis !== "number" ||
          !Number.isFinite(axis) ||
          axis < 0 ||
          axis >= data.at.length
        )
          return "";
        const index = Math.floor(axis);
        const parts = [date(data.at[index], data.grain)];
        const add = (label: string, value: number | null | undefined) => {
          if (value !== null && value !== undefined)
            parts.push(`${label} ${number(value / metric.divisor)}`);
        };
        if (metric.write !== null) {
          add("Read", metric.used.avg[index]);
          add("Write", metric.write.avg[index]);
        } else {
          add("Used", metric.used.avg[index]);
          add("Peak", metric.used.peak[index]);
          if (metric.given !== null) add("Given", metric.given.avg[index]);
          if (metric.kept !== null) add("Kept asleep", metric.kept.avg[index]);
        }
        if (parts.length > 1) parts[parts.length - 1] += ` ${metric.unit}`;
        return parts.join(" · ");
      },
    },
    series,
  };
}

interface ResourceChartsProps {
  readonly data: Response | null;
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly retry: () => void;
  /** `wide` draws its charts in one row where they fit, `detail` two by two. */
  readonly layout: "detail" | "wide";
}

interface Frame {
  readonly title: string;
  readonly unit: string;
  readonly metric: Metric | null;
}

function frames(data: Response | null): Frame[] {
  if (data === null)
    return [
      { title: "CPU", unit: "vCPU", metric: null },
      { title: "Memory", unit: "GiB", metric: null },
      { title: "Disk", unit: "GiB", metric: null },
      { title: "Disk activity", unit: "MB/s", metric: null },
    ];
  const metrics: Metric[] = [
    {
      title: "CPU",
      unit: "vCPU",
      divisor: 1,
      used: data.cpuUsed,
      given: data.cpuGiven,
      write: null,
      kept: null,
    },
    {
      title: "Memory",
      unit: "GiB",
      divisor: 1024,
      used: data.memoryUsed,
      given: data.memoryGiven,
      write: null,
      kept: null,
    },
    {
      title: "Disk",
      unit: "GiB",
      divisor: 1024,
      used: data.diskUsed,
      given: data.diskGiven,
      write: null,
      kept: data.keptAsleep,
    },
  ];
  if (data.diskActivityMeasured)
    metrics.push({
      title: "Disk activity",
      unit: "MB/s",
      divisor: 1_000_000,
      used: data.diskRead,
      given: null,
      write: data.diskWrite,
      kept: null,
    });
  return metrics.map((metric) => ({
    title: metric.title,
    unit: metric.unit,
    metric,
  }));
}

function isEmpty(metric: Metric | null, data: Response | null): boolean {
  if (metric === null || data === null) return true;
  const series = [metric.used, metric.given, metric.kept, metric.write];
  return (
    !data.asleep.some(Boolean) &&
    series.every(
      (item) =>
        item === null ||
        (item.avg.every((v) => v === null) &&
          item.peak.every((v) => v === null)),
    )
  );
}

function missingUsed(metric: Metric, data: Response): boolean {
  const used =
    metric.write === null ? [metric.used] : [metric.used, metric.write];
  return (
    (data.asleep.length === 0 || data.asleep.some((asleep) => !asleep)) &&
    used.every(
      (series) =>
        series.avg.every((value) => value === null) &&
        (metric.write !== null || series.peak.every((value) => value === null)),
    )
  );
}

function ChartFrame(
  props: ResourceChartsProps & {
    readonly frame: Frame;
    readonly index: number;
  },
): ReactNode {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [nameAsleep, setNameAsleep] = useState(false);
  const { data, frame } = props;
  const metric = frame.metric;
  let content: ReactNode;
  if (props.loading) content = "Loading…";
  else if (props.unavailable)
    content = (
      <>
        Unavailable
        <Button variant="outline" size="sm" onClick={props.retry}>
          Retry
        </Button>
      </>
    );
  else if (data === null || metric === null || isEmpty(metric, data))
    content = "No resource data yet";
  else
    content = (
      <div className="relative">
        <EChartsContainer
          option={option(data, metric, nameAsleep)}
          className="h-[clamp(7rem,16vh,9rem)] w-full"
          ariaLabel={`${frame.title} over time`}
          testId={`resource-chart-${props.index}`}
          onGridRect={(rect) => {
            const band = widest(asleepBands(data));
            setNameAsleep(
              band !== null &&
                (rect.width * (band.end - band.start)) / data.at.length >=
                  ASLEEP_WORD_PX,
            );
            const overlay = overlayRef.current;
            if (overlay === null) return;
            overlay.style.left = `${rect.x}px`;
            overlay.style.top = `${rect.y}px`;
            overlay.style.width = `${rect.width}px`;
            overlay.style.height = `${rect.height}px`;
          }}
        />
        {missingUsed(metric, data) ? (
          <div
            ref={overlayRef}
            className="pointer-events-none absolute inset-0 flex items-center justify-center text-ui-xs text-muted-foreground"
          >
            <span className="bg-[var(--rc-surface,var(--background))] px-1">
              No resource data yet
            </span>
          </div>
        ) : null}
      </div>
    );
  let caption: string | null = null;
  if (data?.grain === "hour") caption = "Hourly";
  if (data?.grain === "day") caption = "Daily";
  const state =
    props.loading ||
    props.unavailable ||
    data === null ||
    isEmpty(metric, data);
  return (
    <div className="min-w-0 space-y-1.5 rounded-lg border bg-[var(--rc-surface,var(--background))] p-3">
      <div className="flex justify-between text-ui-xs">
        <span className="font-medium">{frame.title}</span>
        <span className="text-muted-foreground">{frame.unit}</span>
      </div>
      {state ? (
        <div className="flex h-[clamp(7rem,16vh,9rem)] flex-col items-center justify-center gap-2 text-ui-xs text-muted-foreground">
          {content}
        </div>
      ) : (
        content
      )}
      {caption === null ? null : (
        <div className="text-ui-xs text-muted-foreground">{caption}</div>
      )}
    </div>
  );
}

function legendClass(label: string): string {
  if (label === "Peak") return "h-2 bg-[#3b82f6] opacity-20";
  if (label === "Kept asleep") return "h-2 bg-[#10b981] opacity-30";
  if (label === "Asleep") return "h-2 border bg-foreground/8";
  if (label === "Given")
    return "border-t border-dashed border-muted-foreground";
  if (label === "Write") return "border-t-2 border-[#f59e0b]";
  return "border-t-2 border-[#3b82f6]";
}

export function ResourceCharts(props: ResourceChartsProps): ReactNode {
  let columns = "@sm:grid-cols-2";
  if (props.data?.diskActivityMeasured === false) columns = "@sm:grid-cols-3";
  else if (props.layout === "wide") columns = "@lg:grid-cols-4";
  const labels = ["Used", "Peak", "Given", "Kept asleep", "Asleep"];
  if (props.data?.diskActivityMeasured !== false) labels.push("Read", "Write");
  return (
    <div className="@container space-y-3">
      <div className={cn("grid grid-cols-1 gap-3", columns)}>
        {frames(props.data).map((frame, index) => (
          <ChartFrame
            key={frame.title}
            {...props}
            frame={frame}
            index={index}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-3 text-ui-xs text-muted-foreground">
        {labels.map((label) => (
          <span key={label} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className={cn("inline-block w-4", legendClass(label))}
            />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}
