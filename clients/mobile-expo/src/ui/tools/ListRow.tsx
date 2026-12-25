import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useAppearance } from "../appearance";
import {
  AppText,
  ContextMenu,
  swipeAccessibility,
  Symbol,
  type SwipeAction,
} from "../parts";
import { PanelSwipeRow } from "./PanelSwipeRow";

/** One thing the task has open on a computer, in the task panel's lists. */
export function ListRow({
  symbol,
  title,
  detail,
  note,
  actions,
  off,
  busy,
  selected,
  onPress,
  children,
}: {
  symbol: SFSymbol;
  title: string;
  detail: string | null;
  /** Read after the row's words, for what only a mark shows. */
  note: string | null;
  /** On a swipe, a long press and to VoiceOver. */
  actions: readonly SwipeAction[];
  off: boolean;
  busy: boolean;
  selected: boolean;
  /** Null for a row that only says something. */
  onPress: (() => void) | null;
  /** Its mark, on the right. A busy row spins there instead. */
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <PanelSwipeRow trailing={actions}>
      <ContextMenu items={actions}>
        <Pressable
          accessibilityRole={onPress === null ? undefined : "button"}
          accessibilityLabel={[title, detail, note].filter(Boolean).join(", ")}
          accessibilityState={{ disabled: off, selected, busy }}
          {...swipeAccessibility(actions)}
          disabled={off || onPress === null}
          onPress={onPress ?? undefined}
          style={({ pressed }) => [
            styles.row,
            {
              backgroundColor:
                pressed || selected ? colors.selected : "transparent",
            },
            off && styles.off,
          ]}
        >
          <Symbol name={symbol} size={19} color={colors.muted} />
          <View style={styles.words}>
            <AppText kind="body" numberOfLines={1}>
              {title}
            </AppText>
            {detail !== null && (
              <AppText kind="footnote" tone="muted" numberOfLines={1}>
                {detail}
              </AppText>
            )}
          </View>
          {busy ? (
            <ActivityIndicator size="small" color={colors.muted} />
          ) : (
            children
          )}
        </Pressable>
      </ContextMenu>
    </PanelSwipeRow>
  );
}

const styles = StyleSheet.create({
  words: { flex: 1 },
  off: { opacity: 0.45 },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
});
