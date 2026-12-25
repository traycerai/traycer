import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { ProviderMark } from "../../chat/pickers/ProviderMark";
import type { MenuItem } from "../bar";
import { AppText, Symbol } from "../controls";
import { ContextMenu } from "../menu";
import { type SwipeAction, swipeAccessibility, SwipeRow } from "../rows";
import type { Line } from "./model";

export interface Act {
  press(key: string): void;
  fold(key: string): void;
  end(key: string): void;
}
interface Props {
  line: Line;
  /** How large the person's text is, 1 being the usual size. */
  scale: number;
  selecting: boolean;
  selected: boolean;
  /** Whether rows offer Stop and Kill at all. */
  endable: boolean;
  act: Act;
}

/** One agent, terminal, shell or process, and what it uses. */
export const LineRow = memo(function LineRow({
  line,
  scale,
  selecting,
  selected,
  endable,
  act,
}: Props) {
  const { colors } = useAppearance();
  const { key, title, subtitle, fold, process, target, place } = line;
  const foldable = fold === "open" || fold === "closed";
  const pressable = selecting ? target !== null : place !== null || foldable;
  const ending: (MenuItem & SwipeAction)[] =
    endable && target && !selecting
      ? [
          {
            title: target.kind === "kill" ? "Kill" : "Stop",
            symbol: target.kind === "kill" ? "xmark.octagon" : "stop.fill",
            destructive: target.kind === "kill",
            onPress: () => act.end(key),
          },
        ]
      : [];
  const menu: MenuItem[] = ending.length
    ? [
        ...(place
          ? [
              {
                title: "Open",
                symbol: "arrow.up.forward" as const,
                onPress: () => act.press(key),
              },
            ]
          : []),
        ...ending,
      ]
    : [];
  const actions = [
    ...(foldable && place && !selecting
      ? [
          {
            title: fold === "open" ? "Collapse" : "Expand",
            symbol: "chevron.down" as const,
            onPress: () => act.fold(key),
          },
        ]
      : []),
    ...ending,
  ];
  return (
    <SwipeRow trailing={ending}>
      <ContextMenu items={menu} title={process ? title : undefined}>
        <Pressable
          accessibilityRole={pressable ? "button" : "text"}
          accessibilityLabel={[
            title,
            subtitle,
            line.cpu && `CPU ${line.cpu}`,
            line.memory && `memory ${line.memory}`,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{
            selected: selecting && selected,
            expanded: foldable ? fold === "open" : undefined,
          }}
          {...swipeAccessibility(actions)}
          disabled={!pressable}
          onPress={() => act.press(key)}
          style={({ pressed }) => [
            styles.row,
            {
              paddingLeft: 8 + Math.min(line.depth, 5) * 14,
              backgroundColor:
                pressed || (selecting && selected)
                  ? colors.selected
                  : colors.sheet,
            },
          ]}
        >
          {selecting ? (
            <View style={styles.lead}>
              {target && (
                <Symbol
                  name={selected ? "checkmark.circle.fill" : "circle"}
                  size={19}
                  color={selected ? colors.accent : colors.muted}
                />
              )}
            </View>
          ) : foldable ? (
            <Pressable
              accessible={false}
              hitSlop={{ top: 10, bottom: 10, left: 8, right: 4 }}
              onPress={() => act.fold(key)}
              style={styles.lead}
            >
              <Symbol
                name={fold === "open" ? "chevron.down" : "chevron.right"}
                size={12}
                weight="semibold"
                color={colors.muted}
              />
            </Pressable>
          ) : (
            <View style={styles.lead}>
              {process && (
                <View
                  style={[styles.leaf, { backgroundColor: colors.muted }]}
                />
              )}
            </View>
          )}
          {line.provider ? (
            <ProviderMark id={line.provider} size={18} />
          ) : (
            line.symbol && (
              <Symbol name={line.symbol} size={15} color={colors.muted} />
            )
          )}
          <View style={styles.words}>
            <AppText
              kind={process ? "footnote" : "callout"}
              tone={process ? "muted" : "text"}
              numberOfLines={process ? 2 : 1}
            >
              {title}
            </AppText>
            {subtitle && (
              <AppText kind="footnote" tone="muted" numberOfLines={1}>
                {subtitle}
              </AppText>
            )}
            {scale > WIDEST && (
              <AppText kind="footnote" tone="muted">
                {[line.cpu, line.memory].filter(Boolean).join(" · ")}
              </AppText>
            )}
          </View>
          <Readings
            cpu={line.cpu}
            memory={line.memory}
            scale={scale}
            strong={false}
          />
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
}, same);

// A reading rebuilds every line, and most still say the same.
function same(before: Props, after: Props) {
  const { target, place, ...line } = before.line;
  const next = after.line;
  return (
    before.scale === after.scale &&
    before.selecting === after.selecting &&
    before.selected === after.selected &&
    before.endable === after.endable &&
    before.act === after.act &&
    target?.kind === next.target?.kind &&
    place?.kind === next.place?.kind &&
    Object.entries(line).every(
      ([name, value]) => Reflect.get(next, name) === value,
    )
  );
}

/** Past this text size the two columns no longer fit beside a name. */
const WIDEST = 1.4;

/** CPU and memory in two columns that line up down the list. */
export function Readings({
  cpu,
  memory,
  scale,
  strong,
}: {
  cpu: string | null;
  memory: string | null;
  scale: number;
  strong: boolean;
}) {
  if (scale > WIDEST && !strong) return null;
  const tone = strong ? "text" : "muted";
  const fit = Math.min(scale, WIDEST);
  return (
    <View style={styles.readings}>
      <AppText
        kind="footnote"
        tone={tone}
        maxFontSizeMultiplier={WIDEST}
        numberOfLines={1}
        style={[styles.number, { width: 46 * fit }]}
      >
        {cpu ?? ""}
      </AppText>
      <AppText
        kind="footnote"
        tone={tone}
        maxFontSizeMultiplier={WIDEST}
        numberOfLines={1}
        style={[styles.number, { width: 58 * fit }]}
      >
        {memory ?? ""}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingRight: 16,
    paddingVertical: 6,
  },
  lead: { width: 26, alignItems: "center", justifyContent: "center" },
  leaf: { width: 4, height: 4, borderRadius: 2, opacity: 0.5 },
  words: { flex: 1 },
  readings: { flexDirection: "row" },
  number: { textAlign: "right", fontVariant: ["tabular-nums"] },
});
