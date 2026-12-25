import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { Breathing, Prose, styles as shared } from "./parts";
import { useOpen } from "./store";

type CompactionSegment = Extract<MessageSegment, { kind: "compaction" }>;

/** Where the chat's memory was shortened, as a divider between turns. */
export const Compaction = memo(function Compaction({
  segment,
}: {
  segment: CompactionSegment;
}) {
  const { colors } = useAppearance();
  const [open, toggle] = useOpen(segment.id);
  const { error, notApplied, status, summary } = segment;
  const running = status === "streaming";
  const readable = status === "completed" && !!summary;
  const failure = status === "errored" && notApplied ? null : error;
  const rule = [styles.rule, { backgroundColor: colors.border }];
  return (
    <View style={styles.block}>
      <Pressable
        accessibilityRole={readable ? "button" : undefined}
        accessibilityState={{ expanded: readable ? open : undefined }}
        disabled={!readable}
        onPress={toggle}
        style={({ pressed }) => [styles.head, pressed && shared.pressed]}
      >
        <View style={rule} />
        <Breathing active={running}>
          <AppText kind="footnote" tone="muted" style={shared.figures}>
            {wordsOf(segment)}
          </AppText>
        </Breathing>
        {readable ? (
          <Symbol
            name="chevron.right"
            size={9}
            weight="semibold"
            color={colors.muted}
            style={open ? shared.turned : undefined}
          />
        ) : null}
        <View style={rule} />
      </Pressable>
      {readable && open ? <Prose title="Summary" text={summary} /> : null}
      {failure ? (
        <AppText kind="footnote" tone="error" style={styles.center}>
          {failure}
        </AppText>
      ) : null}
    </View>
  );
});

function wordsOf(segment: CompactionSegment): string {
  const { durationMs, notApplied, postTokens, preTokens, status } = segment;
  const auto = segment.trigger === "auto";
  if (status === "streaming") return auto ? "Auto-compacting…" : "Compacting…";
  if (status === "errored") {
    const what = auto ? "Auto-compaction" : "Compaction";
    return `${what} ${notApplied ? "not applied" : "failed"}`;
  }
  const tokens =
    postTokens === null
      ? null
      : preTokens === null
        ? `${postTokens.toLocaleString()} tokens`
        : `${preTokens.toLocaleString()} → ${postTokens.toLocaleString()} tokens`;
  return [
    auto ? "Auto-compacted" : "Compacted",
    tokens,
    durationMs === null ? null : lengthOf(durationMs),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

function lengthOf(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

const styles = StyleSheet.create({
  block: { gap: 6, paddingVertical: 4 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
  },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  center: { textAlign: "center" },
});
