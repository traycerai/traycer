import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MenuButton, Symbol, type MenuItem } from "../../parts";
import type { Look } from "./look";

/** The frame around something drawn: its name, and what can be done with it. */
export function Card({
  title,
  look,
  items,
  children,
}: {
  title: string;
  look: Look;
  items: readonly MenuItem[];
  children: ReactNode;
}) {
  return (
    <View
      style={[
        styles.frame,
        { borderColor: look.border, backgroundColor: look.surface },
      ]}
    >
      <View style={styles.head}>
        <Text numberOfLines={1} style={[styles.title, { color: look.muted }]}>
          {title}
        </Text>
        <MenuButton items={items} style={styles.more}>
          <View
            accessibilityRole="button"
            accessibilityLabel={`${title} options`}
            style={styles.more}
          >
            <Symbol name="ellipsis" size={15} color={look.muted} />
          </View>
        </MenuButton>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: "100%",
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    paddingLeft: 14,
    paddingRight: 4,
  },
  title: { flex: 1, fontSize: 12, fontWeight: "500" },
  more: {
    width: 40,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
});
