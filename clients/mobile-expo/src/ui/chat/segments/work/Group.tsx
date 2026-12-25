import type { SFSymbol } from "expo-symbols";
import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  activityChildLabel,
  type ActivityGroupDetailSegment,
  type ActivityGroupModel,
  hidesSoleReasoningHeader,
  isReasoningOnlyRun,
} from "@/components/chat/chat-activity-groups";
import { useRegionValue } from "@/lib/layout-overrides";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { Paged } from "./Paged";
import { Line, Rail } from "./parts";
import { Step } from "./Step";
import { useOpenFrom } from "./store";
import { ThinkingBody, ThinkingTail, ThinkingTokens } from "./Thinking";

/** A run of work as one line. It opens to its steps in place. */
export const ActivityGroup = memo(function ActivityGroup({
  group,
}: {
  group: ActivityGroupModel;
}) {
  const { segments, isActive } = group;
  const reasoning = isReasoningOnlyRun(segments);
  const size = useRegionValue(reasoning ? "thinking" : "toolActivity", "size");
  const [open, toggle] = useOpenFrom(group.id, size === "full");
  const { colors } = useAppearance();
  const lone = hidesSoleReasoningHeader(segments) ? segments[0] : null;
  const thought = lone?.kind === "reasoning" ? lone : null;
  const readable = thought === null || thought.markdown.trim() !== "";
  const verdict = verdictOf(segments);
  return (
    <View>
      <Line
        quiet
        symbol={
          verdict === "allowed"
            ? "checkmark"
            : verdict === "denied"
              ? "xmark"
              : reasoning
                ? "brain"
                : ("wrench.and.screwdriver" satisfies SFSymbol)
        }
        tint={
          verdict === "allowed"
            ? colors.success
            : verdict === "denied"
              ? colors.error
              : undefined
        }
        title={group.label}
        state={isActive ? "running" : null}
        from={group.activeStartedAt}
        figures={thought?.isStreaming ? <ThinkingTokens /> : null}
        open={readable ? open : null}
        onPress={readable ? toggle : undefined}
      >
        {thought === null ? (
          <Steps segments={segments} active={isActive} />
        ) : (
          <ThinkingBody segment={thought} />
        )}
      </Line>
      {isActive && !open ? <LiveSteps segments={segments} /> : null}
    </View>
  );
});

function verdictOf(
  segments: readonly ActivityGroupDetailSegment[],
): "allowed" | "denied" | null {
  let approved: boolean | null = null;
  for (const segment of segments) {
    if (segment.kind !== "approval" || segment.decision === null) return null;
    if (approved !== null && approved !== segment.decision.approved)
      return null;
    approved = segment.decision.approved;
  }
  return approved === null ? null : approved ? "allowed" : "denied";
}

const LIVE_STEPS = 3;

/** The newest steps of a run in progress, under its closed row. */
function LiveSteps({
  segments,
}: {
  segments: readonly ActivityGroupDetailSegment[];
}) {
  const newest = segments.at(-1);
  if (newest?.kind === "reasoning" && newest.isStreaming)
    return <ThinkingTail text={newest.markdown} />;
  if (segments.length < 2) return null;
  return (
    <View style={styles.live}>
      {segments.slice(-LIVE_STEPS).map((segment) => (
        <AppText
          key={segment.id}
          kind="footnote"
          tone="muted"
          numberOfLines={1}
        >
          {activityChildLabel(segment)}
        </AppText>
      ))}
    </View>
  );
}

const idOfStep = ({ id }: ActivityGroupDetailSegment) => id;

/** A finished run reads from its start and a live one from its end. */
function Steps({
  segments,
  active,
}: {
  segments: readonly ActivityGroupDetailSegment[];
  active: boolean;
}) {
  const [fromEnd] = useState(active);
  return (
    <Rail>
      <Paged items={segments} idOf={idOfStep} size={40} fromEnd={fromEnd}>
        {(segment) => <Step segment={segment} />}
      </Paged>
    </Rail>
  );
}

const styles = StyleSheet.create({
  live: { paddingLeft: 25, paddingBottom: 6, gap: 3 },
});
