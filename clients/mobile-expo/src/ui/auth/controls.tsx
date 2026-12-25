import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { useEffect, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";
import type { SFSymbol } from "expo-symbols";
import type { type } from "../appearance";
import { AppText, Symbol } from "../shell/controls";

/** The sign-in screens stay dark over their artwork in every theme. */
export const ink = "#0a0a0a";
export const paper = "#ffffff";
export const quiet = "rgba(255,255,255,.72)";
const glass = isLiquidGlassAvailable();

export function Copy({
  kind,
  color,
  style,
  children,
}: {
  kind: keyof typeof type;
  color: string;
  style: StyleProp<TextStyle>;
  children: ReactNode;
}) {
  return (
    <AppText kind={kind} style={[{ color }, style]}>
      {children}
    </AppText>
  );
}

export function AuthButton({
  label,
  symbol,
  prominent,
  busy,
  disabled,
  onPress,
}: {
  label: string;
  symbol: SFSymbol | null;
  prominent: boolean;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const color = prominent ? ink : paper;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        prominent ? styles.prominent : !glass && styles.tinted,
        disabled ? styles.off : pressed && styles.down,
      ]}
    >
      {!prominent && glass && (
        <GlassView
          colorScheme="dark"
          style={[StyleSheet.absoluteFill, styles.capsule]}
        />
      )}
      {busy ? (
        <ActivityIndicator color={color} />
      ) : (
        symbol && (
          <Symbol name={symbol} size={18} weight="semibold" color={color} />
        )
      )}
      <AppText kind="headline" style={{ color, flexShrink: 1 }}>
        {label}
      </AppText>
    </Pressable>
  );
}

export function TextButton({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.link, pressed && styles.down]}
    >
      <AppText kind="subhead" weight="500" style={{ color: quiet }}>
        {label}
      </AppText>
    </Pressable>
  );
}

/** A white symbol on a dark disc, legible over the camera. */
export function RoundButton({
  symbol,
  label,
  onPress,
}: {
  symbol: SFSymbol;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.round, pressed && styles.down]}
    >
      <Symbol name={symbol} size={18} weight="semibold" color={paper} />
    </Pressable>
  );
}

/** A translucent group over the artwork. */
export function Panel({ children }: { children: ReactNode }) {
  return <View style={styles.panel}>{children}</View>;
}

/** Whole seconds left until `at`, counted while the caller is on screen. */
export function useSecondsUntil(at: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [at]);
  return Math.max(0, Math.ceil((at - now) / 1000));
}

const styles = StyleSheet.create({
  button: {
    minHeight: 50,
    borderRadius: 25,
    borderCurve: "continuous",
    paddingHorizontal: 22,
    paddingVertical: 12,
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  capsule: { borderRadius: 25, borderCurve: "continuous" },
  prominent: { backgroundColor: "#f8f7f2" },
  tinted: { backgroundColor: "rgba(255,255,255,.16)" },
  off: { opacity: 0.4 },
  down: { opacity: 0.6 },
  round: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,.45)",
  },
  link: {
    minHeight: 44,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  panel: {
    borderRadius: 22,
    borderCurve: "continuous",
    overflow: "hidden",
    backgroundColor: "rgba(255,255,255,.12)",
  },
});
