import type { SFSymbol } from "expo-symbols";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import {
  PLAN_PREVIEW_STEP_LIMIT,
  PLAN_STATUS_LABELS,
  planCardSubtitle,
  planFallbackMarkdown,
  planHeadline,
} from "@/components/chat/segments/plan-display";
import { segmentStepLabel } from "@/lib/chat/todo-status-tones";
import type {
  MessageSegment,
  PlanSegmentModel,
  SegmentTodoItem,
} from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { request } from "../../../create/creation";
import { AppText, haptic, PrimaryButton, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { MarkdownScreen } from "../../Markdown";
import {
  useCarryTranscript,
  useTranscript,
  useTranscriptState,
} from "../context";
import { Line, Note, ProviderMark } from "./parts";
import { publishedText } from "./published";
import { ReadCache, useRead } from "./reads";
import { useOpen } from "./store";

type Status = SegmentTodoItem["status"];
interface PlannedStep {
  readonly status: Status;
  readonly text: string;
  readonly activeForm: string | null;
}

const symbols: Record<Status, SFSymbol> = {
  completed: "checkmark.circle.fill",
  in_progress: "circle.dotted",
  pending: "circle",
  cancelled: "xmark.circle",
};

function StepRow({ step }: { step: PlannedStep }) {
  const { colors } = useAppearance();
  const over = step.status === "completed" || step.status === "cancelled";
  return (
    <View
      style={styles.step}
      accessible
      accessibilityLabel={`${segmentStepLabel(step)}, ${step.status.replace("_", " ")}`}
    >
      <Symbol
        name={symbols[step.status]}
        size={14}
        color={step.status === "in_progress" ? colors.text : colors.muted}
      />
      <AppText
        kind="subhead"
        tone={over ? "muted" : "text"}
        style={[styles.words, over && styles.struck]}
      >
        {segmentStepLabel(step)}
      </AppText>
    </View>
  );
}

type TodoSegment = Extract<MessageSegment, { kind: "todo" }>;

/** The agent's to-do list, as it last wrote it. */
export const Todos = memo(function Todos({
  segment,
}: {
  segment: TodoSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const { items } = segment;
  const done = items.filter((item) => item.status === "completed").length;
  const current = items.find((item) => item.status === "in_progress");
  return (
    <Line
      symbol="checklist"
      title={`${done} of ${items.length} done`}
      detail={current === undefined ? null : segmentStepLabel(current)}
      open={open}
      onPress={toggle}
    >
      <View style={styles.steps}>
        {items.map((item) => (
          <StepRow key={item.id} step={item} />
        ))}
      </View>
    </Line>
  );
});

function useImplement(segment: PlanSegmentModel) {
  const { sendStep } = useTranscript();
  const { canAct } = useTranscriptState();
  const offered =
    segment.planStatus === "drafting" || segment.planStatus === "ready";
  return {
    offered,
    ready: offered && canAct,
    implement: () => {
      haptic(sendStep(IMPLEMENT) ? "success" : "error");
    },
  };
}
const IMPLEMENT = "Implement the plan above.";

/** A plan the agent proposes, with its first steps. */
export const Plan = memo(function Plan({
  segment,
}: {
  segment: PlanSegmentModel;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const { offered, ready, implement } = useImplement(segment);
  const headline = planHeadline(segment, planFallbackMarkdown(segment));
  const subtitle = planCardSubtitle(segment, headline);
  const status =
    segment.planStatus === "awaiting_approval"
      ? null
      : PLAN_STATUS_LABELS[segment.planStatus];
  const hidden = segment.steps.length - PLAN_PREVIEW_STEP_LIMIT;
  return (
    <View style={[styles.plan, { backgroundColor: colors.surface }]}>
      <View style={styles.head}>
        <ProviderMark harnessId={segment.harnessId} />
        <AppText kind="footnote" tone="muted">
          {["Plan", segment.isStreaming ? "Drafting" : status]
            .filter(Boolean)
            .join(" · ")}
        </AppText>
      </View>
      <AppText kind="headline">{headline}</AppText>
      {subtitle === null ? null : (
        <AppText kind="subhead" tone="muted">
          {subtitle}
        </AppText>
      )}
      {segment.steps.slice(0, PLAN_PREVIEW_STEP_LIMIT).map((step, index) => (
        <StepRow key={step.id ?? index} step={step} />
      ))}
      {hidden > 0 ? <Note>{`${hidden} more`}</Note> : null}
      <View style={styles.actions}>
        <PrimaryButton
          kind="secondary"
          label="Read plan"
          onPress={() =>
            navigator.push({
              title: "Plan",
              render: () => carry(<PlanPage segment={segment} />),
            })
          }
        />
        {offered ? (
          <PrimaryButton
            label="Implement"
            disabled={!ready}
            onPress={implement}
          />
        ) : null}
      </View>
    </View>
  );
});

const plans = new ReadCache<string>({
  limit: 1_000_000,
  weigh: (markdown) => markdown.length + 100,
  fresh: () => null,
});

function PlanPage({ segment }: { segment: PlanSegmentModel }) {
  const { computer, taskId, chat, published } = useTranscript();
  const fallback = planFallbackMarkdown(segment);
  const [state] = useRead(
    plans,
    `${chat.id}:${segment.contentIdentity}`,
    async () => {
      const { fullContentRef } = segment;
      if (fullContentRef === null || computer.remote === null) return fallback;
      if (published !== null) {
        const { text, notice } = await publishedText(computer, published, {
          kind: "plan-content",
          sha256: fullContentRef.hash,
        });
        if (text === null) throw new Error("unavailable");
        return notice === null ? text : `*${notice}*\n\n${text}`;
      }
      const reply = await request(computer.remote, "agent.gui.getPlan", {
        epicId: taskId,
        chatId: chat.id,
        planId: segment.planId,
      });
      if (reply.markdown === null) throw new Error("unavailable");
      return reply.markdown;
    },
  );
  const text =
    state.status === "ready"
      ? state.value
      : state.status === "failed"
        ? `*Full plan content is unavailable. Showing the saved preview.*\n\n${fallback}`
        : fallback;
  return <MarkdownScreen text={text} />;
}

const styles = StyleSheet.create({
  step: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  words: { flex: 1 },
  struck: { textDecorationLine: "line-through" },
  steps: { gap: 8 },
  plan: {
    borderRadius: 16,
    borderCurve: "continuous",
    padding: 14,
    gap: 10,
    marginVertical: 6,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  actions: { flexDirection: "row", gap: 10, paddingTop: 2 },
});
