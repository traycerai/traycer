import { StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";
import type { Caret } from "./document/presence";

/** Marks a part that other people have their cursor in, with their names. */
export function People({ carets }: { carets: readonly Caret[] }) {
  const { colors } = useAppearance();
  const people = [
    ...new Map(carets.map((caret) => [caret.name, caret])).values(),
  ];
  return (
    <View
      accessible
      accessibilityLabel={`Here now: ${people.map(({ name }) => name).join(", ")}`}
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
    >
      <View
        style={[
          styles.line,
          { backgroundColor: people[0].color || colors.muted },
        ]}
      />
      <View style={styles.names}>
        {people.map(({ id, name, color }) => (
          <AppText
            key={id}
            kind="caption"
            numberOfLines={1}
            style={[styles.name, { backgroundColor: color || colors.muted }]}
          >
            {name}
          </AppText>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    position: "absolute",
    left: -11,
    top: 10,
    bottom: 0,
    width: 3,
    borderRadius: 2,
  },
  names: {
    position: "absolute",
    right: 0,
    top: -4,
    maxWidth: "70%",
    flexDirection: "row",
    gap: 4,
  },
  name: {
    flexShrink: 1,
    color: "#ffffff",
    fontWeight: "600",
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderCurve: "continuous",
    overflow: "hidden",
  },
});
