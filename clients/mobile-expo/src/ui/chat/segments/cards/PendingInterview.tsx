import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { InterviewAnswer } from "@traycer/protocol/persistence/epic/schemas";
import { questionAllowsCustomAnswer } from "@/components/chat/segments/interview-custom-answer";
import {
  type DraftAnswer,
  draftHasContent,
  draftHasState,
  draftsFromStoredAnswers,
  draftToStoredAnswer,
  emptyDraft,
  replaceDraftAt,
} from "@/components/chat/segments/pending-interview/interview-draft";
import {
  readInterviewDraftSnapshot,
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { selection } from "../../Chrome";
import { useTranscript, useTranscriptState } from "../context";
import { AnswerField, Group, Option, Separator } from "./choices";
import { InterviewFork } from "./InterviewFork";
import {
  Ask,
  Buttons,
  CardButton,
  commit,
  OpenCard,
  refused,
  useCardColors,
} from "./kit";
import {
  type InterviewBlock,
  interviewAnswers,
  interviewBusy,
  isAnswerable,
  useFullCard,
} from "./pending";
import { Pager } from "./Pager";
import { useChatState, useSession } from "./session";

/** How long a tapped answer shows its mark before the card moves on. */
const advanceDelay = 110;

function useActions(blockId: string) {
  const { canAct } = useTranscriptState();
  const session = useSession();
  const busy = useChatState(
    session,
    (state) => interviewBusy(state, blockId),
    false,
  );
  const sent = (id: string | null | undefined) => {
    commit();
    if (id === null || id === undefined) refused();
  };
  return {
    busy,
    disabled: !canAct || busy,
    answer: (answers: readonly InterviewAnswer[]) =>
      sent(session?.store.getState().interviewAnswer(blockId, answers)),
    skip: (drafts: readonly InterviewAnswer[]) =>
      sent(
        session?.store
          .getState()
          .interviewSkip(blockId, "Skipped by user", drafts),
      ),
  };
}

/** One question with one answer from a list: a tap answers it. */
export function SimpleInterview({ block }: { block: InterviewBlock }) {
  const { busy, disabled, answer, skip } = useActions(block.blockId);
  const [picked, setPicked] = useState<number | null>(null);
  const question = block.questions[0];
  return (
    <OpenCard
      label="Question from the agent"
      kind="Question"
      waiting
      at={null}
      aside={null}
      footer={
        <Buttons
          main={null}
          others={
            <>
              {questionAllowsCustomAnswer(question) ? (
                <CardButton
                  label="Something else"
                  look="secondary"
                  symbol={null}
                  busy={false}
                  disabled={disabled}
                  press={() => {
                    selection();
                    useFullCard.setState({ blockId: block.blockId });
                  }}
                />
              ) : null}
              <CardButton
                label="Skip"
                look="plain"
                symbol={null}
                busy={busy && picked === null}
                disabled={disabled}
                press={() => skip([])}
              />
            </>
          }
        />
      }
    >
      <Ask>{question.question}</Ask>
      <Group>
        {question.options.map((option, index) => (
          <View key={index}>
            {index === 0 ? null : <Separator />}
            <Option
              label={option.label}
              description={
                option.description === option.label ? null : option.description
              }
              preview={null}
              selected={busy && picked === index}
              several={false}
              recommended={false}
              disabled={disabled}
              press={() => {
                setPicked(index);
                answer([
                  {
                    questionId: question.questionId,
                    question: question.question,
                    values: [option.label],
                    notes: null,
                    selection: {
                      questionIndex: 0,
                      optionIndices: [index],
                      optionLabels: [option.label],
                      customText: null,
                    },
                  },
                ]);
              }}
            />
          </View>
        ))}
      </Group>
    </OpenCard>
  );
}

/** Every other question the turn waits on, one page per question. */
export function FullInterview({ block }: { block: InterviewBlock }) {
  const colors = useCardColors();
  const { taskId, chat } = useTranscript();
  const { busy, disabled, answer, skip } = useActions(block.blockId);
  const [pressed, setPressed] = useState<"send" | "skip" | null>(null);
  const [typing, setTyping] = useState(false);
  const { blockId, questions } = block;
  const address = useMemo(
    () => ({ epicId: taskId, chatId: chat.id }),
    [taskId, chat.id],
  );
  const stored = useInterviewDraftStore((state) =>
    selectInterviewDraft(state.draftsByAddress, address, blockId),
  );
  const drafts = useMemo(
    () => draftsFromStoredAnswers(stored?.answers, questions),
    [questions, stored],
  );
  const last = questions.length - 1;
  const clamp = (index: number) => Math.min(Math.max(index, 0), last);
  const page = clamp(stored?.pageIndex ?? 0);
  const question = questions[page];
  const draft = drafts[page] ?? emptyDraft();

  // An untouched question writes nothing, so it never outranks a later delete.
  const save = (nextPage: number, next: readonly DraftAnswer[]) => {
    const store = useInterviewDraftStore.getState();
    if (nextPage === 0 && !next.some(draftHasState)) {
      store.clearDraft(address, blockId);
      return;
    }
    store.saveDraft(address, blockId, {
      pageIndex: nextPage,
      answers: next.map((one, index) =>
        draftToStoredAnswer(one, questions[index]),
      ),
    });
  };
  const change = (next: DraftAnswer) =>
    save(page, replaceDraftAt(drafts, page, next));
  const turn = (next: number) => {
    if (busy || clamp(next) === page) return;
    selection();
    setTyping(false);
    save(clamp(next), drafts);
  };
  const submit = (from: readonly DraftAnswer[]) => {
    if (disabled || !isAnswerable(questions)) return;
    setPressed("send");
    answer(interviewAnswers(questions, from));
  };

  // The timer runs after this render is gone, so it calls through a ref that
  // always holds the current one, and reads the draft as it is stored then.
  const advance = useRef<(from: number, option: number) => void>(
    () => undefined,
  );
  useEffect(() => {
    advance.current = (from, option) => {
      if (busy) return;
      const now = readInterviewDraftSnapshot(address, blockId);
      const latest = draftsFromStoredAnswers(now?.answers, questions);
      if (
        clamp(now?.pageIndex ?? 0) !== from ||
        latest[from]?.selected.has(option) !== true
      )
        return;
      if (from >= last) submit(latest);
      else save(from + 1, latest);
    };
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stopTimer, []);

  if (question === undefined) return null;
  const custom = questionAllowsCustomAnswer(question);
  const pick = (option: number) => {
    stopTimer();
    if (question.multiSelect) {
      const selected = new Set(draft.selected);
      if (!selected.delete(option)) selected.add(option);
      change({ ...draft, selected, selectionEvidenceExact: true });
      return;
    }
    setTyping(false);
    change({
      ...draft,
      selected: new Set([option]),
      selectionEvidenceExact: true,
      otherSelected: false,
    });
    timer.current = setTimeout(
      () => advance.current(page, option),
      advanceDelay,
    );
  };
  const field = (label: string, focus: boolean) => (
    <AnswerField
      label={label}
      value={draft.otherText}
      placeholder="Type your answer…"
      disabled={disabled}
      autoFocus={focus}
      change={(otherText) =>
        change({ ...draft, otherText, otherSelected: true })
      }
    />
  );
  return (
    <OpenCard
      label="Question from the agent"
      kind={question.header || "Question"}
      waiting
      at={null}
      aside={
        questions.length > 1 ? (
          <Pager page={page} count={questions.length} turn={turn} />
        ) : null
      }
      footer={
        <Buttons
          main={
            page < last ? (
              <CardButton
                label="Next"
                look="primary"
                symbol={null}
                busy={false}
                disabled={disabled}
                press={() => turn(page + 1)}
              />
            ) : (
              <CardButton
                label="Submit"
                look="primary"
                symbol={null}
                busy={busy && pressed === "send"}
                disabled={disabled || !isAnswerable(questions)}
                press={() => {
                  stopTimer();
                  submit(drafts);
                }}
              />
            )
          }
          others={
            <CardButton
              label="Skip"
              look="plain"
              symbol={null}
              busy={busy && pressed === "skip"}
              disabled={disabled}
              press={() => {
                stopTimer();
                setPressed("skip");
                skip(
                  interviewAnswers(questions, drafts).filter(
                    (one) => one.values.length > 0,
                  ),
                );
              }}
            />
          }
        />
      }
    >
      <Ask>{question.question}</Ask>
      {question.options.length === 0 ? (
        custom ? (
          field(question.question, false)
        ) : null
      ) : (
        <>
          <Group>
            {question.options.map((option, index) => (
              <View key={index}>
                {index === 0 ? null : <Separator />}
                <Option
                  label={option.label}
                  description={option.description}
                  preview={option.preview}
                  selected={draft.selected.has(index)}
                  several={question.multiSelect}
                  recommended={false}
                  disabled={disabled}
                  press={() => pick(index)}
                />
              </View>
            ))}
            {custom ? (
              <>
                <Separator />
                <Option
                  label="Other"
                  description={null}
                  preview={null}
                  selected={draft.otherSelected}
                  several={question.multiSelect}
                  recommended={false}
                  disabled={disabled}
                  press={() => {
                    stopTimer();
                    const otherSelected = !(
                      question.multiSelect && draft.otherSelected
                    );
                    setTyping(otherSelected);
                    change({
                      ...draft,
                      otherSelected,
                      selected: question.multiSelect
                        ? draft.selected
                        : new Set(),
                    });
                  }}
                />
              </>
            ) : null}
          </Group>
          {custom && draft.otherSelected ? field("Other", typing) : null}
        </>
      )}
      {questions.length > 1 ? (
        <Text style={[styles.count, { color: colors.muted }]}>
          {`${drafts.filter(draftHasContent).length} of ${questions.length} answered`}
        </Text>
      ) : null}
      <InterviewFork blockId={blockId} busy={busy} />
    </OpenCard>
  );
}

const styles = StyleSheet.create({ count: { fontSize: 13, lineHeight: 18 } });
