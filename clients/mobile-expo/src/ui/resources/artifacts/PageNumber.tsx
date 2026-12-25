import { Alert, Pressable, StyleSheet } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";

/** Which page is on screen. A tap asks for another one. */
export function PageNumber({
  unit,
  page,
  count,
  onGo,
}: {
  unit: "page" | "slide";
  page: number;
  count: number;
  onGo: (page: number) => void;
}) {
  const { colors } = useAppearance();
  if (count < 2) return null;
  const ask = (): void =>
    Alert.prompt(
      `Go to ${unit}`,
      `1 to ${count}`,
      (typed) => {
        const next = Number.parseInt(typed, 10);
        if (next >= 1) onGo(Math.min(next, count));
      },
      "plain-text",
      "",
      "number-pad",
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${unit === "page" ? "Page" : "Slide"} ${page} of ${count}`}
      hitSlop={8}
      onPress={ask}
      style={[
        styles.pill,
        { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      <AppText kind="caption" weight="600" style={styles.number}>
        {`${page} of ${count}`}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    position: "absolute",
    top: 10,
    left: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  number: { fontVariant: ["tabular-nums"] },
});
