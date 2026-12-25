import { canvasAnnotationCardText } from "@traycer/protocol/host/agent/gui/annotation-card-text";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { formatAnnotationCounts } from "@/lib/browser-view/annotation/browser-annotation-record";
import { AppText, Symbol } from "../../../parts";
import { ChatImage } from "../ChatImage";
import type { Ink } from "./ink";

/** What was said of the mark, where it is, and how much was marked. */
function wordsOf(annotation: BrowserAnnotationRecord): {
  readonly title: string;
  readonly under: readonly string[];
} {
  if (!("tabId" in annotation)) {
    const { title, label } = canvasAnnotationCardText(annotation);
    return {
      title,
      under: [annotation.source.artifactTitle, label === title ? "" : label],
    };
  }
  const { comment, counts, droppedElementCount, source } = annotation;
  return {
    title: comment.trim() || "No comment",
    under: [
      source.pageTitle || source.pageUrl,
      formatAnnotationCounts(counts),
      droppedElementCount > 0 ? `${droppedElementCount} over budget` : "",
    ],
  };
}

/** What the person marked on a page or a canvas, and what they said of it. */
export const Annotation = memo(function Annotation({
  annotation,
  ink,
}: {
  annotation: BrowserAnnotationRecord;
  ink: Ink;
}) {
  const { title, under } = wordsOf(annotation);
  const { imageHash } = annotation;
  return (
    <View style={styles.row}>
      {imageHash === null ? (
        <View
          style={[styles.crop, styles.none, { backgroundColor: ink.ground }]}
        >
          <Symbol name="photo" size={16} color={ink.quiet} />
        </View>
      ) : (
        <ChatImage
          hash={imageHash}
          uri={null}
          name={title}
          fit="cover"
          style={styles.crop}
        />
      )}
      <View style={styles.words}>
        <AppText
          kind="subhead"
          weight="500"
          numberOfLines={3}
          style={{ color: ink.text }}
        >
          {title}
        </AppText>
        <AppText kind="caption" numberOfLines={2} style={{ color: ink.quiet }}>
          {under.filter((part) => part.trim() !== "").join(" · ")}
        </AppText>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 9, marginBottom: 6 },
  crop: { width: 56, height: 44, borderRadius: 8 },
  none: { alignItems: "center", justifyContent: "center" },
  words: { flexShrink: 1, gap: 1 },
});
