import { useEffect, useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import {
  setCourierDetailedView,
  setUnwrittenBotDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type { Chat } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, haptic, Symbol } from "../../parts";
import { Surface } from "../Chrome";
import { useChatState, useSession } from "../segments/cards/session";
import { useDetailed } from "./detailed";

/** How long a tap keeps the name of the view it opened on screen. */
const WORDS_MS = 2000;

/**
 * Switches a bot or thread between the conversation and all of its work, in the
 * row of buttons under its message. A bot nobody has written to yet also sets
 * the view this phone opens new bots in.
 */
export function ViewEye({ chat }: { chat: Chat }) {
  const { colors } = useAppearance();
  const detailed = useDetailed(chat);
  const unwritten = useChatState(
    useSession(),
    ({ snapshotLoaded, messages }) => snapshotLoaded && messages.length === 0,
    false,
  );
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel="Detailed view"
      accessibilityState={{ checked: detailed }}
      hitSlop={5}
      onPress={() => {
        haptic("selection");
        if (chat.kind === "bot" && unwritten)
          setUnwrittenBotDetailedView(chat.id, !detailed);
        else setCourierDetailedView(chat.id, !detailed);
      }}
      style={({ pressed }) => [styles.flat, pressed && styles.pressed]}
    >
      <Symbol
        name={detailed ? "eye.fill" : "eye"}
        size={17}
        color={detailed ? colors.text : colors.muted}
      />
    </Pressable>
  );
}

/** The same switch where it floats, with the name of the view it opened. */
export function EyeButton({
  detailed,
  onSwitch,
}: {
  detailed: boolean;
  onSwitch: (detailed: boolean) => void;
}) {
  const { colors } = useAppearance();
  const [taps, setTaps] = useState(0);
  useEffect(() => {
    if (taps === 0) return;
    const timer = setTimeout(() => setTaps(0), WORDS_MS);
    return () => clearTimeout(timer);
  }, [taps]);
  return (
    <Surface style={styles.pill} interactive>
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel="Detailed view"
        accessibilityState={{ checked: detailed }}
        hitSlop={6}
        onPress={() => {
          haptic("selection");
          setTaps((count) => count + 1);
          onSwitch(!detailed);
        }}
        style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
      >
        {taps > 0 && (
          <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut}>
            <AppText kind="footnote" weight="500" maxFontSizeMultiplier={1.3}>
              {detailed ? "Detailed view" : "Focused view"}
            </AppText>
          </Animated.View>
        )}
        <Symbol
          name={detailed ? "eye.fill" : "eye"}
          size={16}
          color={detailed ? colors.text : colors.muted}
        />
      </Pressable>
    </Surface>
  );
}

const styles = StyleSheet.create({
  flat: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  pill: { borderRadius: 18, overflow: "hidden" },
  hit: {
    minWidth: 36,
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 8,
  },
  pressed: { opacity: 0.45 },
});
