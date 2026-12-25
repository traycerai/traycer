import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Symbol } from "../../../parts";
import { useCardColors } from "./kit";

/** One quiet line between the messages. */
export function QuietRow({
  icon,
  hint,
  press,
  open,
  children,
}: {
  icon: ReactNode;
  hint: string | null;
  press: (() => void) | null;
  /** Whether what it opens is showing; `null` when it opens nothing here. */
  open: boolean | null;
  children: ReactNode;
}) {
  const colors = useCardColors();
  return (
    <Pressable
      accessibilityRole={press === null ? undefined : "button"}
      accessibilityHint={hint ?? undefined}
      accessibilityState={open === null ? undefined : { expanded: open }}
      disabled={press === null}
      onPress={press ?? undefined}
      style={({ pressed }) => [styles.line, pressed && styles.dim]}
    >
      <View style={styles.icon}>{icon}</View>
      <View style={styles.shrink}>{children}</View>
      {press === null ? null : (
        <Symbol
          name={open === true ? "chevron.down" : "chevron.right"}
          size={10}
          color={colors.muted}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    minHeight: 36,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  icon: { width: 18, alignItems: "center" },
  shrink: { flexShrink: 1 },
  dim: { opacity: 0.55 },
});
