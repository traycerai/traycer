import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAppearance } from "../../../appearance";

export function AccountsPending({ count }: { count: number }) {
  const { colors } = useAppearance();
  if (count === 0) return null;
  return (
    <View style={styles.pending}>
      <ActivityIndicator size="small" color={colors.muted} />
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>
        {count === 1
          ? "Checking 1 more account"
          : `Checking ${String(count)} more accounts`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pending: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 16,
  },
});
