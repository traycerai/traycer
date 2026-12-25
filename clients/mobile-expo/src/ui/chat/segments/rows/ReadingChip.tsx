import { memo, useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, StyleSheet } from "react-native";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { stopReading, useIsRead } from "../../read-aloud";
import { useLiveTranscript } from "../context";

/** Stops the reading of this reply. Draws nothing while it is not read. */
export const ReadingChip = memo(function ReadingChip({
  blockId,
}: {
  blockId: string;
}) {
  return useIsRead(blockId) ? <Stop /> : null;
});

/** The reply that came last. Another one ends the reading of an older. */
function newestReply(messages: ReadonlyArray<ChatMessage>): string | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const { role, segments } = messages[index];
    const text =
      role === "assistant"
        ? segments.findLast((segment) => segment.kind === "text")
        : undefined;
    if (text !== undefined) return text.id;
  }
  return null;
}

function Stop() {
  const { colors } = useAppearance();
  const live = useLiveTranscript();
  const newest = useSyncExternalStore(live.subscribe, () =>
    newestReply(live.get().messages),
  );
  const first = useRef(newest);
  useEffect(() => {
    if (newest !== first.current) stopReading();
  }, [newest]);
  // Out of sight, there would be no way left to stop it.
  useEffect(() => stopReading, []);
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={stopReading}
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: colors.fill },
        pressed && styles.pressed,
      ]}
    >
      <Symbol name="stop.fill" size={12} color={colors.text} />
      <AppText kind="footnote" weight="600">
        Stop reading
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 7,
    minHeight: 32,
    borderRadius: 16,
    paddingHorizontal: 12,
  },
  pressed: { opacity: 0.6 },
});
