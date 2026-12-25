import { StyleSheet, View } from "react-native";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";

/** Says that the computer could not check this sign-in lately. */
export function AccessNotice({ hostId }: { hostId: string | null }) {
  const { colors } = useAppearance();
  if (useHostDoorState(hostId)?.kind !== "access-check-delayed") return null;
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      style={[styles.notice, { backgroundColor: colors.fill }]}
    >
      <Symbol name="clock" size={14} color={colors.muted} />
      <AppText kind="footnote" tone="muted" style={styles.words}>
        Access checks are delayed. You can keep working.
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 8,
  },
  words: { flex: 1 },
});
