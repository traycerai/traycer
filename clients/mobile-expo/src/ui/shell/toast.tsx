import { useEffect, useSyncExternalStore } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SFSymbol } from "expo-symbols";
import { useAppearance } from "../appearance";
import { AppText, haptic, IconButton, Symbol } from "./controls";

export interface Toast {
  message: string;
  symbol?: SFSymbol;
  tone?: "success" | "error";
  action?: { label: string; onPress: () => void };
}
let current: (Toast & { id: number }) | null = null;
let nextId = 0;
const listeners = new Set<() => void>();
function set(next: typeof current) {
  current = next;
  for (const listener of listeners) listener();
}

/** Says what just happened, over whatever is in front. The next one replaces it. */
export function toast(value: Toast) {
  if (value.tone) haptic(value.tone);
  AccessibilityInfo.announceForAccessibility(value.message);
  set({ ...value, id: ++nextId });
}

/** One person's message must not stay for the next. */
export function clearToast() {
  set(null);
}

/** Mounted once per window layer by the frame. */
export function Toasts() {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const shown = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => current,
  );
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(
      () => {
        if (current?.id === shown.id) set(null);
      },
      shown.action || shown.tone === "error" ? 6000 : 3000,
    );
    return () => clearTimeout(timer);
  }, [shown]);
  if (!shown) return null;
  const symbol =
    shown.symbol ??
    (shown.tone === "error"
      ? "exclamationmark.circle.fill"
      : shown.tone === "success"
        ? "checkmark.circle.fill"
        : undefined);
  return (
    <Animated.View
      key={shown.id}
      entering={FadeInDown.duration(220)}
      exiting={FadeOutDown.duration(160)}
      pointerEvents="box-none"
      style={[styles.place, { bottom: bottom + 84 }]}
    >
      <View
        style={[
          styles.toast,
          { backgroundColor: colors.row, borderColor: colors.border },
        ]}
      >
        {/* Beside the button, not around it, or VoiceOver cannot reach it. */}
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Dismisses this message"
          onPress={() => set(null)}
          style={styles.words}
        >
          {symbol && (
            <Symbol
              name={symbol}
              size={18}
              color={shown.tone ? colors[shown.tone] : colors.muted}
            />
          )}
          <AppText kind="subhead" style={styles.message}>
            {shown.message}
          </AppText>
        </Pressable>
        {shown.action && (
          <IconButton
            label={shown.action.label}
            tone="accent"
            onPress={() => {
              shown.action?.onPress();
              set(null);
            }}
          />
        )}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  toast: {
    maxWidth: 480,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 24,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 18,
    shadowOpacity: 0.18,
  },
  words: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  message: { flexShrink: 1, paddingVertical: 12 },
});
