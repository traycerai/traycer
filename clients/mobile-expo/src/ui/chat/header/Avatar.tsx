import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useAppearance } from "../../appearance";
import { Symbol } from "../../parts";
import { Face } from "../../task/Face";

/** The one thing to know about a chat now, the most pressing first. */
export type ChatState =
  | "needs-you"
  | "failed"
  | "working"
  | "waiting"
  | "unread"
  | null;

const tones = {
  "needs-you": "notice",
  failed: "error",
  working: "success",
  waiting: "muted",
  unread: "accent",
} as const;

/** A bot's face, or a worker's mark, with its state as a dot on the corner. */
export function Avatar({
  mascotId,
  appearance,
  worker,
  state,
}: {
  mascotId: string;
  appearance: ChatAppearance | null;
  worker: boolean;
  state: ChatState;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.face}>
      {worker ? (
        <Symbol name="cpu" size={18} color={colors.muted} />
      ) : (
        <Face chatId={mascotId} appearance={appearance} size={24} />
      )}
      {state !== null && (
        <View style={styles.corner}>
          <StateDot state={state} />
        </View>
      )}
    </View>
  );
}

export function StateDot({ state }: { state: Exclude<ChatState, null> }) {
  const { colors } = useAppearance();
  const still = useReducedMotion();
  const beats = state === "working" && !still;
  const beat = useSharedValue(1);
  useEffect(() => {
    if (beats)
      beat.value = withRepeat(withTiming(0.35, { duration: 900 }), -1, true);
    return () => {
      cancelAnimation(beat);
      beat.value = 1;
    };
  }, [beat, beats]);
  const style = useAnimatedStyle(() => ({ opacity: beat.value }));
  return (
    <Animated.View
      style={[styles.dot, { backgroundColor: colors[tones[state]] }, style]}
    />
  );
}

const styles = StyleSheet.create({
  face: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  corner: { position: "absolute", right: -2, bottom: -1 },
  dot: { width: 9, height: 9, borderRadius: 4.5 },
});
