import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "../../appearance";
import { useGrouped } from "../../settings/controls";

/** A page whose main buttons stay in reach below what it scrolls. */
export function WithFooter({
  children,
  footer,
}: {
  children: ReactNode;
  footer: ReactNode;
}) {
  const { bottom } = useSafeAreaInsets();
  const { colors } = useAppearance();
  const { page } = useGrouped();
  return (
    <View style={styles.page}>
      {children}
      {footer !== null && (
        <View
          style={[
            styles.footer,
            {
              backgroundColor: page,
              borderTopColor: colors.border,
              paddingBottom: Math.max(bottom, 12),
            },
          ]}
        >
          {footer}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  footer: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
