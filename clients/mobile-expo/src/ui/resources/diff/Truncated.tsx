import { StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, Chip } from "../../parts";

export function Truncated({
  bytes,
  onLoadFull,
}: {
  /** Null where the limit is not known. */
  bytes: number | null;
  onLoadFull: (() => void) | null;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.bar, { borderColor: colors.border }]}>
      <AppText kind="footnote" tone="notice" style={styles.words}>
        {bytes === null
          ? "Diff truncated"
          : `Diff truncated after ${bytes.toLocaleString()} bytes`}
      </AppText>
      {onLoadFull && <Chip label="Load Full" onPress={onLoadFull} />}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 44,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  words: { flex: 1 },
});
