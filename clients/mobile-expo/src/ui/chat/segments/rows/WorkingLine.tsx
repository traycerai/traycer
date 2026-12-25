import { memo, useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, View } from "react-native";
import {
  courierWorkingLineState,
  courierWorkingLineText,
  type CourierBotDoing,
} from "@/components/courier/courier-bot-doing";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { useWorkingWorkers } from "../../task-people";
import { useTranscript, useTranscriptState } from "../context";

/** The least time one wording stays up, so quick steps do not flicker. */
const HOLD_MS = 600;

/** What the bot is doing now, under the last message as a chat app shows it. */
export const WorkingLine = memo(function WorkingLine({
  doing,
}: {
  doing: CourierBotDoing;
}) {
  const { computer, taskId, chat } = useTranscript();
  const { focused, working } = useTranscriptState();
  const workers = useWorkingWorkers(computer, taskId, chat.id);
  const state = courierWorkingLineState({ working, doing, workers });
  const text = useHeld(focused ? courierWorkingLineText(state) : null);
  if (text === null) return null;
  return (
    <View accessible accessibilityLabel={text} style={styles.line}>
      {state.kind === "waiting" ? <Hourglass /> : <Dots />}
      <AppText kind="subhead" tone="muted" numberOfLines={1}>
        {text}
      </AppText>
    </View>
  );
});

/** `next`, each value shown for a moment at least. Nothing goes at once. */
function useHeld(next: string | null): string | null {
  const [shown, setShown] = useState({ text: next, since: 0 });
  useEffect(() => {
    if (next === shown.text) return;
    const left =
      next === null || shown.text === null
        ? 0
        : Math.max(0, shown.since + HOLD_MS - Date.now());
    const timer = setTimeout(
      () => setShown({ text: next, since: Date.now() }),
      left,
    );
    return () => clearTimeout(timer);
  }, [next, shown]);
  return next === null ? null : (shown.text ?? next);
}

function Hourglass() {
  const { colors } = useAppearance();
  return <Symbol name="hourglass" size={13} color={colors.muted} />;
}

const STEPS = [0, 1, 2] as const;

/** Runs on the native driver alone, so a busy reply never stalls it. */
function Dots() {
  const { colors } = useAppearance();
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(phase, {
        toValue: 1,
        duration: 1200,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [phase]);
  return (
    <View style={styles.dots}>
      {STEPS.map((step) => {
        const peak = 0.2 + step * 0.2;
        return (
          <Animated.View
            key={step}
            style={[
              styles.dot,
              {
                backgroundColor: colors.muted,
                opacity: phase.interpolate({
                  inputRange: [0, peak, peak + 0.3, 1],
                  outputRange: [0.35, 1, 0.35, 0.35],
                }),
              },
            ]}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 34,
    paddingTop: 12,
    paddingHorizontal: 6,
  },
  dots: { flexDirection: "row", gap: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
