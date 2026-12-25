import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Surface } from "../chat/Chrome";
import { AppText, IconButton } from "./controls";
import { useAttention } from "./BellButton";
import { useNavigator } from "./navigator";

/** The bar over a stage page that is not a chat. */
export function StageBar({
  title,
  children,
}: {
  title: string | null;
  /** The buttons on the right. */
  children: ReactNode;
}) {
  const { top, left, right } = useSafeAreaInsets();
  const attention = useAttention();
  const go = useNavigator();
  return (
    <View
      style={[
        styles.bar,
        {
          paddingTop: top + 3,
          paddingLeft: left + 15,
          paddingRight: right + 15,
        },
      ]}
    >
      <Surface style={styles.tile} interactive>
        <IconButton
          symbol="sidebar.left"
          label="Tasks and factories"
          badge={attention}
          onPress={() => go.openDrawer()}
        />
      </Surface>
      <AppText
        kind="headline"
        accessibilityRole="header"
        numberOfLines={1}
        maxFontSizeMultiplier={1.4}
        style={styles.title}
      >
        {title ?? ""}
      </AppText>
      <Surface style={[styles.tile, styles.group]} interactive>
        {children}
      </Surface>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingBottom: 6,
  },
  tile: { borderRadius: 24, overflow: "hidden", minWidth: 44 },
  group: { flexDirection: "row", paddingHorizontal: 2 },
  title: { flex: 1, textAlign: "center" },
});
