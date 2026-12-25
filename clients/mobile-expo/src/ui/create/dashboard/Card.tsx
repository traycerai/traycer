import { createContext, use, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { PreviewMark } from "@/lib/factory-dashboard/dashboard-preview";
import { NO_FIGURE } from "@/lib/factory-dashboard/factory-metric-value";
import type {
  FactoryBarRow,
  FactoryTableRow,
} from "@/lib/factory-dashboard/factory-work-figures";
import { useAppearance } from "../../appearance";
import {
  AppText,
  haptic,
  IconButton,
  MenuButton,
  Symbol,
  type MenuItem,
} from "../../parts";
import { useSeriesColor } from "./colors";
import { useInPicture } from "./image";

/** What a chart's own menu holds before and after "View as table". */
export interface ChartItems {
  readonly lead: readonly MenuItem[];
  readonly tail: readonly MenuItem[];
}

/** What a person can do to the charts of the open tab, and what waits on them. */
export interface ChartEditing {
  readonly itemsFor: (widgetId: string) => ChartItems;
  readonly marks: ReadonlyMap<string, PreviewMark>;
  /** While a chart is being picked, a tap on one picks it. */
  readonly picking: {
    readonly widgetId: string | null;
    readonly onPick: (widgetId: string, title: string) => void;
  } | null;
}

const NO_ITEMS: ChartItems = { lead: [], tail: [] };

const ChartEditingContext = createContext<ChartEditing | null>(null);
export const ChartEditingProvider = ChartEditingContext;

/** Whether the chart is read as a table, for this visit. */
const AsTableContext = createContext(false);

export function useAsTable(): boolean {
  return use(AsTableContext);
}

/** A framed widget: its title, what it draws, and the notes its figures carry. */
export function Card({
  widgetId,
  title,
  heading,
  controls,
  draws,
  notes,
  children,
}: {
  widgetId: string;
  title: string;
  /** A heading that is more than the title's words, or null. */
  heading: ReactNode;
  controls: ReactNode;
  /** `bars` can also be read as a table. */
  draws: "bars" | "other";
  notes: readonly string[];
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const editing = use(ChartEditingContext);
  const [asTable, setAsTable] = useState(false);
  const mark = editing?.marks.get(widgetId);
  const picking = editing?.picking ?? null;
  const picked = picking?.widgetId === widgetId;
  const inPicture = useInPicture();
  const own = editing?.itemsFor(widgetId) ?? NO_ITEMS;
  const items: readonly MenuItem[] = [
    ...own.lead,
    ...(draws === "bars"
      ? [
          {
            title: asTable ? "View as chart" : "View as table",
            symbol: asTable
              ? ("chart.bar.xaxis" as const)
              : ("tablecells" as const),
            onPress: () => setAsTable(!asTable),
          },
        ]
      : []),
    ...own.tail,
  ];
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.row, borderColor: "transparent" },
        mark === "new" && { borderColor: colors.text },
        mark === "hidden" && styles.dim,
        picked && { borderColor: colors.accent },
      ]}
    >
      <View style={styles.head}>
        <View style={styles.heading}>
          {heading ?? (
            <AppText
              kind="subhead"
              weight="600"
              numberOfLines={2}
              accessibilityRole="header"
            >
              {title}
            </AppText>
          )}
          {mark !== undefined && (
            <AppText kind="caption" tone="accent" weight="600">
              Preview: {mark}
            </AppText>
          )}
        </View>
        {controls}
        {items.length > 0 && !inPicture && (
          <MenuButton items={items} style={styles.menu}>
            <IconButton
              symbol="ellipsis"
              label={`Menu of ${title}`}
              tone="muted"
              size={16}
              onPress={null}
            />
          </MenuButton>
        )}
      </View>
      <AsTableContext value={asTable}>{children}</AsTableContext>
      {notes.map((note) => (
        <AppText key={note} kind="caption" tone="muted">
          {note}
        </AppText>
      ))}
      {picking !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Change ${title}`}
          accessibilityState={{ selected: picked }}
          onPress={() => {
            haptic("selection");
            picking.onPick(widgetId, title);
          }}
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

/** A grey block as tall as what it stands for. */
export function Ghost({ height }: { height: number }) {
  const { colors } = useAppearance();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={[styles.ghost, { height, backgroundColor: colors.fill }]}
    />
  );
}

/** One widget whose figures did not arrive, while the rest of its tab stays. */
export function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={styles.failed}>
      <AppText kind="subhead" weight="600">
        This chart did not load
      </AppText>
      <Link label="Try again" onPress={onRetry} />
    </View>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return (
    <AppText kind="subhead" tone="muted">
      {children}
    </AppText>
  );
}

/** Words that open something, with room around them for a finger. */
export function Link({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.dim}
    >
      <AppText kind="subhead" tone="accent">
        {label}
      </AppText>
    </Pressable>
  );
}

export function StatBody({
  value,
  more,
  details,
  onOpen,
}: {
  value: string;
  /** What the figure is made of, shown when it is pressed. */
  more: string | null;
  /** What the figure covers, a line each. */
  details: readonly string[];
  /** Opens what the figure counts. */
  onOpen: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const [explained, setExplained] = useState(false);
  const press =
    onOpen ?? (more === null ? null : () => setExplained(!explained));
  const figure = (
    <View style={styles.figure}>
      <AppText
        kind="title"
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.6}
        style={styles.number}
      >
        {value}
      </AppText>
      {press !== null && (
        <Symbol
          name={onOpen === null ? "info.circle" : "chevron.right"}
          size={12}
          weight="semibold"
          color={colors.muted}
        />
      )}
    </View>
  );
  return (
    <View style={styles.stat}>
      {press === null ? (
        figure
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={value}
          accessibilityState={
            onOpen === null ? { expanded: explained } : undefined
          }
          hitSlop={{ top: 8, bottom: 8 }}
          onPress={press}
          style={({ pressed }) => pressed && styles.dim}
        >
          {figure}
        </Pressable>
      )}
      {details.map((detail) => (
        <AppText key={detail} kind="caption" tone="muted">
          {detail}
        </AppText>
      ))}
      {explained && more !== null && (
        <AppText kind="caption" tone="muted">
          {more}
        </AppText>
      )}
    </View>
  );
}

/** In place of a figure or chart that a work label cannot narrow. */
export function NotByLabel() {
  return (
    <StatBody
      value={NO_FIGURE}
      more={null}
      details={["Not available by label"]}
      onOpen={null}
    />
  );
}

/** Horizontal bars, one row per group. */
export function BarRows({
  rows,
  empty,
}: {
  rows: readonly FactoryBarRow[];
  empty: string;
}) {
  const { colors } = useAppearance();
  const color = useSeriesColor();
  if (rows.length === 0) return <Muted>{empty}</Muted>;
  const longest = Math.max(0, ...rows.map((row) => row.magnitude));
  return (
    <View style={styles.bars}>
      {rows.map((row) => (
        <View
          key={row.key}
          accessible
          accessibilityLabel={`${row.label}, ${row.value}`}
          style={styles.barRow}
        >
          <View style={styles.barWords}>
            <AppText kind="subhead" numberOfLines={1} style={styles.grow}>
              {row.label}
            </AppText>
            <AppText kind="subhead" weight="500" style={styles.number}>
              {row.value}
            </AppText>
          </View>
          <View style={[styles.track, { backgroundColor: colors.fill }]}>
            <View
              style={{
                height: "100%",
                borderRadius: 3,
                width: `${longest === 0 ? 0 : (row.magnitude / longest) * 100}%`,
                backgroundColor: color(
                  row.secondary
                    ? "var(--usage-series-2)"
                    : "var(--usage-series-1)",
                ),
              }}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Drawn whole: a table of a card has at most a few dozen rows. */
export function RowsTable({
  columns,
  rows,
  empty,
}: {
  columns: readonly string[];
  rows: readonly FactoryTableRow[];
  empty: string;
}) {
  const { colors } = useAppearance();
  const [all, setAll] = useState(false);
  if (rows.length === 0) return <Muted>{empty}</Muted>;
  const shown = all ? rows : rows.slice(0, ROWS_AT_FIRST);
  // More columns than a phone is wide for scroll sideways, each at a width of
  // its own.
  const wide = columns.length > COLUMNS_THAT_FIT;
  const cell = wide ? styles.wideCell : styles.cell;
  const table = (
    <View>
      <View style={styles.tableRow}>
        {columns.map((column, index) => (
          <AppText
            key={column}
            kind="caption"
            tone="muted"
            style={[cell, index > 0 && styles.right]}
          >
            {column}
          </AppText>
        ))}
      </View>
      {shown.map((row) => (
        <View
          key={row.key}
          accessible
          accessibilityLabel={row.cells
            .map((entry) => `${entry.column} ${entry.value}`)
            .join(", ")}
          style={[
            styles.tableRow,
            {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderColor: colors.border,
            },
          ]}
        >
          {row.cells.map((entry, index) => (
            <AppText
              key={entry.column}
              kind="subhead"
              style={[cell, styles.number, index > 0 && styles.right]}
            >
              {entry.value}
            </AppText>
          ))}
        </View>
      ))}
    </View>
  );
  return (
    <View>
      {wide ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {table}
        </ScrollView>
      ) : (
        table
      )}
      {shown.length < rows.length && (
        <View style={styles.tableMore}>
          <Link
            label={`Show all ${String(rows.length)}`}
            onPress={() => setAll(true)}
          />
        </View>
      )}
    </View>
  );
}

const ROWS_AT_FIRST = 14;
const COLUMNS_THAT_FIT = 3;

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderCurve: "continuous",
    borderWidth: 1.5,
    padding: 14,
    gap: 8,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  heading: { flex: 1, gap: 2 },
  menu: { marginTop: -12, marginRight: -12, marginBottom: -12 },
  dim: { opacity: 0.55 },
  ghost: { borderRadius: 10, opacity: 0.7 },
  failed: { alignItems: "flex-start", gap: 6, paddingVertical: 8 },
  figure: { flexDirection: "row", alignItems: "center", gap: 4 },
  stat: { gap: 3 },
  number: { fontVariant: ["tabular-nums"], flexShrink: 1 },
  bars: { gap: 12 },
  barRow: { gap: 5 },
  barWords: { flexDirection: "row", gap: 12 },
  grow: { flex: 1 },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  tableRow: { flexDirection: "row", paddingVertical: 7, gap: 10 },
  tableMore: { paddingTop: 8, alignItems: "flex-start" },
  cell: { flex: 1 },
  wideCell: { width: 92 },
  right: { textAlign: "right" },
});
