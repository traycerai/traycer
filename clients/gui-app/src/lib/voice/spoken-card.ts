import {
  VOICE_ANSWER_LIMITS,
  type VoiceAnswerCard,
  type VoiceAnswerDecision,
  type VoiceAnswerField,
  type VoiceAnswerOutcome,
  type VoiceAnsweredField,
} from "@traycer-clients/shared/host-client/voice-sessions";
import { fileEditBadgeLabel } from "@traycer/protocol/host/agent/gui/approval-text";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import type {
  ChatApprovalState,
  ChatFileEditApprovalState,
  ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatRequestFieldValue,
  ChatRequestInput,
  InterviewAnswer,
  InterviewQuestion,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { questionAllowsCustomAnswer } from "@/components/chat/segments/interview-custom-answer";
import { MORE_ON_SCREEN_LINE } from "@/lib/voice/spoken-reply";
import {
  existingApprovalActionId,
  existingInterviewActionId,
  existingRequestActionId,
  type ChatSessionState,
  type RequestDecision,
} from "@/stores/chats/chat-session-store";

/**
 * A card of the chat a call is in, as the voice reads it and as a spoken
 * answer settles it. What the voice says of one is fixed app copy and the
 * card's own words.
 */
export type SpokenCard = QuestionCard | ApprovalCard | OnScreenCard;

type CardField = ChatRequestInput["fields"][number];

export interface QuestionCard {
  readonly kind: "question";
  readonly key: string;
  readonly fields: ReadonlyArray<CardField>;
  readonly settles:
    | { readonly kind: "request"; readonly requestId: string }
    | {
        readonly kind: "interview";
        readonly blockId: string;
        readonly questions: ReadonlyArray<InterviewQuestion>;
      };
}

export interface ApprovalCard {
  readonly kind: "approval";
  readonly key: string;
  /** What it asks to do, in the same words when read out and when read back. */
  readonly asks: string;
  /** Said once after it, as it is read out; empty for nothing. */
  readonly note: string;
  /** What can be decided by voice. */
  readonly offers: ReadonlyArray<VoiceAnswerDecision>;
  readonly settles:
    | { readonly kind: "approval"; readonly approvalId: string }
    | { readonly kind: "fileEdit"; readonly approvalId: string }
    | { readonly kind: "permission"; readonly requestId: string };
}

/** A card that is only announced: it is answered on screen. */
export interface OnScreenCard {
  readonly kind: "onScreen";
  readonly key: string;
  readonly line: string;
}

/** What the voice is given to say: the words, and the question they close with. */
export interface CardLine {
  readonly text: string;
  readonly closing: string;
}

const SECRET_LINE = "There's a secret to add on screen.";
const QUESTION_ON_SCREEN_LINE = "There's a question for you on screen.";
const PLAN_ASKS = "A plan to review on screen";
const COMMAND_ON_SCREEN_LINE = "The full command is on screen.";

const DECISION_CLOSING = "Allow or deny?";
const READ_BACK_CLOSING = "Is that right?";
const TEXT_CLOSING = "What's your answer?";

/** What the voice says when no answer could be made of the person's words. */
export const NOT_CAUGHT_LINE =
  "I didn't get that. Say it again, or tap it on screen.";
/** Said ahead of the choices, the one time the voice asks again. */
export const ASK_AGAIN_LINE = "I didn't get that.";
export const LEFT_ON_SCREEN_LINE =
  "I still didn't get that. It's on screen for you.";
/** To a person who would rather not decide now. */
export const LEFT_FOR_LATER_LINE = "I'll leave it on screen.";
export const NOT_SENT_LINE = "That couldn't be sent. It's still on screen.";
/** For a card that is no longer there: someone else settled it first. */
export const NOT_SENT_GONE_LINE = "That couldn't be sent.";
export const SKIPPED_LINE = "Skipped.";

/** The most of a card's own words read in one go; the rest is on screen. */
const SPOKEN_WORDS_MAX_CHARS = 300;
const SPOKEN_PATHS_MAX = 3;

type CardState = Pick<
  ChatSessionState,
  | "access"
  | "acceptedActions"
  | "liveAssistantMessage"
  | "messages"
  | "pendingActions"
  | "pendingApprovals"
  | "pendingFileEditApprovals"
  | "pendingInterviews"
  | "pendingRequests"
  | "requestsProtocolSupported"
>;

/**
 * The cards waiting on this person, oldest first: not one still being
 * judged, one already settled, or one whose answer is on its way.
 */
export function openCards(state: CardState): ReadonlyArray<SpokenCard> {
  const canAct = state.access?.canAct === true;
  const isOwner = state.access?.role === "owner";
  const timed = [
    ...(canAct ? state.pendingApprovals : [])
      .filter((approval) => approval.reviewing === null)
      .map((approval) => ({
        at: approval.requestedAt,
        card: approvalCard(approval),
        actionId: existingApprovalActionId(state, approval.approvalId),
      })),
    ...(canAct ? state.pendingFileEditApprovals : []).map((approval) => ({
      at: approval.requestedAt,
      card: fileEditCard(approval),
      actionId: existingApprovalActionId(state, approval.approvalId),
    })),
    ...(canAct ? state.pendingInterviews : []).flatMap((interview) => {
      const questions = questionsOf(state, interview.blockId);
      if (questions === null) return [];
      return [
        {
          at: interview.requestedAt,
          card: interviewCard(interview.blockId, questions),
          actionId: existingInterviewActionId(state, interview.blockId),
        },
      ];
    }),
  ].toSorted((a, b) => a.at - b.at);
  const requests = state.requestsProtocolSupported
    ? state.pendingRequests
        .filter(
          (request) =>
            request.settlement === null &&
            (isOwner ||
              (request.kind === "input" && request.responders === "members")),
        )
        .map((request) => ({
          card: requestCard(request),
          actionId: existingRequestActionId(state, request.id),
        }))
    : [];
  return [...timed, ...requests]
    .filter(({ actionId }) => actionId === null)
    .map(({ card }) => card);
}

/** The questions of a raised interview; `null` until its block is here. */
function questionsOf(
  state: Pick<CardState, "messages" | "liveAssistantMessage">,
  blockId: string,
): ReadonlyArray<InterviewQuestion> | null {
  const inBlocks = (
    blocks: ReadonlyArray<OpenContentBlock>,
  ): ReadonlyArray<InterviewQuestion> | null => {
    for (const block of blocks) {
      if (block.type === "interview" && block.blockId === blockId) {
        return block.questions;
      }
    }
    return null;
  };
  const written = inBlocks(state.liveAssistantMessage?.blocks ?? []);
  if (written !== null) return written;
  for (const message of state.messages.toReversed()) {
    if (message.role !== "assistant") continue;
    const found = inBlocks(message.blocks);
    if (found !== null) return found;
  }
  return null;
}

type Permission = Pick<ApprovalCard, "asks" | "note" | "offers">;

function approvalCard(approval: ChatApprovalState): ApprovalCard {
  const offers: ApprovalCard["offers"] = ["allow", "deny"];
  return {
    kind: "approval",
    key: `approval:${approval.approvalId}`,
    ...(approval.kind === "plan"
      ? { asks: PLAN_ASKS, note: "", offers }
      : callPermission(approval, offers)),
    settles: { kind: "approval", approvalId: approval.approvalId },
  };
}

/**
 * What is read of a call the agent wants to make, and what can be decided on
 * it by voice, of what the card `offers`. Its description can be the agent's
 * own summary: the person hears that there is a command behind it.
 */
function callPermission(
  call: ChatApprovalState,
  offers: ApprovalCard["offers"],
): Permission {
  const asks = describedCall(call);
  const detail = deriveToolInputDetail(call.toolName, call.input);
  // Compared as it stands: a line break in a command ends one and starts
  // another, which the description on one line does not say.
  const holdsUnsaidCommand =
    detail?.kind === "command" && detail.command.trim() !== asks;
  return {
    asks: clipped(asks),
    note: holdsUnsaidCommand ? COMMAND_ON_SCREEN_LINE : "",
    offers,
  };
}

function describedCall(
  call: Pick<ChatApprovalState, "description" | "toolName">,
): string {
  const description = oneLine(call.description);
  return description.length > 0 ? description : oneLine(call.toolName);
}

function fileEditCard(approval: ChatFileEditApprovalState): ApprovalCard {
  return {
    kind: "approval",
    key: `fileEdit:${approval.approvalId}`,
    ...editPermission(approval, ["allow", "deny"]),
    settles: { kind: "fileEdit", approvalId: approval.approvalId },
  };
}

function editPermission(
  edit: ChatFileEditApprovalState,
  offers: ApprovalCard["offers"],
): Permission {
  return { asks: clipped(editedPaths(edit)), note: "", offers };
}

/** "Edit src/a.ts, src/b.ts", with a count for the paths past the first few. */
function editedPaths(approval: ChatFileEditApprovalState): string {
  const { operation, paths, toolName } = approval;
  if (paths.length === 0) return describedCall(approval);
  const more = paths.length - SPOKEN_PATHS_MAX;
  const named = paths.slice(0, SPOKEN_PATHS_MAX).join(", ");
  const counted = more > 0 ? ` and ${more} more` : "";
  return `${fileEditBadgeLabel(operation, toolName)} ${named}${counted}`;
}

function interviewCard(
  blockId: string,
  questions: ReadonlyArray<InterviewQuestion>,
): SpokenCard {
  return questionCard({
    kind: "question",
    key: `interview:${blockId}`,
    fields: questions.map((question, index) => ({
      fieldId: String(index),
      label: question.question,
      details: null,
      type: interviewFieldType(question),
      // An interview's options have no id of their own, and labels can repeat.
      options: question.options.map((option, place) => ({
        id: String(place),
        label: option.label,
        description: option.description,
        preview: null,
      })),
      allowsCustomAnswer: questionAllowsCustomAnswer(question),
      pick: null,
    })),
    settles: { kind: "interview", blockId, questions },
  });
}

function interviewFieldType(question: InterviewQuestion): CardField["type"] {
  if (question.options.length === 0 && questionAllowsCustomAnswer(question)) {
    return "text";
  }
  return question.multiSelect ? "multiChoice" : "choice";
}

function requestCard(request: ChatRequest): SpokenCard {
  const key = `request:${request.id}`;
  switch (request.kind) {
    case "secret":
      return { kind: "onScreen", key, line: SECRET_LINE };
    case "input":
      return questionCard({
        kind: "question",
        key,
        fields: request.payload.fields.map((field) =>
          field.label.trim().length === 0
            ? { ...field, label: request.payload.title ?? "" }
            : field,
        ),
        settles: { kind: "request", requestId: request.id },
      });
    case "permission": {
      const { allowScopes, approval } = request.payload;
      const offers: ApprovalCard["offers"] = [
        ...allowScopes.map((scope) => SCOPE_DECISIONS[scope]),
        "deny",
      ];
      return {
        kind: "approval",
        key,
        ...(approval.kind === "tool"
          ? callPermission(approval.card, offers)
          : editPermission(approval.card, offers)),
        settles: { kind: "permission", requestId: request.id },
      };
    }
  }
}

const SCOPE_DECISIONS: Readonly<
  Record<"once" | "chat" | "always", VoiceAnswerDecision>
> = { once: "allow", chat: "allowInChat", always: "allowAlways" };

/** A question the voice can carry whole, or one that is only announced. */
function questionCard(card: QuestionCard): SpokenCard {
  return card.fields.length > 0 && card.fields.every(isSpeakable)
    ? card
    : { kind: "onScreen", key: card.key, line: QUESTION_ON_SCREEN_LINE };
}

function isSpeakable(field: CardField): boolean {
  return (
    field.label.trim().length > 0 &&
    field.options.length <= VOICE_ANSWER_LIMITS.options &&
    field.options.every((option) => option.label.trim().length > 0) &&
    (field.options.length > 0 ||
      field.type === "text" ||
      field.allowsCustomAnswer)
  );
}

// ---- What the voice says ------------------------------------------------ //

/** The card as it is first read: what it asks, then the choices. */
export function cardReading(
  card: QuestionCard | ApprovalCard,
  fieldIndex: number,
): CardLine {
  const choices = cardChoices(card, fieldIndex);
  const asked =
    card.kind === "approval"
      ? joined([`Permission needed: ${card.asks}`, card.note])
      : clipped(oneLine(card.fields[fieldIndex].label));
  return { ...choices, text: joined([asked, choices.text]) };
}

/** The choices alone, for a person who has heard what is asked. */
export function cardChoices(
  card: QuestionCard | ApprovalCard,
  fieldIndex: number,
): CardLine {
  if (card.kind === "approval") {
    return { text: scopesText(card.offers), closing: DECISION_CLOSING };
  }
  const field = card.fields[fieldIndex];
  const own = field.pick?.text ?? null;
  const pick = own === null ? "" : `Recommended: ${clipped(oneLine(own))}`;
  if (field.type === "text" || field.options.length === 0) {
    return { text: pick, closing: TEXT_CLOSING };
  }
  const list = field.options
    .map((option, index) => {
      const recommended = field.pick?.optionIds.includes(option.id) === true;
      const mark = recommended ? ", recommended" : "";
      return `${index + 1}. ${clipped(oneLine(option.label))}${mark}`;
    })
    .join("; ");
  return {
    text: joined([`The choices are: ${list}`, pick]),
    closing: field.type === "multiChoice" ? "Which ones?" : "Which one?",
  };
}

/** The ways to allow beyond a plain yes, for a permission that offers any. */
function scopesText(offers: ReadonlyArray<VoiceAnswerDecision>): string {
  const wider = [
    ...(offers.includes("allowInChat") ? ["in this chat"] : []),
    ...(offers.includes("allowAlways") ? ["always"] : []),
  ];
  return wider.length === 0
    ? ""
    : `You can also allow it ${wider.join(", or ")}`;
}

/** What the person settled on, before it is sent. */
export type CardChoice =
  | {
      readonly kind: "value";
      readonly card: QuestionCard;
      readonly value: ChatRequestFieldValue;
    }
  | {
      readonly kind: "decision";
      readonly card: ApprovalCard;
      readonly decision: VoiceAnswerDecision;
    };

const DECISION_WORDS: Readonly<Record<VoiceAnswerDecision, string>> = {
  allow: "Allow",
  allowInChat: "Allow in this chat",
  allowAlways: "Always allow",
  deny: "Deny",
};

/** A choice in words, as it is read back and as the route is told it was. */
export function choiceWords(choice: CardChoice, fieldIndex: number): string {
  if (choice.kind === "decision") {
    return `${DECISION_WORDS[choice.decision]}: ${choice.card.asks}`;
  }
  const { options } = choice.card.fields[fieldIndex];
  const labels = choice.value.optionIds.flatMap((id) =>
    options.filter((option) => option.id === id).map(({ label }) => label),
  );
  const { text } = choice.value;
  return [...labels, ...(text === null ? [] : [text])]
    .map((part) => clipped(oneLine(part)))
    .join(", ");
}

export function readBackLine(words: string): CardLine {
  return { text: joined([words]), closing: READ_BACK_CLOSING };
}

export function sentLine(words: string): string {
  return joined([`Sent: ${words}`]);
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** The words, cut between two of them where they run long, and said to be. */
function clipped(text: string): string {
  if (text.length <= SPOKEN_WORDS_MAX_CHARS) return text;
  const cut = text.slice(0, SPOKEN_WORDS_MAX_CHARS + 1);
  const space = cut.lastIndexOf(" ");
  const kept = cut.slice(0, space > 0 ? space : SPOKEN_WORDS_MAX_CHARS);
  return `${kept}. ${MORE_ON_SCREEN_LINE}`;
}

/** Sentences in a row, each closed. */
function joined(sentences: ReadonlyArray<string>): string {
  return sentences
    .filter((sentence) => sentence.length > 0)
    .map((sentence) => (/[.!?]$/.test(sentence) ? sentence : `${sentence}.`))
    .join(" ");
}

// ---- What the route is asked, and what it answered ---------------------- //

/** The card as the answer route takes it, with the one field being asked. */
export function routedCard(
  card: QuestionCard | ApprovalCard,
  fieldIndex: number,
): VoiceAnswerCard {
  if (card.kind === "approval") {
    return {
      kind: "approval",
      title: null,
      fields: [],
      summary: card.asks.slice(0, VOICE_ANSWER_LIMITS.summary),
      candidate: null,
    };
  }
  return {
    kind: "question",
    title: null,
    fields: [routedField(card.fields[fieldIndex])],
    summary: null,
    candidate: null,
  };
}

export function routedReadBack(words: string): VoiceAnswerCard {
  return {
    kind: "confirm",
    title: null,
    fields: [],
    summary: null,
    candidate: words.slice(0, VOICE_ANSWER_LIMITS.candidate),
  };
}

const ROUTED_FIELD_ID = "field";

/**
 * The field in the route's bounds. An option goes by its number, the one it
 * was read out with: a card's own ids can be longer than the route takes.
 */
function routedField(field: CardField): VoiceAnswerField {
  const { options, pick } = field;
  const limits = VOICE_ANSWER_LIMITS;
  return {
    fieldId: ROUTED_FIELD_ID,
    label: field.label.slice(0, limits.fieldLabel),
    details: field.details?.slice(0, limits.fieldDetails) ?? null,
    type: field.type,
    options: options.map((option, index) => ({
      id: String(index + 1),
      label: option.label.slice(0, limits.optionLabel),
      description:
        option.description?.slice(0, limits.optionDescription) ?? null,
    })),
    allowsCustomAnswer: field.allowsCustomAnswer,
    pick:
      pick === null
        ? null
        : {
            optionIds: options.flatMap((option, index) =>
              pick.optionIds.includes(option.id) ? [String(index + 1)] : [],
            ),
            text: pick.text?.slice(0, limits.pickText) ?? null,
          },
  };
}

/**
 * The choice an outcome names, held to what the card offers: the route is not
 * told which decisions a card has, and may name one it does not. `null` for
 * none.
 */
export function choiceOf(
  card: QuestionCard | ApprovalCard,
  fieldIndex: number,
  outcome: AnsweringOutcome,
): CardChoice | null {
  if (card.kind === "approval") {
    return outcome.outcome === "decision" &&
      card.offers.includes(outcome.decision)
      ? { kind: "decision", card, decision: outcome.decision }
      : null;
  }
  if (outcome.outcome !== "answer") return null;
  const value = answeredValue(card.fields[fieldIndex], outcome.fields);
  return value === null ? null : { kind: "value", card, value };
}

/** The value the route's answer gives the field; `null` for one it cannot take. */
function answeredValue(
  field: CardField,
  answered: ReadonlyArray<VoiceAnsweredField>,
): ChatRequestFieldValue | null {
  const answer = answered.find(({ fieldId }) => fieldId === ROUTED_FIELD_ID);
  if (answer === undefined) return null;
  const optionIds = field.options.flatMap((option, index) =>
    answer.optionIds.includes(String(index + 1)) ? [option.id] : [],
  );
  const text = answer.text?.trim() ?? "";
  const takesText = field.type === "text" || field.allowsCustomAnswer;
  if (
    optionIds.length !== answer.optionIds.length ||
    (optionIds.length === 0 && text.length === 0) ||
    (text.length > 0 && !takesText) ||
    (field.type === "choice" &&
      optionIds.length + (text.length > 0 ? 1 : 0) > 1)
  ) {
    return null;
  }
  return { optionIds, text: text.length === 0 ? null : text };
}

/** An outcome that answers the card. */
export type AnsweringOutcome = Extract<
  VoiceAnswerOutcome,
  { outcome: "answer" | "decision" }
>;

/**
 * Whether the person hears what was understood and says yes to it before it
 * is sent: always for something allowed or denied, and for a question when
 * the answer had to be worked out from their words.
 */
export function needsReadBack(
  card: QuestionCard | ApprovalCard,
  outcome: AnsweringOutcome,
): boolean {
  return (
    card.kind === "approval" || outcome.outcome !== "answer" || !outcome.exact
  );
}

// ---- Settling ----------------------------------------------------------- //

type CardActions = Pick<
  ChatSessionState,
  | "approvalDecision"
  | "decideRequest"
  | "fileEditApprovalDecision"
  | "interviewAnswer"
  | "interviewSkip"
  | "requestAnswer"
>;

const REQUEST_DECISIONS: Readonly<
  Record<VoiceAnswerDecision, RequestDecision>
> = {
  allow: "allowOnce",
  allowInChat: "allowInChat",
  allowAlways: "allowAlways",
  deny: "deny",
};

/** Sends the decision; the action's id, or `null` when it could not go. */
export function decideCard(
  actions: CardActions,
  card: ApprovalCard,
  decision: VoiceAnswerDecision,
): string | null {
  const approved = decision !== "deny";
  switch (card.settles.kind) {
    case "approval":
      return actions.approvalDecision(card.settles.approvalId, { approved });
    case "fileEdit":
      return actions.fileEditApprovalDecision(card.settles.approvalId, {
        approved,
      });
    case "permission":
      return actions.decideRequest(
        card.settles.requestId,
        REQUEST_DECISIONS[decision],
        null,
      );
  }
}

/** Sends every field's value at once, in the fields' order. */
export function answerCard(
  actions: CardActions,
  card: QuestionCard,
  values: ReadonlyArray<ChatRequestFieldValue>,
): string | null {
  const { settles } = card;
  if (settles.kind === "request") {
    return actions.requestAnswer(
      settles.requestId,
      card.fields.map(({ fieldId }, index) => ({
        fieldId,
        value: values[index],
      })),
    );
  }
  return actions.interviewAnswer(
    settles.blockId,
    settles.questions.map((question, index) =>
      interviewAnswer(question, index, values[index]),
    ),
  );
}

export function skipCard(
  actions: CardActions,
  card: QuestionCard,
): string | null {
  return card.settles.kind === "request"
    ? actions.requestAnswer(card.settles.requestId, null)
    : actions.interviewSkip(card.settles.blockId, "Skipped by user", []);
}

function interviewAnswer(
  question: InterviewQuestion,
  questionIndex: number,
  value: ChatRequestFieldValue,
): InterviewAnswer {
  const optionIndices = value.optionIds.map(Number);
  const optionLabels = optionIndices.map(
    (index) => question.options[index].label,
  );
  return {
    questionId: question.questionId,
    question: question.question,
    values: [...optionLabels, ...(value.text === null ? [] : [value.text])],
    notes: null,
    selection: {
      questionIndex,
      optionIndices,
      optionLabels,
      customText: value.text,
    },
  };
}
