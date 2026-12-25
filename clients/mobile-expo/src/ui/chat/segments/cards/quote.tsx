import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { courierSegmentQuote } from "@/components/courier/courier-transcript-projection";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { AppText } from "../../../parts";
import { useTranscript } from "../context";
import { useCardColors } from "./kit";
import { usePersonName, useViewerId } from "./people";

/** The person's message a reply answers, over the reply. A tap goes to it. */
export const QuotedHeader = memo(function QuotedHeader({
  segment,
}: {
  segment: MessageSegment;
}) {
  const quote = courierSegmentQuote(segment);
  return quote === null ? null : <Quote {...quote} />;
});

function Quote({
  messageId,
  senderUserId,
  text,
}: {
  messageId: string;
  senderUserId: string;
  text: string;
}) {
  const { goTo } = useTranscript();
  const viewerId = useViewerId();
  const colors = useCardColors();
  const mine = viewerId === senderUserId;
  const other = usePersonName(mine ? null : senderUserId);
  const author = mine ? "You" : other;
  if (author === null && text === "") return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`In reply to ${author ?? "a message"}: ${text}`}
      onPress={() => goTo({ kind: "message", messageId })}
      style={({ pressed }) => [
        styles.quote,
        { backgroundColor: colors.dark ? "#ffffff14" : "#0000000d" },
        pressed && styles.dim,
      ]}
    >
      <View style={[styles.bar, { backgroundColor: colors.link }]} />
      <View style={styles.words}>
        {author === null ? null : (
          <AppText
            kind="caption"
            weight="600"
            numberOfLines={1}
            style={{ color: colors.link }}
          >
            {author}
          </AppText>
        )}
        {text === "" ? null : (
          <AppText kind="footnote" tone="muted" numberOfLines={2}>
            {text}
          </AppText>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  quote: {
    flexDirection: "row",
    borderRadius: 11,
    borderCurve: "continuous",
    overflow: "hidden",
    marginBottom: 8,
    minHeight: 36,
  },
  bar: { width: 3 },
  words: { flexShrink: 1, paddingHorizontal: 9, paddingVertical: 6 },
  dim: { opacity: 0.55 },
});
