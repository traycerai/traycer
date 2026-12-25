import { useEffect, useRef, useState } from "react";
import { Alert, Linking, Pressable, StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  type Dictation,
  dictationAvailable,
  startDictation,
} from "../../../native/dictation";
import { useAppearance } from "../../appearance";
import { AppText, haptic, IconButton, Symbol, toast } from "../../parts";
import type { Field } from "./field";

const LANGUAGE = "auto";

type Phase = "starting" | "listening" | "writing";

export interface Voice {
  /** Null while nothing is being dictated. */
  readonly phase: Phase | null;
  readonly level: SharedValue<number>;
  readonly start: () => void;
  readonly finish: () => void;
  readonly cancel: () => void;
}

/** Whether to offer the microphone: the setting is on and the phone can. */
export function useVoiceOffered(): boolean {
  const enabled = useSettingsStore((state) => state.voiceInputEnabled);
  const [able, setAble] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void dictationAvailable(LANGUAGE).then(
      (answer) => {
        if (active) setAble(answer);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled]);
  return enabled && able;
}

function explain(message: string, permissionDenied: boolean) {
  if (!permissionDenied) return toast({ message, tone: "error" });
  Alert.alert(
    "Voice input is off",
    "Allow the microphone and speech recognition for Traycer, then try again.",
    [
      { text: "Not now", style: "cancel" },
      { text: "Open Settings", onPress: () => void Linking.openSettings() },
    ],
  );
}

/** Dictates into the field. The words arrive together, at the caret. */
export function useVoice(field: Field): Voice {
  const [phase, setPhase] = useState<Phase | null>(null);
  const level = useSharedValue(0);
  const session = useRef<Dictation | null>(null);
  useEffect(
    () => () => {
      session.current?.cancel();
      session.current = null;
    },
    [field],
  );
  function end() {
    session.current = null;
    level.set(0);
    setPhase(null);
  }
  return {
    phase,
    level,
    start() {
      if (session.current !== null) return;
      haptic("tap");
      setPhase("starting");
      session.current = startDictation({
        language: LANGUAGE,
        onReady: () => setPhase("listening"),
        onTranscript(text, final) {
          if (!final) return;
          end();
          if (text !== "") field.insertText(text + " ");
        },
        onLevel: (value) => level.set(withTiming(value, { duration: 90 })),
        onError({ message, permissionDenied }) {
          end();
          explain(message, permissionDenied);
        },
      });
    },
    finish() {
      haptic("tap");
      setPhase("writing");
      session.current?.finish();
    },
    cancel() {
      haptic("selection");
      session.current?.cancel();
      end();
    },
  };
}

function useElapsed(running: boolean): string {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const from = Date.now();
    const timer = setInterval(
      () => setSeconds(Math.floor((Date.now() - from) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [running]);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const BARS = Array.from({ length: 24 }, (_, index) => ({
  id: index,
  // A fixed uneven profile, so one level reads as a voice.
  share: 0.35 + 0.65 * Math.abs(Math.sin(index * 1.7)),
}));

function Bar({
  share,
  level,
  color,
}: {
  share: number;
  level: SharedValue<number>;
  color: string;
}) {
  const height = useAnimatedStyle(() => ({
    height: 3 + 21 * share * level.get(),
  }));
  return (
    <Animated.View style={[styles.bar, { backgroundColor: color }, height]} />
  );
}

/** Takes the place of the field's buttons while the person speaks. */
export function VoiceBar({ voice }: { voice: Voice }) {
  const { colors } = useAppearance();
  const time = useElapsed(voice.phase === "listening");
  const ready = voice.phase === "listening";
  return (
    <View style={styles.row} accessibilityLiveRegion="polite">
      <IconButton
        symbol="xmark"
        label="Cancel voice input"
        size={16}
        tone="muted"
        onPress={voice.cancel}
      />
      <View
        style={styles.bars}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
      >
        {voice.phase === "writing" ? (
          <AppText kind="footnote" tone="muted">
            Transcribing…
          </AppText>
        ) : (
          BARS.map(({ id, share }) => (
            <Bar
              key={id}
              share={share}
              level={voice.level}
              color={colors.muted}
            />
          ))
        )}
      </View>
      <AppText kind="footnote" tone="muted" style={styles.time}>
        {time}
      </AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Stop and insert transcript"
        accessibilityState={{ disabled: !ready }}
        disabled={!ready}
        hitSlop={4}
        onPress={voice.finish}
        style={[
          styles.done,
          { backgroundColor: colors.text },
          !ready && styles.off,
        ]}
      >
        <Symbol
          name="checkmark"
          size={15}
          weight="semibold"
          color={colors.background}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  bars: {
    flex: 1,
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    overflow: "hidden",
  },
  bar: { width: 3, borderRadius: 1.5 },
  time: { fontVariant: ["tabular-nums"] },
  done: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  off: { opacity: 0.35 },
});
