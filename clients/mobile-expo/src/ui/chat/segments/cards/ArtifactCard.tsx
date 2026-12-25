import { Pressable, StyleSheet, View } from "react-native";
import { artifactDiffRenderable } from "@traycer/protocol/host/agent/gui/artifact-diff-renderable";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { artifactOperationVerb } from "@/lib/chat/artifact-operation-verb";
import type { ArtifactOperationSegment } from "@/stores/composer/chat-store";
import { AppText, Symbol } from "../../../parts";
import { useTranscript } from "../context";
import { InlineDiff } from "../work/FileChange";
import { useOpen } from "../work/store";
import { artifactSymbols, useShownArtifact } from "./artifacts";
import { useCardColors } from "./kit";

/** An artifact the agent wrote, changed or deleted: a tap opens it. */
export function ArtifactCard({
  segment,
}: {
  segment: ArtifactOperationSegment;
}) {
  const { openArtifact } = useTranscript();
  const colors = useCardColors();
  const { operation, artifactId, change } = segment;
  const { kind, title, deleted, opens, status } = useShownArtifact({
    artifactId,
    artifactKind: segment.artifactKind,
    title: segment.title,
    deleted: operation === "delete",
  });
  const [diffOpen, toggleDiff] = useOpen(`${segment.id}:diff`);
  const verb = artifactOperationVerb(operation);
  const shows =
    change !== null &&
    artifactDiffRenderable({
      operation,
      beforeHash: change.beforeHash,
      afterHash: change.afterHash,
    });
  const label = EPIC_NODE_LABELS[kind];
  return (
    <View style={[styles.card, { backgroundColor: colors.fill }]}>
      <View style={styles.row}>
        <Pressable
          accessibilityRole={opens ? "button" : "text"}
          accessibilityLabel={`${title}, ${label}, ${verb}`}
          accessibilityHint={deleted ? "This artifact was deleted." : undefined}
          disabled={!opens}
          onPress={() => openArtifact(artifactId)}
          style={({ pressed }) => [styles.main, pressed && styles.dim]}
        >
          <View style={[styles.tile, { backgroundColor: colors.raised }]}>
            <Symbol
              name={artifactSymbols[kind]}
              size={19}
              color={colors.text}
            />
          </View>
          <View style={styles.words}>
            <AppText
              kind="callout"
              weight="600"
              numberOfLines={2}
              tone={deleted ? "muted" : "text"}
              style={deleted && styles.struck}
            >
              {title}
            </AppText>
            <AppText kind="footnote" tone="muted" numberOfLines={1}>
              {[label, status, deleted ? "Deleted" : verb]
                .filter((part) => part !== null)
                .join(" · ")}
            </AppText>
          </View>
          {opens ? (
            <Symbol name="chevron.right" size={12} color={colors.muted} />
          ) : null}
        </Pressable>
        {shows ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${diffOpen ? "Hide diff" : "View diff"}: ${title}`}
            accessibilityState={{ expanded: diffOpen }}
            onPress={toggleDiff}
            style={({ pressed }) => [styles.toggle, pressed && styles.dim]}
          >
            <Symbol
              name="plus.forwardslash.minus"
              size={16}
              color={diffOpen ? colors.link : colors.muted}
            />
          </Pressable>
        ) : null}
      </View>
      {shows && diffOpen ? (
        <View style={styles.diff}>
          <InlineDiff
            path="index.md"
            beforeHash={change.beforeHash}
            afterHash={change.afterHash}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    borderRadius: 21,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  row: { flexDirection: "row", alignItems: "center" },
  main: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 60,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  tile: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  words: { flex: 1, gap: 1 },
  struck: { textDecorationLine: "line-through" },
  toggle: {
    width: 48,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
  diff: { paddingHorizontal: 12, paddingBottom: 12 },
  dim: { opacity: 0.55 },
});
