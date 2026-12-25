import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
} from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import type { ComputerClient, ConnectionState } from "../../client";
import { onForeground } from "../../live/directory/foreground";
import type { Readable } from "../../live/directory/plane";
import { useReadable } from "../../live/directory/use-readable";
import { useAppearance } from "../appearance";
import { AppText } from "./controls";

// The reference's `SESSION_CONNECTIVITY_ANNOUNCE_AFTER_MS` and
// `SESSION_CONNECTIVITY_ESCALATE_AFTER_MS`. Its module needs a browser window.
const ANNOUNCE_MS = 1_000;
const ESCALATE_MS = 15_000;

const FINE: Readable<ConnectionState> = {
  get: () => connected,
  subscribe: () => () => undefined,
};
const connected: ConnectionState = {
  state: "connected",
  since: 0,
  refusal: null,
};

export function useConnection(computer: ComputerClient | null) {
  return useReadable(computer?.remote?.connection ?? FINE);
}

/** Says that the computer dropped, once the drop has outlived a blip. */
export function ConnectionStrip({ computer }: { computer: ComputerClient }) {
  const { state, since } = useConnection(computer);
  const down = state === "reconnecting" || state === "lost";
  return down ? (
    <Reconnecting
      key={since}
      retry={() => computer.remote?.connection.retry()}
    />
  ) : null;
}

function Reconnecting({ retry }: { retry: () => void }) {
  const { colors } = useAppearance();
  const [from, setFrom] = useState(Date.now);
  const [stage, setStage] = useState<"quiet" | "short" | "long">("quiet");
  // The wait counts from the return to the app: time in the background is
  // time nobody was waiting.
  useEffect(
    () =>
      onForeground(() => {
        setStage("quiet");
        setFrom(Date.now());
      }),
    [],
  );
  useEffect(() => {
    const announce = setTimeout(() => {
      setStage("short");
      AccessibilityInfo.announceForAccessibility(
        "Connection interrupted, reconnecting",
      );
    }, ANNOUNCE_MS);
    const escalate = setTimeout(() => setStage("long"), ESCALATE_MS);
    return () => {
      clearTimeout(announce);
      clearTimeout(escalate);
    };
  }, [from]);
  if (stage === "quiet") return null;
  return (
    <Animated.View
      entering={FadeInUp.duration(200)}
      exiting={FadeOutUp.duration(160)}
      style={[
        styles.pill,
        { backgroundColor: colors.row, borderColor: colors.border },
      ]}
    >
      <ActivityIndicator size="small" color={colors.muted} />
      <AppText kind="footnote" maxFontSizeMultiplier={1.6}>
        {stage === "long" ? "Still reconnecting" : "Reconnecting…"}
      </AppText>
      {stage === "long" && (
        <Pressable
          accessibilityRole="button"
          hitSlop={14}
          onPress={() => {
            retry();
            setFrom(Date.now());
            setStage("short");
          }}
        >
          <AppText
            kind="footnote"
            tone="accent"
            weight="600"
            maxFontSizeMultiplier={1.6}
          >
            Retry now
          </AppText>
        </Pressable>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 12,
    shadowOpacity: 0.14,
  },
});
