import { memo, useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Line, Path } from "react-native-svg";
import {
  barAxisLabels,
  barLabel,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  applyUsageSeriesVisibility,
  type UsageChartColumn,
} from "@/lib/usage-analytics/usage-chart-data";
import type { UsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { useAppearance } from "../../appearance";
import { AppText, haptic } from "../../parts";
import { RowsTable, useAsTable } from "./Card";
import { useSeriesColor } from "./colors";
import { usePick } from "./scope";

export const BARS_HEIGHT = { half: 96, wide: 168 } as const;
/** The bars with the days and a one-line legend under them. */
export const CHART_HEIGHT = { half: 144, wide: 216 } as const;

interface BarChartProps {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly weekly: boolean;
  readonly formatValue: (value: number) => string;
  /** What the bars are, for a reader who cannot see them. */
  readonly caption: string;
  /** Each series over the period; `null` where values do not add up. */
  readonly totals: ReadonlyMap<string, number> | null;
  readonly size: keyof typeof BARS_HEIGHT;
  /** The legend takes a series out of the bars and puts it back. */
  readonly hides: boolean;
}

const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

/**
 * A period in stacked bars. A tap on a bar picks its day in every chart of the
 * tab, and the legend then reads that day's values in place of the period's.
 */
export function BarChart(props: BarChartProps) {
  const { scale, weekly, formatValue, totals } = props;
  const [hidden, setHidden] = useState(NOTHING_HIDDEN);
  const columns = useMemo(
    () =>
      hidden.size === 0
        ? props.columns
        : applyUsageSeriesVisibility(props.columns, hidden),
    [hidden, props.columns],
  );
  const { day, onPick } = usePick();
  const asTable = useAsTable();
  const picked = columns.findIndex((column) => column.day === day);
  const pick = useCallback(
    (index: number) => {
      haptic("selection");
      onPick(index === picked ? null : (columns.at(index)?.day ?? null));
    },
    [columns, onPick, picked],
  );
  if (asTable)
    return (
      <ChartTable
        columns={columns}
        scale={scale}
        weekly={weekly}
        formatValue={formatValue}
        hidden={hidden}
      />
    );
  const pickedColumn = picked === -1 ? null : columns[picked];
  return (
    <View style={styles.chart}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={props.caption}
        accessibilityValue={{
          text:
            pickedColumn === null
              ? "No day picked"
              : barText(pickedColumn, scale, weekly, formatValue),
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) => {
          const last = columns.length - 1;
          if (last < 0) return;
          const step = nativeEvent.actionName === "increment" ? 1 : -1;
          const next =
            picked === -1 ? last : Math.min(last, Math.max(0, picked + step));
          onPick(columns[next].day);
        }}
      >
        <Plot
          columns={columns}
          scale={scale}
          weekly={weekly}
          formatValue={formatValue}
          height={BARS_HEIGHT[props.size]}
          picked={picked}
          onPick={pick}
        />
      </View>
      <Legend
        scale={scale}
        weekly={weekly}
        formatValue={formatValue}
        totals={totals}
        picked={pickedColumn}
        hidden={hidden}
        // One series has nothing to be compared without, unless it is hidden.
        onToggle={
          props.hides && (scale.order.length > 1 || hidden.size > 0)
            ? (key) =>
                setHidden((held) => {
                  const next = new Set(held);
                  if (!next.delete(key)) next.add(key);
                  return next;
                })
            : null
        }
      />
    </View>
  );
}

const TOP = 6;
const DAYS = 22;

const Plot = memo(function Plot({
  columns,
  scale,
  weekly,
  formatValue,
  height,
  picked,
  onPick,
}: {
  columns: readonly UsageChartColumn[];
  scale: UsageSeriesScale;
  weekly: boolean;
  formatValue: (value: number) => string;
  height: number;
  picked: number;
  onPick: (index: number) => void;
}) {
  const { colors } = useAppearance();
  const [width, setWidth] = useState(0);
  const axis = useMemo(() => axisOf(columns), [columns]);
  const ticks = useMemo(
    () =>
      axis.ticks.map((value) => ({
        value,
        // The figures carry the asterisk; a scale is no figure.
        label: formatValue(value).replace(/(\.00)?\*?$/, ""),
      })),
    [axis, formatValue],
  );
  const gutter =
    Math.max(0, ...ticks.map((tick) => tick.label.length)) * 6.6 + 8;
  const plotWidth = Math.max(0, width - gutter);
  const slot = columns.length === 0 ? 0 : plotWidth / columns.length;
  const yOf = (value: number) =>
    TOP + (height - TOP) * ((axis.max - value) / (axis.max - axis.min));
  const labels = useMemo(
    () =>
      barAxisLabels(
        columns.map((column) => column.day),
        slot === 0 ? null : slot,
        weekly,
      ),
    [columns, slot, weekly],
  );
  return (
    <Pressable
      // The chart around it is what VoiceOver reads.
      accessible={false}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onPress={(event) => {
        if (slot === 0) return;
        const index = Math.floor((event.nativeEvent.locationX - gutter) / slot);
        if (index >= 0 && index < columns.length) onPick(index);
      }}
      style={{ height: height + DAYS }}
    >
      {width > 0 && (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {picked !== -1 && (
            <View
              style={[
                styles.picked,
                {
                  left: gutter + slot * (picked + 0.08),
                  width: slot * 0.84,
                  backgroundColor: colors.fill,
                },
              ]}
            />
          )}
          <Svg width={width} height={height + 1} style={styles.svg}>
            {ticks.map((tick) => (
              <Line
                key={tick.value}
                x1={gutter}
                x2={width}
                y1={yOf(tick.value)}
                y2={yOf(tick.value)}
                stroke={colors.border}
                strokeWidth={StyleSheet.hairlineWidth}
              />
            ))}
            <Bars
              columns={columns}
              scale={scale}
              left={gutter}
              slot={slot}
              zero={yOf(0)}
              perUnit={(height - TOP) / (axis.max - axis.min)}
            />
          </Svg>
          {ticks.map((tick) => (
            <AppText
              key={tick.value}
              kind="caption"
              tone="muted"
              allowFontScaling={false}
              numberOfLines={1}
              style={[styles.tick, { top: yOf(tick.value) - 8, width: gutter }]}
            >
              {tick.label}
            </AppText>
          ))}
          {labels.map(
            (label, index) =>
              label !== "" && (
                <AppText
                  key={columns[index].day}
                  kind="caption"
                  tone="muted"
                  allowFontScaling={false}
                  numberOfLines={1}
                  style={[
                    styles.day,
                    {
                      top: height + 5,
                      left: gutter + slot * (index + 0.5) - DAY_WIDTH / 2,
                    },
                    index === 0 && slot < DAY_WIDTH && styles.firstDay,
                    index === 0 && slot < DAY_WIDTH && { left: gutter },
                  ]}
                >
                  {label}
                </AppText>
              ),
          )}
        </View>
      )}
    </Pressable>
  );
});

const DAY_WIDTH = 52;
const BAR_MAX = 40;

/** The stacks. Apart from the picked day, which is drawn behind them. */
const Bars = memo(function Bars({
  columns,
  scale,
  left,
  slot,
  zero,
  perUnit,
}: {
  columns: readonly UsageChartColumn[];
  scale: UsageSeriesScale;
  left: number;
  slot: number;
  zero: number;
  perUnit: number;
}) {
  const color = useSeriesColor();
  const width = Math.max(1, Math.min(BAR_MAX, slot * 0.56));
  // One path a series, so a long period is a handful of nodes.
  const paths = useMemo(() => {
    const drawn = new Map<string, string>();
    columns.forEach((column, index) => {
      const x = left + slot * (index + 0.5) - width / 2;
      const top = column.segments.filter((part) => part.value > 0).at(-1);
      const bottom = column.segments.filter((part) => part.value < 0).at(-1);
      let above = zero;
      let below = zero;
      for (const segment of column.segments) {
        if (segment.value === 0) continue;
        const length = Math.abs(segment.value) * perUnit;
        const up = segment.value > 0;
        const y = up ? above - length : below;
        if (up) above -= length;
        else below += length;
        const gap = length > 3 ? 1 : 0;
        const path = barPath({
          x,
          y: up ? y : y + gap,
          width,
          height: Math.max(0.5, length - gap),
          round: segment === top ? "top" : segment === bottom ? "bottom" : null,
        });
        drawn.set(
          segment.seriesKey,
          (drawn.get(segment.seriesKey) ?? "") + path,
        );
      }
    });
    return drawn;
  }, [columns, left, perUnit, slot, width, zero]);
  return scale.order.map((key) => {
    const path = paths.get(key);
    return path === undefined ? null : (
      <Path key={key} d={path} fill={color(scale.colorVar(key))} />
    );
  });
});

function barPath({
  x,
  y,
  width,
  height,
  round,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  round: "top" | "bottom" | null;
}): string {
  const r = round === null ? 0 : Math.min(4, width / 2, height);
  const right = x + width;
  const end = y + height;
  if (round === "top")
    return `M${x} ${end}V${y + r}Q${x} ${y} ${x + r} ${y}H${right - r}Q${right} ${y} ${right} ${y + r}V${end}Z`;
  if (round === "bottom")
    return `M${x} ${y}V${end - r}Q${x} ${end} ${x + r} ${end}H${right - r}Q${right} ${end} ${right} ${end - r}V${y}Z`;
  return `M${x} ${y}H${right}V${end}H${x}Z`;
}

const TICK_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/**
 * The lines of the reference's axis: none, a step and twice it, and as far
 * below as the lowest bar needs.
 */
function axisOf(columns: readonly UsageChartColumn[]): {
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly number[];
} {
  const reach = (side: 1 | -1) =>
    Math.max(
      0,
      ...columns.map((column) =>
        column.segments.reduce(
          (sum, segment) => sum + Math.max(0, segment.value * side),
          0,
        ),
      ),
    );
  const whole = columns.every((column) =>
    column.segments.every((segment) => Number.isInteger(segment.value)),
  );
  const highest = reach(1);
  const lowest = reach(-1);
  const unit = whole ? 1 : 0.01;
  const units = Math.max(1, Math.max(highest, lowest) / 2 / unit);
  const scale = 10 ** Math.floor(Math.log10(units));
  const round = TICK_STEPS.map((step) => step * scale).find(
    (step) => step >= units && Number.isInteger(step),
  );
  const step = (round ?? Math.ceil(units)) * unit;
  const under = lowest === 0 ? 0 : Math.ceil(lowest / step);
  const over = lowest === 0 ? 2 : Math.ceil(highest / step);
  return {
    min: -under * step,
    max: over * step,
    ticks: Array.from(
      { length: under + over + 1 },
      (_, index) => (index - under) * step,
    ),
  };
}

function totalText(
  column: UsageChartColumn,
  weekly: boolean,
  formatValue: (value: number) => string,
): string {
  const label = barLabel(column.day, weekly);
  return column.segments.length === 0
    ? `${label}: no data`
    : `${label}: ${formatValue(column.total)}`;
}

/** The series a bar holds something of, in stacking order. */
function heldSegments(column: UsageChartColumn, scale: UsageSeriesScale) {
  return scale.order.flatMap((key) => {
    const segment = column.segments.find((entry) => entry.seriesKey === key);
    return segment === undefined || segment.value === 0 ? [] : [segment];
  });
}

function barText(
  column: UsageChartColumn,
  scale: UsageSeriesScale,
  weekly: boolean,
  formatValue: (value: number) => string,
): string {
  const total = totalText(column, weekly, formatValue);
  if (scale.order.length < 2) return total;
  return [
    total,
    ...heldSegments(column, scale).map(
      (segment) =>
        `${scale.labelFor(segment.seriesKey)} ${formatValue(segment.value)}`,
    ),
  ].join(", ");
}

/**
 * The colours by name with their values. The period's row keeps its place
 * under the picked day's, so a pick never moves what is below.
 */
function Legend({
  scale,
  weekly,
  formatValue,
  totals,
  picked,
  hidden,
  onToggle,
}: {
  scale: UsageSeriesScale;
  weekly: boolean;
  formatValue: (value: number) => string;
  totals: ReadonlyMap<string, number> | null;
  picked: UsageChartColumn | null;
  hidden: ReadonlySet<string>;
  onToggle: ((key: string) => void) | null;
}) {
  const { colors } = useAppearance();
  const named = scale.order.length > 1 || onToggle !== null;
  return (
    <View style={styles.legend}>
      <View
        style={[styles.entries, picked !== null && styles.invisible]}
        accessibilityElementsHidden={picked !== null}
        pointerEvents={picked === null ? "auto" : "none"}
      >
        {named &&
          scale.order.map((key) => (
            <LegendEntry
              key={key}
              color={scale.colorVar(key)}
              label={scale.labelFor(key)}
              value={totals === null ? null : formatValue(totals.get(key) ?? 0)}
              off={hidden.has(key)}
              onToggle={onToggle === null ? null : () => onToggle(key)}
            />
          ))}
      </View>
      {picked !== null && (
        <View
          pointerEvents="none"
          style={[
            styles.entries,
            named && styles.over,
            { backgroundColor: colors.row },
          ]}
        >
          <AppText kind="caption" weight="600" style={styles.number}>
            {totalText(picked, weekly, formatValue)}
          </AppText>
          {named &&
            heldSegments(picked, scale).map((segment) => (
              <LegendEntry
                key={segment.seriesKey}
                color={scale.colorVar(segment.seriesKey)}
                label={scale.labelFor(segment.seriesKey)}
                value={formatValue(segment.value)}
                off={false}
                onToggle={null}
              />
            ))}
        </View>
      )}
    </View>
  );
}

function LegendEntry({
  color,
  label,
  value,
  off,
  onToggle,
}: {
  color: string;
  label: string;
  value: string | null;
  off: boolean;
  onToggle: (() => void) | null;
}) {
  const colorOf = useSeriesColor();
  const words = (
    <>
      <View style={[styles.swatch, { backgroundColor: colorOf(color) }]} />
      <AppText kind="caption" tone="muted" style={styles.number}>
        {value === null ? label : `${label} ${value}`}
      </AppText>
    </>
  );
  return onToggle === null ? (
    <View style={styles.entry}>{words}</View>
  ) : (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: !off }}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={() => {
        haptic("selection");
        onToggle();
      }}
      style={[styles.entry, off && styles.off]}
    >
      {words}
    </Pressable>
  );
}

/** The same bars as a table, newest first. */
function ChartTable({
  columns,
  scale,
  weekly,
  formatValue,
  hidden,
}: Pick<BarChartProps, "columns" | "scale" | "weekly" | "formatValue"> & {
  hidden: ReadonlySet<string>;
}) {
  const shown = scale.order.filter((key) => !hidden.has(key));
  const heads = [weekly ? "Week" : "Day", ...shown.map(scale.labelFor)];
  const rows = [...columns].reverse().map((column) => ({
    key: column.day,
    cells: [
      barLabel(column.day, weekly),
      ...shown.map((key) => {
        const segment = column.segments.find(
          (entry) => entry.seriesKey === key,
        );
        return segment === undefined ? "No data" : formatValue(segment.value);
      }),
    ].map((value, index) => ({ column: heads[index], value })),
  }));
  return <RowsTable columns={heads} rows={rows} empty="No data" />;
}

const styles = StyleSheet.create({
  chart: { gap: 8 },
  svg: { position: "absolute", left: 0, top: 0 },
  picked: { position: "absolute", top: 0, bottom: 0, borderRadius: 6 },
  tick: {
    position: "absolute",
    left: 0,
    fontVariant: ["tabular-nums"],
  },
  day: { position: "absolute", width: DAY_WIDTH, textAlign: "center" },
  firstDay: { textAlign: "left" },
  legend: { minHeight: 18 },
  entries: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
  },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
  invisible: { opacity: 0 },
  entry: { flexDirection: "row", alignItems: "center", gap: 5 },
  swatch: { width: 8, height: 8, borderRadius: 4 },
  off: { opacity: 0.4 },
  number: { fontVariant: ["tabular-nums"] },
});
