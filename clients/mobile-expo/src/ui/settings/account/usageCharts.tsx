import { memo, useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";
import Svg, { Rect } from "react-native-svg";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import {
  formatDayLabel,
  formatMetricValue,
} from "@/lib/usage-analytics/format-metric-value";
import type {
  UsageActivityCalendar,
  UsageActivityCell,
} from "@/lib/usage-analytics/usage-activity";
import {
  applyUsageSeriesVisibility,
  type UsageChartColumn,
  type UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";
import type { UsageHarnessSplitRow } from "@/lib/usage-analytics/usage-harness-split";
import type { UsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import type { UsageStatTiles } from "@/lib/usage-analytics/usage-stat-tiles";
import { useAppearance } from "../../appearance";
import { seriesColor } from "./usageColors";

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const plain = new Intl.NumberFormat("en-US");

export function useSeriesColor(scale: UsageSeriesScale) {
  const { colors, dark } = useAppearance();
  return (key: string) => seriesColor(scale.colorVar(key), dark, colors.muted);
}

/** A labelled bar per harness, with its share, cost and tokens. */
export function HarnessSplit({
  rows,
  scale,
}: {
  rows: readonly UsageHarnessSplitRow[];
  scale: UsageSeriesScale;
}) {
  const color = useSeriesColor(scale);
  return (
    <>
      {rows.map((row) => (
        <ShareRow
          key={row.harnessId}
          label={scale.labelFor(row.harnessId)}
          color={color(row.harnessId)}
          share={row.shareOfCost}
          costUsd={row.costUsd}
          tokens={row.tokens}
        />
      ))}
    </>
  );
}

export function ShareRow({
  label,
  color,
  share,
  costUsd,
  tokens,
}: {
  label: string;
  color: string;
  share: number;
  costUsd: number;
  tokens: number;
}) {
  const { colors } = useAppearance();
  const percent = `${(share * 100).toFixed(1)}%`;
  return (
    <View
      accessible
      accessibilityLabel={`${label}, ${percent} of cost, ${formatUsd(costUsd)}, ${plain.format(tokens)} tokens`}
      style={{ paddingHorizontal: 16, paddingVertical: 11, gap: 7 }}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: colors.text, fontSize: 15 }}
        >
          {label}
        </Text>
        <Text
          style={{
            color: colors.muted,
            fontSize: 13,
            fontVariant: ["tabular-nums"],
          }}
        >
          {`${percent} · ${compact.format(tokens)}`}
        </Text>
        <Text
          style={{
            color: colors.text,
            fontSize: 15,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {formatUsd(costUsd)}
        </Text>
      </View>
      <View
        style={{
          height: 6,
          borderRadius: 3,
          overflow: "hidden",
          backgroundColor: colors.fill,
        }}
      >
        <View
          style={{
            height: 6,
            borderRadius: 3,
            width: `${Math.min(100, share * 100)}%`,
            backgroundColor: color,
          }}
        />
      </View>
    </View>
  );
}

export function StatTiles({ tiles }: { tiles: UsageStatTiles }) {
  const { colors } = useAppearance();
  const { processedTokens, cachedInput, uncachedInput, output, cacheSavings } =
    tiles;
  const entries = [
    {
      label: "Processed tokens",
      value: compact.format(processedTokens.totalTokens),
      detail:
        processedTokens.perActiveDay === null
          ? null
          : `${compact.format(processedTokens.perActiveDay)} / active day`,
    },
    {
      label: "Cached input",
      value: compact.format(cachedInput.cacheReadInputTokens),
      detail:
        cachedInput.percentOfObservedInput === null
          ? null
          : `${cachedInput.percentOfObservedInput.toFixed(0)}% of observed input`,
    },
    {
      label: "Uncached input",
      value: compact.format(uncachedInput.uncachedInputTokens),
      detail:
        uncachedInput.cacheCreationTokens > 0
          ? `+ ${plain.format(uncachedInput.cacheCreationTokens)} cache writes`
          : null,
    },
    {
      label: "Output",
      value: compact.format(output.outputTokens),
      detail:
        output.reasoningTokens === null
          ? null
          : `includes ${plain.format(output.reasoningTokens)} reasoning`,
    },
    {
      label: "Cache savings",
      value: formatUsd(cacheSavings.knownCacheSavingsUsd),
      detail:
        cacheSavings.knownCacheSavingsUsd > 0
          ? "estimated at published rates"
          : null,
    },
  ];
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
      {entries.map((entry) => (
        <View
          key={entry.label}
          accessible
          style={{
            flexGrow: 1,
            flexBasis: "45%",
            gap: 2,
            padding: 14,
            borderRadius: 18,
            borderCurve: "continuous",
            backgroundColor: colors.card,
          }}
        >
          <Text style={{ color: colors.muted, fontSize: 13 }}>
            {entry.label}
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              color: colors.text,
              fontSize: 20,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {entry.value}
          </Text>
          {entry.detail !== null && (
            <Text style={{ color: colors.muted, fontSize: 12 }}>
              {entry.detail}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

const chartHeight = 150;
const inset = 16;

/**
 * Stacked bars by day. Tap a day for its figures and a series to hide it. A
 * `still` chart fits that width and answers no taps.
 */
export function DailyChart({
  columns,
  scale,
  metric,
  hidden,
  onHide,
  still,
}: {
  columns: readonly UsageChartColumn[];
  scale: UsageSeriesScale;
  metric: UsageMetric;
  hidden: ReadonlySet<string>;
  onHide: (hidden: ReadonlySet<string>) => void;
  still: number | null;
}) {
  const { colors } = useAppearance();
  const color = useSeriesColor(scale);
  const [measured, setWidth] = useState(0);
  const width = still === null ? measured : still - inset * 2;
  const [picked, setPicked] = useState<string | null>(null);
  const shown = useMemo(
    () => applyUsageSeriesVisibility(columns, hidden),
    [columns, hidden],
  );
  const top = Math.max(...shown.map((column) => column.total), 0);
  const slot = shown.length > 0 ? width / shown.length : 0;
  const bar = Math.max(1, slot * 0.72);
  const day = shown.find((column) => column.day === picked) ?? null;
  return (
    <View style={{ padding: inset, gap: 12 }}>
      {still === null && (
        <Text
          accessibilityLiveRegion="polite"
          style={{
            color: colors.muted,
            fontSize: 13,
            fontVariant: ["tabular-nums"],
          }}
        >
          {day === null
            ? "Tap a day for its total"
            : `${formatDayLabel(day.day)} · ${formatMetricValue(day.total, metric)}`}
        </Text>
      )}
      <Pressable
        accessibilityRole="image"
        accessibilityLabel={shown
          .filter((column) => column.total > 0)
          .map(
            (column) =>
              `${formatDayLabel(column.day)} ${formatMetricValue(column.total, metric)}`,
          )
          .join(", ")}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onPress={(event) => {
          if (slot === 0) return;
          const column = shown[Math.floor(event.nativeEvent.locationX / slot)];
          setPicked((held) =>
            column === undefined || held === column.day ? null : column.day,
          );
        }}
        style={{ height: chartHeight }}
      >
        <Svg width={width} height={chartHeight} pointerEvents="none">
          {shown.flatMap((column, index) => {
            let y = chartHeight;
            return column.segments
              .filter((segment) => segment.value > 0)
              .map((segment) => {
                const height = (segment.value / top) * (chartHeight - 4);
                y -= height;
                return (
                  <Rect
                    key={`${column.day}/${segment.seriesKey}`}
                    x={index * slot + (slot - bar) / 2}
                    y={y}
                    width={bar}
                    height={Math.max(0.5, height)}
                    rx={Math.min(2, bar / 3)}
                    opacity={picked === null || picked === column.day ? 1 : 0.4}
                    fill={color(segment.seriesKey)}
                  />
                );
              });
          })}
        </Svg>
      </Pressable>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        {[columns[0], columns.at(-1)].map(
          (column, index) =>
            column && (
              <Text key={index} style={{ color: colors.muted, fontSize: 12 }}>
                {formatDayLabel(column.day)}
              </Text>
            ),
        )}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {scale.order.map((key) => {
          const off = hidden.has(key);
          return (
            <Pressable
              key={key}
              accessibilityRole="switch"
              accessibilityState={{ checked: !off }}
              accessibilityLabel={scale.labelFor(key)}
              hitSlop={6}
              onPress={() => {
                const next = new Set(hidden);
                if (!next.delete(key)) next.add(key);
                onHide(next);
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                opacity: off ? 0.4 : 1,
                paddingVertical: 4,
              }}
            >
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 5,
                  backgroundColor: color(key),
                }}
              />
              <Text style={{ color: colors.text, fontSize: 13 }}>
                {scale.labelFor(key)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const heat = {
  light: ["#b7d3f6", "#6da7ec", "#2a78d6", "#104281"],
  dark: ["#104281", "#256abf", "#5598e7", "#86b6ef"],
} as const;
const dayStep = 15;

function dayValue(cell: UsageActivityCell, metric: UsageMetric): string {
  if (cell.value > 0) return formatMetricValue(cell.value, metric);
  if (cell.factCount === 0) return "No usage";
  return `${cell.factCount} ${cell.factCount === 1 ? "turn" : "turns"} · not counted`;
}

/**
 * A year of days, newest first in view, and how steady the work was. A `still`
 * one shrinks the whole year to that width.
 */
export const Activity = memo(function Activity({
  calendar,
  metric,
  still,
}: {
  calendar: UsageActivityCalendar;
  metric: UsageMetric;
  still: number | null;
}) {
  const { colors, dark } = useAppearance();
  const [picked, setPicked] = useState<UsageActivityCell | null>(null);
  const scroller = useRef<ScrollViewInstance>(null);
  const opened = useRef(false);
  const { weeks, monthLabels, stats } = calendar;
  const ramp = [colors.fill, ...(dark ? heat.dark : heat.light)];
  const cellStep =
    still === null || weeks.length === 0
      ? dayStep
      : Math.min(dayStep, (still - inset * 2) / weeks.length);
  const cellSize = cellStep * 0.8;
  const width = weeks.length * cellStep;
  return (
    <View style={{ padding: inset, gap: 14 }}>
      {still === null && (
        <Text style={{ color: colors.muted, fontSize: 13 }}>
          {picked === null
            ? "Tap a day for its total"
            : `${formatDayLabel(picked.day)}, ${picked.day.slice(0, 4)} · ${dayValue(picked, metric)}`}
        </Text>
      )}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        ref={scroller}
        // It opens at the newest weeks, on the right.
        onContentSizeChange={() => {
          if (opened.current) return;
          opened.current = true;
          scroller.current?.scrollToEnd({ animated: false });
        }}
      >
        <View>
          <View style={{ height: 16 }}>
            {monthLabels.map((month) => (
              <Text
                key={`${month.weekIndex}/${month.label}`}
                style={{
                  position: "absolute",
                  left: month.weekIndex * cellStep,
                  color: colors.muted,
                  fontSize: 11,
                }}
              >
                {month.label}
              </Text>
            ))}
          </View>
          <Pressable
            accessibilityRole="image"
            accessibilityLabel={`Daily usage. Most active month ${stats.mostActiveMonth ?? "none"}. Longest streak ${stats.longestStreakDays} days.`}
            onPress={({ nativeEvent }) =>
              setPicked(
                weeks[Math.floor(nativeEvent.locationX / cellStep)]?.cells[
                  Math.floor(nativeEvent.locationY / cellStep)
                ] ?? null,
              )
            }
          >
            <Svg width={width} height={cellStep * 7} pointerEvents="none">
              {weeks.flatMap((week, column) =>
                week.cells.map(
                  (cell, row) =>
                    cell !== null && (
                      <Rect
                        key={cell.day}
                        x={column * cellStep}
                        y={row * cellStep}
                        width={cellSize}
                        height={cellSize}
                        rx={cellStep / 5}
                        fill={ramp[cell.level]}
                        stroke={
                          picked?.day === cell.day ? colors.text : undefined
                        }
                      />
                    ),
                ),
              )}
            </Svg>
          </Pressable>
        </View>
      </ScrollView>
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 12 }}>
        {[
          ["Most active month", stats.mostActiveMonth ?? "—"],
          ["Most active day", stats.mostActiveDay ?? "—"],
          ["Longest streak", `${stats.longestStreakDays}d`],
          ["Current streak", `${stats.currentStreakDays}d`],
        ].map(([label, value]) => (
          <View key={label} accessible style={{ width: "50%", gap: 2 }}>
            <Text style={{ color: colors.muted, fontSize: 12 }}>{label}</Text>
            <Text style={{ color: colors.text, fontSize: 15 }}>{value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
});
