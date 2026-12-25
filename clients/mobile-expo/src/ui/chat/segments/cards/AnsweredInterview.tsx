import { StyleSheet, Text, View } from "react-native";
import type { InterviewReviewPage } from "@traycer/protocol/host/agent/gui/interview-review-model";
import {
  answeredQuestionModel,
  joinedValues,
  typedAnswer,
  unpagedAnswer,
} from "@/components/courier/courier-answered-question";
import type { InterviewSegment } from "@/stores/composer/chat-store";
import { Glyph } from "../../Chrome";
import { useTranscriptState } from "../context";
import { InterviewFork } from "./InterviewFork";
import { SettledCard, useCardColors, verdictOf } from "./kit";

function answerText(page: InterviewReviewPage): string | null {
  const picked = page.selectedOptionIndices.flatMap((index) => {
    const option = page.question.options.at(index);
    return option === undefined ? [] : [option.label];
  });
  const typed = typedAnswer(page);
  return joinedValues(typed === null ? picked : [...picked, typed]);
}

/** A question the turn waited on, answered or skipped. */
export function AnsweredInterview({ segment }: { segment: InterviewSegment }) {
  const colors = useCardColors();
  const { focused } = useTranscriptState();
  const model = answeredQuestionModel(segment);
  const skipped = model.outcome === "skipped";
  const first = model.pages.at(0) ?? null;
  const answer = skipped
    ? null
    : first === null
      ? unpagedAnswer(model)
      : answerText(first);
  const more = model.pages.length - 1;
  return (
    <SettledCard
      label="Question from the agent"
      kind="Question"
      verdict={verdictOf(skipped ? "skipped" : "answered")}
      subject={[
        first?.question.question ?? "Question",
        ...(answer === null ? [] : [answer]),
        ...(more > 0 ? [`and ${more} more`] : []),
      ].join(" ")}
      mono={false}
      at={null}
      link={null}
      notice={null}
    >
      {model.pages.length > 0 ? (
        model.pages.map((page, index) => (
          <Page
            key={page.question.questionId ?? index}
            page={page}
            skipped={skipped}
          />
        ))
      ) : answer === null ? null : (
        <Text selectable style={[styles.text, { color: colors.text }]}>
          {answer}
        </Text>
      )}
      {focused ? null : <InterviewFork blockId={segment.id} busy={false} />}
    </SettledCard>
  );
}

function Page({
  page,
  skipped,
}: {
  page: InterviewReviewPage;
  skipped: boolean;
}) {
  const colors = useCardColors();
  const typed = skipped ? null : typedAnswer(page);
  return (
    <View style={styles.page}>
      <Text style={[styles.question, { color: colors.text }]}>
        {page.question.question}
      </Text>
      {page.question.options.map((option, index) => (
        <Choice
          key={index}
          label={option.label}
          chosen={!skipped && page.selectedOptionIndices.includes(index)}
        />
      ))}
      {typed === null ? null : <Choice label={typed} chosen />}
    </View>
  );
}

function Choice({ label, chosen }: { label: string; chosen: boolean }) {
  const colors = useCardColors();
  return (
    <View
      accessible
      accessibilityLabel={chosen ? "Chosen: " + label : label}
      style={styles.choice}
    >
      <View style={styles.mark}>
        {chosen ? (
          <Glyph
            name="checkmark"
            fallback="check"
            size={14}
            color={colors.text}
          />
        ) : null}
      </View>
      <Text
        style={[styles.text, { color: chosen ? colors.text : colors.muted }]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 4 },
  question: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  choice: { flexDirection: "row", gap: 8 },
  mark: { width: 16, paddingTop: 3 },
  text: { fontSize: 15, lineHeight: 20, flexShrink: 1 },
});
