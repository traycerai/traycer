import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useGrouped } from "../../controls";

/** One row of a grouped card in a virtualized list. */
export function ListCard({
  first,
  last,
  children,
}: {
  first: boolean;
  last: boolean;
  children: ReactNode;
}) {
  const { card } = useGrouped();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: card },
        first && styles.first,
        last && styles.last,
      ]}
    >
      <View style={last && { marginBottom: -StyleSheet.hairlineWidth }}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { overflow: "hidden", borderCurve: "continuous" },
  first: { borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  last: { borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
});
