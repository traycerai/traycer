import { create } from "zustand";
import type { ChatPendingInterviewState } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenContentBlock } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  InterviewAnswer,
  InterviewQuestion,
} from "@traycer/protocol/persistence/epic/schemas";
import { courierAsksSimply } from "@traycer/protocol/host/agent/gui/courier-question-shape";
import { questionAllowsCustomAnswer } from "@/components/chat/segments/interview-custom-answer";
import {
  type DraftAnswer,
  draftToAnswerValues,
  emptyDraft,
} from "@/components/chat/segments/pending-interview/interview-draft";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useTranscriptState } from "../context";
import { useChatState, useSession } from "./session";

export type InterviewBlock = Extract<OpenContentBlock, { type: "interview" }>;

function* newestBlocks(state: ChatSessionState): Generator<OpenContentBlock> {
  const live = state.liveAssistantMessage?.blocks ?? [];
  for (let index = live.length - 1; index >= 0; index -= 1) yield live[index];
  for (let row = state.messages.length - 1; row >= 0; row -= 1) {
    const message = state.messages[row];
    if (message.role !== "assistant") continue;
    for (let index = message.blocks.length - 1; index >= 0; index -= 1)
      yield message.blocks[index];
  }
}

/** The newest question the turn waits on that this phone holds. */
export function pendingInterview(
  state: ChatSessionState,
): InterviewBlock | null {
  if (state.pendingInterviews.length === 0) return null;
  const waiting = new Set(state.pendingInterviews.map((one) => one.blockId));
  for (const block of newestBlocks(state)) {
    if (
      block.type === "interview" &&
      block.status === "streaming" &&
      waiting.has(block.blockId)
    )
      return block;
  }
  return null;
}

/**
 * Questions that hold the turn and that no row can show, oldest first, as one
 * string so an unchanged answer is the same value. On a windowed transcript a
 * missing row may only be unread, so there the host's own word decides.
 */
export function stuckInterviews(state: ChatSessionState): string {
  if (state.pendingInterviews.length === 0) return "";
  const answerable = new Set<string>();
  for (const block of newestBlocks(state)) {
    if (block.type === "interview" && block.status === "streaming")
      answerable.add(block.blockId);
  }
  const judged = state.transcriptDerived?.interviewAnswerability ?? null;
  const stuck = (one: ChatPendingInterviewState) =>
    !answerable.has(one.blockId) &&
    (judged === null ||
      judged.some(
        (entry) => entry.blockId === one.blockId && entry.ordinal === null,
      ));
  return state.pendingInterviews
    .filter(stuck)
    .sort((left, right) => left.requestedAt - right.requestedAt)
    .map((one) => one.blockId)
    .join("\n");
}

/** An answer or a skip for this question is on its way. */
export function interviewBusy(
  state: ChatSessionState,
  blockId: string,
): boolean {
  return [
    ...Object.values(state.pendingActions),
    ...Object.values(state.acceptedActions),
  ].some((action) => action.interviewBlockId === blockId);
}

/** A question with no options and no free text cannot be answered at all. */
export function isAnswerable(questions: readonly InterviewQuestion[]): boolean {
  return (
    questions.length > 0 &&
    questions.every(
      (question) =>
        question.options.length > 0 || questionAllowsCustomAnswer(question),
    )
  );
}

/** The answers as the host records them, with which options were tapped. */
export function interviewAnswers(
  questions: readonly InterviewQuestion[],
  drafts: readonly DraftAnswer[],
): InterviewAnswer[] {
  return questions.map((question, index) => {
    const draft = drafts[index] ?? emptyDraft();
    const custom = draft.otherSelected && questionAllowsCustomAnswer(question);
    const optionIndices = [...draft.selected].filter(
      (option) => option >= 0 && option < question.options.length,
    );
    return {
      questionId: question.questionId,
      question: question.question,
      values: [...draftToAnswerValues(draft, question)],
      notes: null,
      selection:
        !draft.selectionEvidenceExact || (optionIndices.length === 0 && !custom)
          ? null
          : {
              questionIndex: index,
              optionIndices,
              optionLabels: optionIndices.map(
                (option) => question.options[option].label,
              ),
              customText: custom ? draft.otherText.trim() || null : null,
            },
    };
  });
}

/** The question the person chose to answer in the full card, by block id. */
export const useFullCard = create<{ readonly blockId: string | null }>()(
  () => ({ blockId: null }),
);

/**
 * Whether the pending question is asked as one tap: a bot's single choice in
 * the focused view. Then the message field stays, so the person can write
 * instead of picking.
 */
export function useAsksSimply(block: InterviewBlock | null): boolean {
  const { focused } = useTranscriptState();
  const full = useFullCard((state) => state.blockId);
  const running = useChatState(
    useSession(),
    (state) => state.activeTurn !== null,
    false,
  );
  return (
    block !== null &&
    focused &&
    running &&
    full !== block.blockId &&
    courierAsksSimply(block.questions)
  );
}

/** The full question card stands where the message field is. */
export function useFieldReplaced(): boolean {
  const block = useChatState(useSession(), pendingInterview, null);
  const simple = useAsksSimply(block);
  return block !== null && !simple;
}
