import { Pressable, StyleSheet, View } from "react-native";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";

/**
 * The message a reply answers, over the reply. On a sent bubble it takes the
 * bubble's own light text.
 */
export function QuoteStrip({
  author,
  text,
  ground,
  onPress,
  onRemove,
}: {
  author: string;
  text: string;
  ground: "screen" | "sent" | "received";
  onPress: (() => void) | null;
  onRemove: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const sent = ground === "sent";
  const color = sent ? "#ffffff" : colors.text;
  const quiet = sent ? "#ffffffb3" : colors.muted;
  return (
    <Pressable
      accessibilityRole={onPress === null ? undefined : "button"}
      accessibilityLabel={`Reply to ${author}: ${text}`}
      accessibilityHint={onPress === null ? undefined : "Goes to that message"}
      disabled={onPress === null && onRemove === null}
      onPress={onPress ?? undefined}
      style={({ pressed }) => [
        styles.strip,
        { backgroundColor: sent ? "#ffffff1f" : colors.fill },
        pressed && styles.pressed,
      ]}
    >
      <View style={[styles.bar, { backgroundColor: quiet }]} />
      <View style={styles.words}>
        <AppText
          kind="footnote"
          weight="600"
          numberOfLines={1}
          style={{ color }}
        >
          {author}
        </AppText>
        <AppText kind="subhead" numberOfLines={1} style={{ color: quiet }}>
          {text}
        </AppText>
      </View>
      {onRemove && (
        <Pressable
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Cancel reply"
          onPress={onRemove}
        >
          <Symbol name="xmark" size={14} color={quiet} weight="semibold" />
        </Pressable>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: 11,
    borderCurve: "continuous",
    paddingHorizontal: 9,
    paddingVertical: 7,
    overflow: "hidden",
  },
  bar: { width: 3, alignSelf: "stretch", borderRadius: 2 },
  words: { flexGrow: 1, flexShrink: 1, minWidth: 60 },
  pressed: { opacity: 0.6 },
});
