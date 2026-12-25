import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useAppearance } from "../../appearance";
import { AppText, haptic } from "../../parts";

export interface EditAction {
  title: string;
  onPress: () => void;
}
export interface MenuPlace {
  x: number;
  y: number;
}

const HEIGHT = 44;
const GAP = 14;

/** The edit callout of a text view, for the grid, which has none. */
export function EditMenu({
  at,
  actions,
  bounds,
  close,
}: {
  at: MenuPlace;
  actions: readonly EditAction[];
  bounds: { width: number; height: number };
  close: () => void;
}) {
  const { colors } = useAppearance();
  const [width, setWidth] = useState(0);
  const above = at.y - HEIGHT - GAP;
  return (
    <Animated.View
      entering={FadeIn.duration(120)}
      accessibilityRole="menu"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={[
        styles.menu,
        {
          backgroundColor: colors.row,
          borderColor: colors.border,
          left: Math.max(
            8,
            Math.min(at.x - width / 2, bounds.width - width - 8),
          ),
          top:
            above >= 8
              ? above
              : Math.min(at.y + GAP, bounds.height - HEIGHT - 8),
          opacity: width ? 1 : 0,
        },
      ]}
    >
      {actions.map(({ title, onPress }, index) => (
        <View key={title} style={styles.slot}>
          {index > 0 && (
            <View
              style={[styles.divider, { backgroundColor: colors.border }]}
            />
          )}
          <Pressable
            accessibilityRole="menuitem"
            onPress={() => {
              haptic("selection");
              close();
              onPress();
            }}
            style={({ pressed }) => [
              styles.item,
              pressed && { backgroundColor: colors.selected },
            ]}
          >
            <AppText kind="subhead" maxFontSizeMultiplier={1.3}>
              {title}
            </AppText>
          </Pressable>
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  menu: {
    position: "absolute",
    flexDirection: "row",
    height: HEIGHT,
    borderRadius: HEIGHT / 2,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  slot: { flexDirection: "row" },
  divider: { width: StyleSheet.hairlineWidth, marginVertical: 10 },
  item: { justifyContent: "center", paddingHorizontal: 14 },
});
