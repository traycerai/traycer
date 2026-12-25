import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { SFSymbol } from "expo-symbols";
import { autoJudgeUnattendedDenialText } from "@/components/chat/segments/auto-judge-unattended-denial-display";
import { agentProviderLabel } from "@/lib/chat/sender-display";
import { formatAbsoluteDateTime } from "@/lib/relative-time";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { personReactionOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { useTranscript } from "../context";
import type { SegmentRow } from "../items";

/** Quiet lines: where the chat came from, and what was settled without asking. */
export const NoticeRow = memo(function NoticeRow({
  item,
}: {
  item: SegmentRow;
}) {
  const { openChat } = useTranscript();
  const { segment } = item;
  switch (segment.kind) {
    case "forked-chat-link":
      return (
        <Line
          symbol="arrow.triangle.branch"
          text={`Forked from ${segment.sourceChatTitle}`}
          onPress={() => openChat(segment.sourceChatId)}
        />
      );
    case "imported-chat-marker":
      return (
        <Line
          symbol="square.and.arrow.down"
          text={`Imported from ${agentProviderLabel(segment.sourceProvider)} · ${formatAbsoluteDateTime(segment.importedAt)}`}
          onPress={null}
        />
      );
    case "auto-judge-unattended-denial":
      return (
        <Line
          symbol="checkmark.shield"
          text={autoJudgeUnattendedDenialText(segment)}
          onPress={null}
        />
      );
    case "tool": {
      const reaction = personReactionOf(segment);
      if (reaction === null) return null;
      return (
        <Line
          symbol="face.smiling"
          text={
            reaction.emoji === null
              ? "Took back its reaction to your message"
              : `Reacted to your message with ${reaction.emoji}`
          }
          onPress={null}
        />
      );
    }
    default:
      return null;
  }
});

function Line({
  symbol,
  text,
  onPress,
}: {
  symbol: SFSymbol;
  text: string;
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole={onPress === null ? "text" : "button"}
      disabled={onPress === null}
      hitSlop={8}
      onPress={onPress ?? undefined}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <Symbol name={symbol} size={13} color={colors.muted} />
      <AppText kind="footnote" tone="muted" style={styles.words}>
        {text}
      </AppText>
      {onPress !== null && (
        <Symbol name="chevron.right" size={10} color={colors.muted} />
      )}
    </Pressable>
  );
}

/** A row the system wrote that is no card. */
export const SystemRow = memo(function SystemRow({
  message,
}: {
  message: ChatMessage;
}) {
  if (message.content.trim() === "") return null;
  return (
    <View style={styles.system}>
      <AppText kind="footnote" tone="muted" style={styles.centered}>
        {message.content.trim()}
      </AppText>
    </View>
  );
});

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 10,
  },
  pressed: { opacity: 0.5 },
  words: { flexShrink: 1, textAlign: "center" },
  system: { paddingVertical: 10 },
  centered: { textAlign: "center" },
});
