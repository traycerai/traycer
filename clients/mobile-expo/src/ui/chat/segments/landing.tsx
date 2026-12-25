import { useEffect, useRef, useSyncExternalStore } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { useIsCurrentMatch } from "../search/store";

let landed: string | null = null;
const listeners = new Set<() => void>();
let clear: ReturnType<typeof setTimeout> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function set(key: string | null) {
  landed = key;
  for (const listener of listeners) listener();
}

/** Lights the item a jump landed on, once. */
export function markLanded(key: string) {
  clearTimeout(clear);
  set(key);
  clear = setTimeout(() => set(null), 1400);
}

export function Landing({ id }: { id: string }) {
  const { colors } = useAppearance();
  const here = useSyncExternalStore(subscribe, () => landed === id);
  // Find's own place stays lit until the reader steps on or closes it.
  const found = useIsCurrentMatch(id);
  if (found)
    return (
      <View
        pointerEvents="none"
        style={[styles.light, { backgroundColor: colors.fill }]}
      />
    );
  return here ? <Light /> : null;
}

function Light() {
  const { colors } = useAppearance();
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const light = Animated.sequence([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.delay(500),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 600,
        useNativeDriver: true,
      }),
    ]);
    light.start();
    return () => light.stop();
  }, [opacity]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.light, { backgroundColor: colors.fill, opacity }]}
    />
  );
}

const styles = StyleSheet.create({
  light: {
    position: "absolute",
    left: -14,
    right: -14,
    top: 2,
    bottom: -4,
  },
});
