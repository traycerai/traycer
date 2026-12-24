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
import { ChartAsTableContext } from "@/components/factory-dashboard/changes/chart-changes-context";
import { DashboardPickContext } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  barAxisLabels,
  barLabel,
  buildDashboardBarOption,
  dashboardBarsHeight,
  type DashboardChartSize,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  applyUsageSeriesVisibility,
  type UsageChartColumn,
} from "@/lib/usage-analytics/usage-chart-data";
import type { UsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { cn } from "@/lib/utils";

interface PlotBox {
  readonly x: number;
  readonly width: number;
}

interface DashboardBarChartProps {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly weekly: boolean;
  readonly formatValue: (value: number) => string;
  /** What the bars are, for a reader who cannot see them. */
  readonly caption: string;
  /** Each series' value over the period; `null` where values do not add up. */
  readonly totals: ReadonlyMap<string, number> | null;
  readonly size: DashboardChartSize;
}

/** The series a reader took out of a chart, and how they do it. */
interface SeriesToggle {
  readonly hidden: ReadonlySet<string>;
  readonly onToggle: (seriesKey: string) => void;
}

/**
 * A period in stacked bars. Pointing at a bar, tapping it, or the arrow keys
 * pick its day in every chart of the tab, and the legend then reads that
 * day's values in place of the period's.
 */
export function DashboardBarChart(props: DashboardBarChartProps): ReactNode {
  return <BarChart {...props} toggle={null} />;
}

/**
 * The same chart, whose legend takes a series out of the bars and puts it
 * back. Mount it under what its series are, so none stays hidden by a key
 * another split gave it.
 */
export function DashboardToggleBarChart(
  props: DashboardBarChartProps,
): ReactNode {
  const { columns, scale } = props;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const shownColumns = useMemo(
    () => applyUsageSeriesVisibility(columns, hidden),
    [columns, hidden],
  );
  const toggle = useMemo(
    () => ({
      hidden,
      onToggle: (seriesKey: string) =>
        setHidden((current) => {
          const next = new Set(current);
          if (!next.delete(seriesKey)) next.add(seriesKey);
          return next;
        }),
    }),
    [hidden],
  );
  // One series has nothing to be compared without, unless it is hidden.
  const canHide = scale.order.length > 1 || hidden.size > 0;
  return (
    <BarChart
      {...props}
      columns={shownColumns}
      toggle={canHide ? toggle : null}
    />
  );
}

function BarChart(
  props: DashboardBarChartProps & { readonly toggle: SeriesToggle | null },
): ReactNode {
  const { columns, scale, weekly, formatValue } = props;
  const { day, onPick } = use(DashboardPickContext);
  const asTable = use(ChartAsTableContext);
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
  const table = (
    <BarChartTable
      columns={columns}
      scale={scale}
      weekly={weekly}
      formatValue={formatValue}
      caption={props.caption}
      hidden={props.toggle?.hidden ?? null}
      drawn={asTable}
    />
  );
  if (asTable) return <div className="max-h-60 overflow-auto">{table}</div>;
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
        toggle={props.toggle}
      />
      {table}
    </div>
  );
}

const DRAWN_TABLE =
  "w-full text-right text-ui-sm tabular-nums [&_td]:py-1 [&_th]:py-1 [&_th]:font-medium [&_th:first-child]:text-left [&_thead]:text-ui-xs [&_thead]:text-muted-foreground [&_tbody_tr]:border-t [&_tbody_tr]:border-border/60";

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
    readonly toggle: SeriesToggle | null;
  },
): ReactNode {
  const { scale, weekly, formatValue, totals, picked, toggle } = props;
  const named = scale.order.length > 1 || toggle !== null;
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
                hidden={toggle === null ? null : toggle.hidden.has(seriesKey)}
                onToggle={() => toggle?.onToggle(seriesKey)}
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
          named={named}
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
    /** The period's row names the series. */
    readonly named: boolean;
  },
): ReactNode {
  const { scale, weekly, formatValue, picked, named } = props;
  const row = useRef<HTMLUListElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const own = row.current;
    const period = own?.previousElementSibling;
    if (own !== null && period instanceof HTMLElement)
      setFits(own.offsetHeight <= period.offsetHeight);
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
      {named
        ? heldSegments(picked, scale).map((segment) => (
            <LegendEntry
              key={segment.seriesKey}
              color={scale.colorVar(segment.seriesKey)}
              label={fits ? scale.labelFor(segment.seriesKey) : null}
              value={formatValue(segment.value)}
              hidden={null}
              onToggle={null}
            />
          ))
        : null}
    </ul>
  );
}

function LegendEntry(props: {
  readonly color: string;
  readonly label: string | null;
  readonly value: string | null;
  /** `null` where the entry only names its colour. */
  readonly hidden: boolean | null;
  readonly onToggle: (() => void) | null;
}): ReactNode {
  const entry = (
    <>
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full bg-(--swatch)"
        style={{ "--swatch": props.color } as CSSProperties}
      />
      {[props.label, props.value].filter((text) => text !== null).join(" ")}
    </>
  );
  if (props.hidden === null || props.onToggle === null)
    return <li className="flex items-center gap-1.5">{entry}</li>;
  return (
    <li>
      <button
        type="button"
        aria-pressed={!props.hidden}
        className={cn(
          "flex items-center gap-1.5 rounded-sm outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring",
          props.hidden && "opacity-40",
        )}
        onClick={props.onToggle}
      >
        {entry}
      </button>
    </li>
  );
}

/**
 * The bars' values as a table: drawn where the person asked for one, else for
 * a reader who cannot see the bars.
 */
function BarChartTable(
  props: BarSeriesProps & {
    readonly caption: string;
    readonly hidden: ReadonlySet<string> | null;
    readonly drawn: boolean;
  },
): ReactNode {
  const { columns, drawn, scale, weekly, formatValue, hidden } = props;
  const shown = scale.order.filter(
    (seriesKey) => hidden?.has(seriesKey) !== true,
  );
  return (
    <table
      className={drawn ? DRAWN_TABLE : "sr-only"}
      data-testid="dashboard-chart-table"
    >
      <caption className="sr-only">{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col">{weekly ? "Week" : "Day"}</th>
          {shown.map((seriesKey) => (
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
            {shown.map((seriesKey) => {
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
