import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { reasoningBlockLabel } from "@/components/chat/chat-activity-groups";
import { formatThinkingTokensEstimate } from "@/components/chat/thinking-tokens-source";
import { useRegionValue } from "@/lib/layout-overrides";
import { selectActiveThinkingTokensEstimate } from "@/stores/chats/chat-thinking-tokens";
import type { ReasoningSegment } from "@/stores/composer/chat-store";
import { AppText } from "../../../parts";
import { Markdown } from "../../Markdown";
import { plainText } from "../../parse-markdown";
import { tailOf } from "./output";
import { Line, Prose, styles as shared } from "./parts";
import { useSession } from "./session";
import { useOpenFrom } from "./store";

const LIVE_LIMIT = 3_000;

/** What the agent thought. While it still thinks, the newest part. */
export function ThinkingBody({ segment }: { segment: ReasoningSegment }) {
  return segment.isStreaming ? (
    <Markdown
      text={tailOf(segment.markdown, LIVE_LIMIT)}
      size="compact"
      tone="quiet"
      streaming
    />
  ) : (
    <Prose title="Thinking" text={segment.markdown} tone="quiet" />
  );
}

/** The last lines of a thought in progress, under its closed row. */
export function ThinkingTail({ text }: { text: string }) {
  const tail = plainText(tailOf(text, 400)).trimStart();
  if (tail === "") return null;
  return (
    <View style={styles.tail}>
      <AppText kind="footnote" tone="muted">
        {tail}
      </AppText>
    </View>
  );
}

/** The provider's running count, in a leaf so nothing else follows it. */
export function ThinkingTokens() {
  const estimate = useSession(selectActiveThinkingTokensEstimate);
  return estimate === null ? null : (
    <AppText kind="footnote" tone="muted" style={shared.figures}>
      {formatThinkingTokensEstimate(estimate)}
    </AppText>
  );
}
export const ThinkingStep = memo(function ThinkingStep({
  segment,
}: {
  segment: ReasoningSegment;
}) {
  const size = useRegionValue("thinking", "size");
  const [open, toggle] = useOpenFrom(segment.id, size === "full");
  const { isStreaming, durationMs, markdown } = segment;
  const readable = markdown.trim() !== "";
  return (
    <View>
      <Line
        symbol="brain"
        title={reasoningBlockLabel(isStreaming, durationMs)}
        state={isStreaming ? "running" : null}
        figures={isStreaming ? <ThinkingTokens /> : null}
        open={readable ? open : null}
        onPress={readable ? toggle : undefined}
      >
        <ThinkingBody segment={segment} />
      </Line>
      {isStreaming && !open ? <ThinkingTail text={markdown} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  tail: {
    maxHeight: 72,
    overflow: "hidden",
    justifyContent: "flex-end",
    paddingLeft: 25,
    marginBottom: 6,
  },
});
