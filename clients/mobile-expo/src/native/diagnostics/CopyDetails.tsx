import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { copyText } from "../clipboard";
import { reportOf } from "./report";

const saidFor = 2000;

/** Copies what an error screen said, with what led up to it, to send to us. */
export function CopyDetails({
  problem,
  color,
}: {
  /** What the screen says went wrong. */
  readonly problem: string;
  readonly color: string;
}) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), saidFor);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Copy details"
      accessibilityHint="Copies what went wrong, to send to Traycer"
      hitSlop={8}
      onPress={() => {
        copyText(reportOf(problem)).then(
          () => setSaid("Copied"),
          () => setSaid("Couldn’t copy"),
        );
      }}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Text style={[styles.label, { color }]}>{said ?? "Copy details"}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.45 },
  label: { fontSize: 15, fontWeight: "500", textAlign: "center" },
});
