import { createContext, type ReactNode, use, useEffect, useMemo } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type AnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import { useAppearance } from "../appearance";

type DotStyle = StyleProp<AnimatedStyle<ViewStyle>>;

const BeatContext = createContext<readonly DotStyle[]>([]);

function useDot(beat: SharedValue<number>, at: number): DotStyle {
  return useAnimatedStyle(() => {
    const distance = Math.abs(((beat.value - at + 4.5) % 3) - 1.5);
    return { opacity: 1 - Math.min(distance, 1) * 0.65 };
  });
}

/** Every working mark below moves with this one animation, while `running`. */
export function Beat({
  running,
  children,
}: {
  running: boolean;
  children: ReactNode;
}) {
  const moves = !useReducedMotion() && running;
  const beat = useSharedValue(0);
  useEffect(() => {
    if (!moves) return;
    beat.value = 0;
    beat.value = withRepeat(
      withTiming(3, { duration: 1200, easing: Easing.linear }),
      -1,
    );
    return () => cancelAnimation(beat);
  }, [beat, moves]);
  const first = useDot(beat, 0);
  const second = useDot(beat, 1);
  const third = useDot(beat, 2);
  const dots = useMemo(() => [first, second, third], [first, second, third]);
  return <BeatContext value={dots}>{children}</BeatContext>;
}

/** Three dots that pass a light along, inside a `Beat`. */
export function WorkingDots() {
  const { colors } = useAppearance();
  return (
    <View accessible={false} style={styles.dots}>
      {use(BeatContext).map((style, index) => (
        <Animated.View
          key={index}
          style={[styles.dot, { backgroundColor: colors.success }, style]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: "row", gap: 3 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
});
