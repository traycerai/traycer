import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type {
  SandboxRowCost,
  SandboxRowLine,
  SandboxRowStatus,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useAppearance } from "../../../appearance";
import { Group, Row } from "../../controls";
import { readError } from "./service";

export function Refusal({ children }: { children: string }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={{ color: colors.error, fontSize: 13, lineHeight: 18 }}
    >
      {children}
    </Text>
  );
}

/** A sheet's button for what cannot be undone. */
export function DangerButton({
  label,
  busy,
  disabled,
  onPress,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy || disabled }}
      disabled={busy || disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: colors.error,
          opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {busy ? (
        <ActivityIndicator color="#fff" />
      ) : (
        <Text style={styles.buttonText}>{label}</Text>
      )}
    </Pressable>
  );
}

/** Says why a first read failed, and reads again. */
export function ReadFailed({
  label,
  error,
  busy,
  onRetry,
}: {
  label: string;
  error: unknown;
  busy: boolean;
  onRetry: () => void;
}) {
  const reason = readError(error).message;
  return (
    <Group footer={reason === label ? null : reason}>
      <Row
        label={label}
        detail="Try again"
        symbol="arrow.clockwise"
        chevron={false}
        busy={busy}
        onPress={onRetry}
      />
    </Group>
  );
}

export function useDotColor(): (dot: SandboxRowStatus["dot"]) => string {
  const { colors, dark } = useAppearance();
  return (dot) => {
    switch (dot) {
      case "awake":
        return dark ? "#32d158" : "#34c759";
      case "moving":
        return dark ? "#0a84ff" : "#007aff";
      case "warning":
        return dark ? "#ff9f0a" : "#ff9500";
      case "failed":
        return colors.error;
      case "resting":
        return colors.muted;
    }
  };
}

export function Dot({ dot }: { dot: SandboxRowStatus["dot"] }) {
  const color = useDotColor();
  return <View style={[styles.dot, { backgroundColor: color(dot) }]} />;
}

export function StatusLine({ line }: { line: SandboxRowLine }) {
  const { colors } = useAppearance();
  const color = useDotColor();
  return (
    <Text
      style={{
        fontSize: 13,
        lineHeight: 18,
        color:
          line.tone === "destructive"
            ? colors.error
            : line.tone === "warning"
              ? color("warning")
              : colors.muted,
      }}
    >
      {line.text}
    </Text>
  );
}

/** `$0.12/hr` while it is charged by the hour, or what it cost today. */
export const costWords = ({ figure, hourly }: SandboxRowCost) =>
  hourly ? `${figure}/hr` : figure;

const styles = StyleSheet.create({
  button: {
    minHeight: 50,
    borderRadius: 25,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  buttonText: { color: "#fff", fontSize: 17, fontWeight: "600" },
  dot: { width: 9, height: 9, borderRadius: 5 },
});
