import {
  languageFor,
  requestHighlight,
  type Line,
  type Span,
} from "../../chat/markdown/highlight";
import { memo, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";
import {
  colorSpans,
  displayText,
  gutterWidth,
  lineHeightOf,
  LineList,
  LineNumber,
  MONO,
  Pinned,
  SpanText,
  tapProps,
  type LineTap,
} from "../files/CodeView";
import type { Match } from "../files/find";
import type { Find } from "../files/FindBar";
import { useCodeSize, useDiffPreferences } from "../files/preferences";
import { diffSides, isHunk, type DiffLine, type HunkLine } from "./lines";

const tints = {
  light: { add: "#e4f5e7", delete: "#fce9e7", gap: "#eef3fb" },
  dark: { add: "#12291a", delete: "#33191a", gap: "#18202c" },
};

/** Colours both sides of a diff, then gives each row its own line. */
export function highlightDiff(
  rows: readonly DiffLine[],
  path: string,
  ready: (spans: readonly (readonly Span[] | undefined)[]) => void,
): () => void {
  const language = languageFor(path);
  if (language === null) return () => undefined;
  const sides = diffSides(rows);
  const done: {
    before: readonly Line[] | null;
    after: readonly Line[] | null;
  } = { before: sides.before ? null : [], after: null };
  function finish() {
    const { before, after } = done;
    if (before === null || after === null) return;
    ready(
      sides.rows.map((row) =>
        row.side === "before" ? before[row.line] : after[row.line],
      ),
    );
  }
  const cancels = [
    requestHighlight(sides.after, language, (lines) => {
      done.after = lines;
      finish();
    }),
    ...(sides.before
      ? [
          requestHighlight(sides.before, language, (lines) => {
            done.before = lines;
            finish();
          }),
        ]
      : []),
  ];
  return () => {
    for (const cancel of cancels) cancel();
  };
}

export function useDiffHighlight(rows: readonly DiffLine[], path: string) {
  const [done, setDone] = useState<{
    rows: readonly DiffLine[];
    spans: readonly (readonly Span[] | undefined)[];
  } | null>(null);
  useEffect(
    () => highlightDiff(rows, path, (spans) => setDone({ rows, spans })),
    [rows, path],
  );
  return done?.rows === rows ? done.spans : null;
}

/** What a find in the diff searches of a row. */
export function rowText(row: DiffLine): string {
  return row.kind === "hunk" || row.kind === "note"
    ? ""
    : displayText(row.text);
}
export function longestLine(texts: readonly string[]) {
  return texts.reduce((most, text) => Math.max(most, text.length), 0);
}
export function lastNumber(rows: readonly DiffLine[]) {
  const last = rows.findLast((row) => row.kind !== "note" && !isHunk(row));
  return Math.max(last?.after ?? 0, last?.before ?? 0);
}

/** One line of a diff, or the unchanged lines between two hunks. */
export const DiffRow = memo(function DiffRow({
  row,
  spans,
  gutter,
  size,
  wrap,
  numbers,
  matches,
  current,
  onOpenGap,
  onLine,
}: {
  row: DiffLine;
  spans: readonly Span[] | undefined;
  gutter: number;
  size: number;
  wrap: boolean;
  numbers: boolean;
  matches: readonly Match[] | undefined;
  current: Match | null;
  /** Null where the unchanged lines can't be fetched. */
  onOpenGap: ((gap: HunkLine) => void) | null;
  /** Told of a tap on a line the file still has, by its number there. */
  onLine: LineTap | null;
}) {
  const { colors, dark } = useAppearance();
  const [preferences] = useDiffPreferences();
  const { backgrounds, indicatorStyle } = preferences;
  const tint = dark ? tints.dark : tints.light;
  if (isHunk(row)) {
    const label = `${row.hidden} unmodified ${row.hidden === 1 ? "line" : "lines"}`;
    return (
      <Pressable
        accessibilityRole={onOpenGap ? "button" : "text"}
        accessibilityLabel={onOpenGap ? `Show ${label}` : label}
        disabled={!onOpenGap}
        onPress={() => onOpenGap?.(row)}
        style={{ backgroundColor: tint.gap }}
      >
        <Pinned style={styles.gap}>
          {onOpenGap && (
            <Symbol name="arrow.up.and.down" size={12} color={colors.muted} />
          )}
          <AppText kind="caption" tone="muted" numberOfLines={1}>
            {row.text ? `${label} · ${row.text}` : label}
          </AppText>
        </Pinned>
      </Pressable>
    );
  }
  const changed = row.kind === "add" || row.kind === "delete";
  const accent = row.kind === "add" ? colors.success : colors.danger;
  const background =
    changed && backgrounds
      ? row.kind === "add"
        ? tint.add
        : tint.delete
      : colors.background;
  const { after } = row;
  const classic = indicatorStyle === "classic";
  const edge =
    (indicatorStyle === "bars" ? BAR : 0) +
    (numbers ? gutter : 0) +
    (classic ? SIGN : numbers ? 0 : SPACE);
  return (
    <View
      {...tapProps(
        onLine === null || after === null
          ? null
          : (column) => onLine(after, column),
        edge,
        size,
        wrap,
      )}
      accessible={row.kind !== "note"}
      accessibilityLabel={
        changed
          ? `${row.kind === "add" ? "Added" : "Deleted"}: ${row.text}`
          : row.text
      }
      style={[styles.line, { backgroundColor: background }]}
    >
      <Pinned style={[styles.edge, { backgroundColor: background }]}>
        {indicatorStyle === "bars" && (
          <View style={[styles.bar, changed && { backgroundColor: accent }]} />
        )}
        {numbers && (
          <LineNumber
            value={row.after ?? row.before}
            width={gutter}
            size={size}
          />
        )}
        {classic && (
          <Text
            allowFontScaling={false}
            style={[
              styles.sign,
              { color: accent, fontSize: size, lineHeight: lineHeightOf(size) },
            ]}
          >
            {row.kind === "add" ? "+" : row.kind === "delete" ? "-" : " "}
          </Text>
        )}
        {!numbers && !classic && <View style={styles.space} />}
      </Pinned>
      <SpanText
        spans={colorSpans(spans, row.text, dark)}
        matches={matches}
        current={current}
        size={size}
        color={row.kind === "note" ? colors.muted : colors.text}
        wrap={wrap}
      />
    </View>
  );
});

/** A whole diff, one row per line. */
export function DiffList({
  rows,
  path,
  find,
  header,
  onOpenGap,
  onLine,
  onRefresh,
}: {
  rows: readonly DiffLine[];
  path: string;
  find: Find;
  header: ReactElement | null;
  onOpenGap: ((gap: HunkLine) => void) | null;
  onLine: LineTap | null;
  onRefresh: (() => void) | null;
}) {
  const size = useCodeSize();
  const [preferences] = useDiffPreferences();
  const spans = useDiffHighlight(rows, path);
  const columns = useMemo(() => longestLine(rows.map(rowText)), [rows]);
  const gutter = gutterWidth(lastNumber(rows), size);
  const { current } = find;
  const focus = useMemo(
    () => current && { row: current.line, column: current.start },
    [current],
  );
  return (
    <LineList
      data={rows}
      keyOf={(_row, index) => String(index)}
      columns={columns}
      gutter={gutter}
      wrap={preferences.wordWrap}
      header={header}
      empty={null}
      sticky={undefined}
      uniform={false}
      focus={focus}
      onRefresh={onRefresh}
      onShown={null}
      extraData={[spans, size, find.byLine, current, onOpenGap, onLine]}
      renderItem={({ item, index }) => (
        <DiffRow
          row={item}
          spans={spans?.[index]}
          gutter={gutter}
          size={size}
          wrap={preferences.wordWrap}
          numbers={preferences.lineNumbers}
          matches={find.byLine.get(index)}
          current={current?.line === index ? current : null}
          onOpenGap={onOpenGap}
          onLine={onLine}
        />
      )}
    />
  );
}

const BAR = 4;
const SIGN = 18;
const SPACE = 10;
const styles = StyleSheet.create({
  line: { flexDirection: "row", paddingRight: 12 },
  edge: { flexDirection: "row" },
  bar: { width: BAR },
  sign: { fontFamily: MONO, width: SIGN, textAlign: "center" },
  space: { width: SPACE },
  gap: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    paddingHorizontal: 12,
  },
});
