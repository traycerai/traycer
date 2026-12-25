import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useAppearance } from "../appearance";
import { AppText } from "../parts";

const STILL_AFTER_MS = 3000;
const HINT_AFTER_MS = 10_000;

/** Counts from its own mount, so key it by the search it waits for. */
export function WaitNote({
  failing,
  brief,
}: {
  failing: boolean;
  /** What it says for the first seconds. */
  brief: string | null;
}) {
  const { colors } = useAppearance();
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    const timers = [STILL_AFTER_MS, HINT_AFTER_MS].map((ms) =>
      setTimeout(() => setWaited(ms), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, []);
  const text = !waited
    ? brief
    : failing
      ? "Search isn’t answering yet. Still trying…"
      : waited >= HINT_AFTER_MS
        ? "Still searching… Adding another word makes it faster."
        : "Still searching…";
  return (
    <View style={styles.wait} accessibilityLiveRegion="polite">
      <ActivityIndicator color={colors.muted} />
      {text && (
        <AppText kind="footnote" tone="muted" style={styles.text}>
          {text}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wait: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  text: { flexShrink: 1 },
});
