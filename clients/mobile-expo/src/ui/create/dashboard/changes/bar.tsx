import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { type as text, useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { useAgentName } from "../reads";
import { useTaskScope } from "../scope";

/** Where a change stands, over the tab it is about, with what to do next. */
export function ChangeBar({
  title,
  strong,
  lines,
  actions,
}: {
  title: ReactNode;
  /** `false` for a title that is the whole message. */
  strong: boolean;
  /** Each its own line. */
  lines: readonly string[];
  /** `null` for a person who may only look. */
  actions: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.bar, { backgroundColor: colors.fill }]}>
      <AppText kind="subhead" weight={strong ? "600" : "400"}>
        {title}
      </AppText>
      {lines
        .filter((line) => line !== "")
        .map((line) => (
          <AppText key={line} kind="footnote" tone="muted" numberOfLines={6}>
            {line}
          </AppText>
        ))}
      {actions !== null && <View style={styles.actions}>{actions}</View>}
    </View>
  );
}

export function BarButton({
  label,
  look,
  pending,
  busy,
  onPress,
}: {
  label: string;
  look: "ghost" | "outline" | "default";
  /** The write this button began is on its way. */
  pending: boolean;
  /** Any write of this dashboard is. */
  busy: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const color = look === "default" ? colors.onPrimary : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy, busy: pending }}
      disabled={busy}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        look === "default" && { backgroundColor: colors.primary },
        look === "outline" && {
          borderColor: colors.border,
          backgroundColor: colors.row,
        },
        (pressed || (busy && !pending)) && styles.dim,
      ]}
    >
      {pending && <ActivityIndicator size="small" color={color} />}
      <Text style={[text.subhead, styles.label, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** An agent by name, or "an agent" for one this person may not know. */
export function AgentWords({
  agentId,
  starts,
}: {
  agentId: string | null;
  /** "Agent" at the start of a sentence, "agent" inside one. */
  starts: boolean;
}) {
  const { task } = useTaskScope();
  const name = useAgentName(task.id, agentId);
  if (name === null) return starts ? "An agent" : "an agent";
  return (
    <>
      {starts ? "Agent " : "agent "}
      <Text style={styles.name}>{name}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  bar: {
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 12,
    gap: 4,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 6,
  },
  button: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
  },
  label: { fontWeight: "600", flexShrink: 1 },
  name: { fontWeight: "700" },
  dim: { opacity: 0.5 },
});
