import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "../../appearance";
import { AppText, IconButton } from "../../parts";

/** What a tap on the page does while commenting, with the way out. */
export function Notice({ text, onDone }: { text: string; onDone: () => void }) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.bar,
        {
          bottom: bottom + 12,
          backgroundColor: colors.card,
          borderColor: colors.border,
        },
      ]}
    >
      <AppText kind="footnote" style={styles.text}>
        {text}
      </AppText>
      <IconButton label="Done" tone="accent" onPress={onDone} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 8,
    borderRadius: 22,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 6px 20px #00000029",
  },
  text: { flex: 1, paddingVertical: 10 },
});
