import { memo } from "react";
import { StyleSheet, View } from "react-native";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { placeholderRowHeight } from "@/components/chat/chat-transcript-placeholder-height";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import type { PlaceholderItem } from "../items";
import { useBubbleColor } from "./Bubble";

/** Room for a message that has not loaded, about as tall as it will be. */
export function placeholderHeight(entry: RowSkeletonEntry | null): number {
  return Math.min(320, Math.max(51, Math.round(placeholderRowHeight(entry))));
}

const WIDTHS = ["100%", "82%", "64%"] as const;

export const PlaceholderRow = memo(function PlaceholderRow({
  item,
}: {
  item: PlaceholderItem;
}) {
  const { colors } = useAppearance();
  const { entry } = item;
  const mine =
    entry !== null && entry.role === "user" && entry.sentByAgent !== true;
  const sent = useBubbleColor("sent");
  const received = useBubbleColor("received");
  const height = placeholderHeight(entry);
  const preview = mine ? entry.preview : undefined;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.row, mine ? styles.right : styles.left, { height }]}
    >
      <View
        style={[
          styles.bubble,
          { backgroundColor: mine ? sent : received, opacity: 0.55 },
          preview === undefined && styles.blank,
        ]}
      >
        {preview === undefined ? (
          WIDTHS.slice(0, height < 90 ? 1 : 3).map((width) => (
            <View
              key={width}
              style={[styles.line, { width, backgroundColor: colors.fill }]}
            />
          ))
        ) : (
          <AppText kind="body" numberOfLines={2} style={styles.preview}>
            {preview}
          </AppText>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { paddingTop: 10, overflow: "hidden" },
  right: { alignItems: "flex-end" },
  left: { alignItems: "flex-start" },
  bubble: {
    maxWidth: "80%",
    maxHeight: "100%",
    borderRadius: 21,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 9,
    overflow: "hidden",
  },
  blank: { width: "66%" },
  line: { height: 9, borderRadius: 5 },
  preview: { color: "#ffffffcc" },
});
