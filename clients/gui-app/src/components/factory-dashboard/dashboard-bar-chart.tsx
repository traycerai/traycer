import {
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { EChartsContainer } from "@/components/usage-analytics/echarts-container";
import { DashboardPickContext } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  barAxisLabels,
  barLabel,
  buildDashboardBarOption,
  dashboardBarsHeight,
  type DashboardChartSize,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import type { UsageChartColumn } from "@/lib/usage-analytics/usage-chart-data";
import type { UsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { cn } from "@/lib/utils";

interface PlotBox {
  readonly x: number;
  readonly width: number;
}

/**
 * A period in stacked bars. Pointing at a bar, tapping it, or the arrow keys
 * pick its day in every chart of the tab, and the legend then reads that
 * day's values in place of the period's.
 */
export function DashboardBarChart(props: {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly weekly: boolean;
  readonly formatValue: (value: number) => string;
  /** What the bars are, for a reader who cannot see them. */
  readonly caption: string;
  /** Each series' value over the period; `null` where values do not add up. */
  readonly totals: ReadonlyMap<string, number> | null;
  readonly size: DashboardChartSize;
}): ReactNode {
  const { columns, scale, weekly, formatValue } = props;
  const { day, onPick } = use(DashboardPickContext);
  const [plot, setPlot] = useState<PlotBox | null>(null);
  const [fontFamily] = useState(
    () => getComputedStyle(document.body).fontFamily,
  );
  const onGridRect = useCallback((rect: PlotBox) => {
    const next = { x: Math.round(rect.x), width: Math.round(rect.width) };
    setPlot((current) =>
      current?.x === next.x && current.width === next.width ? current : next,
    );
  }, []);
  const slotWidth =
    plot === null || columns.length === 0 ? null : plot.width / columns.length;
  const option = useMemo(
    () =>
      buildDashboardBarOption({
        columns,
        scale,
        labels: barAxisLabels(
          columns.map((column) => column.day),
          slotWidth,
          weekly,
        ),
        formatValue,
        fontFamily,
      }),
    [columns, scale, slotWidth, weekly, formatValue, fontFamily],
  );
  const picked = columns.findIndex((column) => column.day === day);
  const pick = (index: number | null): void => {
    onPick(index === null ? null : (columns.at(index)?.day ?? null));
  };
  const indexAt = (event: PointerEvent<HTMLElement>): number | null => {
    if (plot === null || slotWidth === null) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientX - box.left - plot.x) / slotWidth);
    return index < 0 || index >= columns.length ? null : index;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const next = pickedByKey(event.key, picked, columns.length);
    if (next === null) return;
    event.preventDefault();
    pick(next);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="relative">
        {picked === -1 || plot === null || slotWidth === null ? null : (
          <div
            aria-hidden
            className="absolute inset-y-0 left-(--bar-left) w-(--bar-width) rounded-md bg-foreground/6"
            data-testid="dashboard-chart-picked"
            data-usage-export-exclude=""
            style={
              {
                "--bar-left": `${String(plot.x + slotWidth * (picked + 0.08))}px`,
                "--bar-width": `${String(slotWidth * 0.84)}px`,
              } as CSSProperties
            }
          />
        )}
        <div aria-hidden className="relative">
          <EChartsContainer
            option={option}
            className={cn(dashboardBarsHeight(props.size), "w-full")}
            ariaLabel={props.caption}
            testId="dashboard-chart-canvas"
            onGridRect={onGridRect}
          />
        </div>
        <div
          role="slider"
          tabIndex={0}
          aria-label={props.caption}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, columns.length - 1)}
          aria-valuenow={picked === -1 ? columns.length - 1 : picked}
          aria-valuetext={
            picked === -1
              ? "No day picked"
              : barValueText(columns[picked], scale, weekly, formatValue)
          }
          className="absolute inset-0 touch-pan-y rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="dashboard-chart-days"
          data-usage-export-exclude=""
          onKeyDown={onKeyDown}
          onBlur={() => onPick(null)}
          onPointerMove={(event) => {
            if (event.pointerType === "mouse") pick(indexAt(event));
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") onPick(null);
          }}
          onPointerUp={(event) => {
            if (event.pointerType === "mouse") return;
            const index = indexAt(event);
            pick(index === picked ? null : index);
          }}
        />
      </div>
      <BarChartLegend
        columns={columns}
        scale={scale}
        weekly={weekly}
        formatValue={formatValue}
        totals={props.totals}
        picked={picked === -1 ? null : columns[picked]}
      />
      <BarChartTable
        columns={columns}
        scale={scale}
        weekly={weekly}
        formatValue={formatValue}
        caption={props.caption}
      />
    </div>
  );
}

/** The bar an arrow key moves to; `null` for a key the chart does not use. */
function pickedByKey(
  key: string,
  picked: number,
  count: number,
): number | null {
  if (count === 0) return null;
  const last = count - 1;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return picked === -1 ? last : Math.max(0, picked - 1);
    case "ArrowRight":
    case "ArrowUp":
      return picked === -1 ? last : Math.min(last, picked + 1);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

interface BarSeriesProps {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly weekly: boolean;
  readonly formatValue: (value: number) => string;
}

/** The series a bar holds something of, in stacking order. */
function heldSegments(column: UsageChartColumn, scale: UsageSeriesScale) {
  return scale.order.flatMap((seriesKey) => {
    const segment = column.segments.find(
      (entry) => entry.seriesKey === seriesKey,
    );
    return segment === undefined || segment.value === 0 ? [] : [segment];
  });
}

function barTotalText(
  column: UsageChartColumn,
  weekly: boolean,
  formatValue: (value: number) => string,
): string {
  const label = barLabel(column.day, weekly);
  return column.segments.length === 0
    ? `${label}: no data`
    : `${label}: ${formatValue(column.total)}`;
}

function barValueText(
  column: UsageChartColumn,
  scale: UsageSeriesScale,
  weekly: boolean,
  formatValue: (value: number) => string,
): string {
  const total = barTotalText(column, weekly, formatValue);
  if (scale.order.length < 2) return total;
  return [
    total,
    ...heldSegments(column, scale).map(
      (segment) =>
        `${scale.labelFor(segment.seriesKey)} ${formatValue(segment.value)}`,
    ),
  ].join(", ");
}

const LEGEND_ROW =
  "col-start-1 row-start-1 flex flex-wrap gap-x-2.5 gap-y-1 self-start";

/**
 * The colours by name with their values. The period's row keeps its place
 * under the picked day's, so picking never moves what is below.
 */
function BarChartLegend(
  props: BarSeriesProps & {
    readonly totals: ReadonlyMap<string, number> | null;
    readonly picked: UsageChartColumn | null;
  },
): ReactNode {
  const { scale, weekly, formatValue, totals, picked } = props;
  const named = scale.order.length > 1;
  return (
    <div className="grid min-h-4 text-ui-xs text-muted-foreground">
      <ul
        className={cn(LEGEND_ROW, picked !== null && "invisible")}
        data-testid="dashboard-chart-legend"
      >
        {named
          ? scale.order.map((seriesKey) => (
              <LegendEntry
                key={seriesKey}
                color={scale.colorVar(seriesKey)}
                label={scale.labelFor(seriesKey)}
                value={
                  totals === null
                    ? null
                    : formatValue(totals.get(seriesKey) ?? 0)
                }
              />
            ))
          : null}
      </ul>
      {picked === null ? null : (
        <PickedValues
          key={picked.day}
          scale={scale}
          weekly={weekly}
          formatValue={formatValue}
          picked={picked}
        />
      )}
    </div>
  );
}

/**
 * The picked day in the period's place. Where the names would need another
 * line, the colours stand alone: the names were read there a moment before.
 */
function PickedValues(
  props: Pick<BarSeriesProps, "scale" | "weekly" | "formatValue"> & {
    readonly picked: UsageChartColumn;
  },
): ReactNode {
  const { scale, weekly, formatValue, picked } = props;
  const row = useRef<HTMLUListElement>(null);
  const [named, setNamed] = useState(true);
  useLayoutEffect(() => {
    const own = row.current;
    const period = own?.previousElementSibling;
    if (own !== null && period instanceof HTMLElement)
      setNamed(own.offsetHeight <= period.offsetHeight);
  }, []);
  return (
    <ul
      ref={row}
      className={LEGEND_ROW}
      data-testid="dashboard-chart-picked-values"
    >
      <li className="font-medium text-foreground">
        {barTotalText(picked, weekly, formatValue)}
      </li>
      {scale.order.length < 2
        ? null
        : heldSegments(picked, scale).map((segment) => (
            <LegendEntry
              key={segment.seriesKey}
              color={scale.colorVar(segment.seriesKey)}
              label={named ? scale.labelFor(segment.seriesKey) : null}
              value={formatValue(segment.value)}
            />
          ))}
    </ul>
  );
}

function LegendEntry(props: {
  readonly color: string;
  readonly label: string | null;
  readonly value: string | null;
}): ReactNode {
  return (
    <li className="flex items-center gap-1.5">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full bg-(--swatch)"
        style={{ "--swatch": props.color } as CSSProperties}
      />
      {[props.label, props.value].filter((text) => text !== null).join(" ")}
    </li>
  );
}

/** The bars' values as a table, for a reader who cannot see them. */
function BarChartTable(
  props: BarSeriesProps & { readonly caption: string },
): ReactNode {
  const { columns, scale, weekly, formatValue } = props;
  return (
    <table className="sr-only" data-testid="dashboard-chart-table">
      <caption>{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col">{weekly ? "Week" : "Day"}</th>
          {scale.order.map((seriesKey) => (
            <th key={seriesKey} scope="col">
              {scale.labelFor(seriesKey)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {columns.map((column) => (
          <tr key={column.day}>
            <th scope="row">{barLabel(column.day, weekly)}</th>
            {scale.order.map((seriesKey) => {
              const segment = column.segments.find(
                (entry) => entry.seriesKey === seriesKey,
              );
              return (
                <td key={seriesKey}>
                  {segment === undefined
                    ? "No data"
                    : formatValue(segment.value)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
