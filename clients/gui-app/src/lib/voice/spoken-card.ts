import {
  VOICE_ANSWER_LIMITS,
  type VoiceAnswerCard,
  type VoiceAnswerDecision,
  type VoiceAnswerField,
  type VoiceAnswerOutcome,
  type VoiceAnsweredField,
} from "@traycer-clients/shared/host-client/voice-sessions";
import {
  askedPost,
  fileEditBadgeLabel,
} from "@traycer/protocol/host/agent/gui/approval-text";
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
  ToolInputDetail,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import { questionAllowsCustomAnswer } from "@/components/chat/segments/interview-custom-answer";
import {
  listeningAsk,
  listeningVolume,
} from "@/components/chat/segments/request-card-text";
import { relayedPermissionPlace } from "@/lib/chats/relayed-permission-place";
import { wereSaid } from "@/lib/voice/said-words";
import { canBeHeardWhole } from "@/lib/voice/spoken-length";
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
type CardOption = CardField["options"][number];

type AskedQuestion = Pick<InterviewQuestion, "questionId" | "question">;

export interface QuestionCard {
  readonly kind: "question";
  readonly key: string;
  readonly fields: ReadonlyArray<CardField>;
  readonly settles:
    | { readonly kind: "request"; readonly requestId: string }
    | {
        readonly kind: "interview";
        readonly blockId: string;
        /**
         * What an answer names each question by. The rest of it is not kept:
         * the chat's two views do not carry the same, and a card that differs
         * is read again.
         */
        readonly questions: ReadonlyArray<AskedQuestion>;
      };
}

export interface ApprovalCard {
  readonly kind: "approval";
  readonly key: string;
  readonly from?: string;
  /** What it asks to do, in the same words when read out and when read back. */
  readonly asks: string;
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
  readonly line: CardLine;
}

/** What the voice is given to say: the words, and what they close with. */
export interface CardLine {
  readonly text: string;
  readonly closing: string;
}

const SECRET_LINE = onScreen("There's a secret to add");
const QUESTION_ON_SCREEN_LINE = onScreen("There's a question for you");
const APPROVAL_ON_SCREEN_LINE = onScreen("There's something to approve");
const PLAN_ASKS = "A plan to review on screen";
/** For a command that is not said and that nothing else describes. */
const COMMAND_ASKS = "Run a command";
const COMMAND_LEAD = "The command is";
const COMMAND_ON_SCREEN_LINE = "The full command is on screen.";
/** A command that can be said: short, and of plain words. A sign can be lost as it is said. */
const SAYABLE_COMMAND_RE = /^[A-Za-z0-9 ]{1,60}$/;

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
const SKIP_WORDS = "Skip this question";
const LEAVE_WORDS = "Leave it on screen";

/** The most of a card's own words read in one go; the rest is on screen. */
const SPOKEN_WORDS_MAX_CHARS = 300;
const SPOKEN_PATHS_MAX = 3;
/** Something to say, and so to be heard. */
const HAS_WORDS_RE = /[\p{L}\p{N}]/u;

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

export interface HoldingCard {
  readonly key: string;
  readonly answering: boolean;
}

/** Published human gates, in the order the host raised them. Keep an already
 * observed gate until the host drops its key, even if its turn stops running. */
export function holdingCards(
  state: CardState & Pick<ChatSessionState, "activeTurn">,
  kept: ReadonlySet<string>,
): ReadonlyArray<HoldingCard> {
  if (!state.requestsProtocolSupported && kept.size === 0) return [];
  // Older peers carry async permission requests in the approval arrays too.
  const running =
    state.requestsProtocolSupported &&
    (state.activeTurn?.status === "running" ||
      state.activeTurn?.status === "starting");
  return [
    ...state.pendingApprovals.flatMap((approval) => {
      const key = `approval:${approval.approvalId}`;
      if (
        !kept.has(key) &&
        !(running && approval.kind !== "plan" && approval.reviewing === null)
      )
        return [];
      return [
        {
          key,
          at: approval.requestedAt,
          answering:
            existingApprovalActionId(state, approval.approvalId) !== null,
        },
      ];
    }),
    ...state.pendingFileEditApprovals.flatMap((approval) => {
      const key = `fileEdit:${approval.approvalId}`;
      if (!kept.has(key) && !running) return [];
      return [
        {
          key,
          at: approval.requestedAt,
          answering:
            existingApprovalActionId(state, approval.approvalId) !== null,
        },
      ];
    }),
    ...state.pendingInterviews.flatMap(({ blockId, requestedAt }) => {
      const key = interviewCardKey(blockId);
      // An interview on a retired session refuses a send instead of holding it.
      if (!kept.has(key) && !state.requestsProtocolSupported) return [];
      return [
        {
          key,
          at: requestedAt,
          answering: existingInterviewActionId(state, blockId) !== null,
        },
      ];
    }),
  ].sort((a, b) => a.at - b.at);
}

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

function approvalCard(approval: ChatApprovalState): SpokenCard {
  return sayableApproval({
    kind: "approval",
    key: `approval:${approval.approvalId}`,
    asks:
      approval.kind === "plan"
        ? PLAN_ASKS
        : readCall(
            approval,
            deriveToolInputDetail(approval.toolName, approval.input),
          ),
    offers: ["allow", "deny"],
    settles: { kind: "approval", approvalId: approval.approvalId },
  });
}

/** An approval that can be heard whole, or one that is only announced. */
function sayableApproval(card: ApprovalCard): SpokenCard {
  return HAS_WORDS_RE.test(card.asks) && canBeHeardWhole(card.asks)
    ? card
    : { kind: "onScreen", key: card.key, line: APPROVAL_ON_SCREEN_LINE };
}

/**
 * The call by its description, which can be the agent's own summary, and then
 * the command behind it, or that there is one.
 */
function readCall(
  call: ChatApprovalState,
  detail: ToolInputDetail | null,
): string {
  const described = describedCall(call);
  if (detail?.kind !== "command") return clipped(described);
  const command = oneLine(detail.command);
  const isSayable = SAYABLE_COMMAND_RE.test(detail.command.trim());
  const purpose = clipped(purposeOf(described, command, isSayable));
  const isDescribed = HAS_WORDS_RE.test(purpose);
  if (!isSayable) {
    return joined([
      isDescribed ? purpose : COMMAND_ASKS,
      COMMAND_ON_SCREEN_LINE,
    ]);
  }
  return isDescribed
    ? joined([purpose, `${COMMAND_LEAD} ${command}`])
    : command;
}

/**
 * What a description says beside the command itself; empty for nothing. Some
 * agents describe a command by itself, or put it after its purpose, and some
 * cut it short. "Check git status" says what it does all the same.
 */
function purposeOf(
  described: string,
  command: string,
  isSayable: boolean,
): string {
  if (begins(command, described.replace(/…$/, ""))) return "";
  if (!isSayable) return withoutCommand(described, command);
  const tail = `: ${command}`;
  return described.endsWith(tail)
    ? described.slice(0, -tail.length)
    : described;
}

/** Whether a command starts so; one that starts a sentence can have a capital. */
function begins(command: string, start: string): boolean {
  return command.toLowerCase().startsWith(start.toLowerCase());
}

/** What sets a command apart from the words before it, and from those after. */
const BEFORE_COMMAND_RE = /[\s([{<"'`“‘:;,\p{Pd}]+$/u;
const AFTER_COMMAND_RE = /^[)\]}>"'`”’]+/u;

/**
 * A description without the command wherever it holds it, or the start of it
 * where the description is cut short: a sign of it can be lost as it is said.
 */
function withoutCommand(described: string, command: string): string {
  const kept = described.replace(/…$/, "");
  const cutShortFrom =
    kept === described
      ? undefined
      : Array.from(kept.matchAll(/(?<![^\s([{<"'`“‘])\S/gu))
          .map(({ index }) => index)
          .find((at) => begins(command, kept.slice(at)));
  const full =
    cutShortFrom === undefined
      ? described
      : kept.slice(0, cutShortFrom) + command;
  const literally = command.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const [first, ...others] = full.split(new RegExp(literally, "iu"));
  return others
    .reduce(
      (before, after) =>
        before.replace(BEFORE_COMMAND_RE, "") +
        after.replace(AFTER_COMMAND_RE, ""),
      first,
    )
    .replace(/^[\s:;,\p{Pd}]+/u, "");
}

function describedCall(
  call: Pick<ChatApprovalState, "description" | "toolName">,
): string {
  const description = oneLine(call.description);
  return description.length > 0 ? description : oneLine(call.toolName);
}

function fileEditCard(approval: ChatFileEditApprovalState): SpokenCard {
  return sayableApproval({
    kind: "approval",
    key: `fileEdit:${approval.approvalId}`,
    asks: readEdit(approval),
    offers: ["allow", "deny"],
    settles: { kind: "fileEdit", approvalId: approval.approvalId },
  });
}

/**
 * The edit by its paths, and the count of those there is no room for. The
 * first is said however long it is.
 */
function readEdit(edit: ChatFileEditApprovalState): string {
  const { operation, paths, toolName } = edit;
  if (paths.length === 0) return clipped(describedCall(edit));
  const [first, ...rest] = paths;
  const named = [`${fileEditBadgeLabel(operation, toolName)} ${first}`];
  for (const path of rest.slice(0, SPOKEN_PATHS_MAX - 1)) {
    if ([...named, path].join(", ").length > SPOKEN_WORDS_MAX_CHARS) break;
    named.push(path);
  }
  const more = paths.length - named.length;
  const said = named.join(", ");
  return more === 0 ? said : `${said} and ${more} more, on screen`;
}

export function interviewCardKey(blockId: string): string {
  return `interview:${blockId}`;
}

function interviewCard(
  blockId: string,
  questions: ReadonlyArray<InterviewQuestion>,
): SpokenCard {
  return questionCard({
    kind: "question",
    key: interviewCardKey(blockId),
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
    settles: {
      kind: "interview",
      blockId,
      questions: questions.map(({ questionId, question }) => ({
        questionId,
        question,
      })),
    },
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
    case "permission":
      return requestApprovalCard(request, key);
  }
}

function requestApprovalCard(
  request: Extract<ChatRequest, { kind: "permission" }>,
  key: string,
): SpokenCard {
  const { allowScopes, relayed } = request.payload;
  const asks = readPermission(request.payload);
  if (asks === null) {
    return { kind: "onScreen", key, line: APPROVAL_ON_SCREEN_LINE };
  }
  return sayableApproval({
    kind: "approval",
    key,
    ...(relayed === undefined
      ? {}
      : { from: relayedPermissionPlace(relayed.source) }),
    asks,
    offers:
      relayed === undefined
        ? [...allowScopes.map((scope) => SCOPE_DECISIONS[scope]), "deny"]
        : ["allow", "deny"],
    settles: { kind: "permission", requestId: request.id },
  });
}

function readPermission(
  payload: Extract<ChatRequest, { kind: "permission" }>["payload"],
): string | null {
  const { relayed } = payload;
  const { approval } = relayed ?? payload;
  const change = relayed?.change;
  if (change !== undefined) {
    const { toolName, description } = approval.card;
    const post =
      change.provider === "jira" ? askedPost(toolName, description) : null;
    return clipped(
      oneLine(`${change.question} ${post?.sends ?? change.subject}`),
    );
  }
  const listening = relayed?.listening;
  if (listening !== undefined) {
    return clipped(
      oneLine(joined([listeningAsk(listening), listeningVolume(listening)])),
    );
  }
  if (approval.kind === "fileEdit") return readEdit(approval.card);
  const detail = deriveToolInputDetail(
    approval.card.toolName,
    approval.card.input,
  );
  if (
    relayed !== undefined &&
    detail?.kind === "command" &&
    !SAYABLE_COMMAND_RE.test(detail.command.trim())
  ) {
    return null;
  }
  return readCall(approval.card, detail);
}

const SCOPE_DECISIONS: Readonly<
  Record<"once" | "chat" | "always", VoiceAnswerDecision>
> = { once: "allow", chat: "allowInChat", always: "allowAlways" };

/** A question the voice can carry whole, or one that is only announced. */
function questionCard(card: QuestionCard): SpokenCard {
  const canBeHeard = (_: CardField, index: number): boolean =>
    canBeHeardWhole(cardReading(card, index).text);
  return card.fields.length > 0 &&
    card.fields.every(isSpeakable) &&
    card.fields.every(canBeHeard)
    ? card
    : { kind: "onScreen", key: card.key, line: QUESTION_ON_SCREEN_LINE };
}

function isSpeakable(field: CardField): boolean {
  return (
    HAS_WORDS_RE.test(field.label) &&
    field.options.length <= VOICE_ANSWER_LIMITS.options &&
    field.options.every((option) => HAS_WORDS_RE.test(option.label)) &&
    (field.options.length > 0 ||
      field.type === "text" ||
      field.allowsCustomAnswer)
  );
}

// ---- What the voice says ------------------------------------------------ //

function onScreen(what: string): CardLine {
  return { text: what, closing: "on screen." };
}

/** Where to find a card the voice could not be heard to read. */
export function onScreenLine(card: QuestionCard | ApprovalCard): CardLine {
  return card.kind === "approval"
    ? APPROVAL_ON_SCREEN_LINE
    : QUESTION_ON_SCREEN_LINE;
}

/** The card as it is first read: what it asks, then the choices. */
export function cardReading(
  card: QuestionCard | ApprovalCard,
  fieldIndex: number,
): CardLine {
  const choices = cardChoices(card, fieldIndex);
  if (card.kind === "approval") {
    return {
      ...choices,
      text: joined([
        card.from ?? "",
        `Permission needed: ${card.asks}`,
        choices.text,
      ]),
    };
  }
  const label = clipped(oneLine(card.fields[fieldIndex].label));
  return { ...choices, text: joined([label, choices.text]) };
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
  const ownPick = field.pick?.text ?? null;
  const pick =
    ownPick === null ? "" : `Recommended: ${clipped(oneLine(ownPick))}`;
  if (field.type === "text" || field.options.length === 0) {
    return { text: pick, closing: TEXT_CLOSING };
  }
  const list = field.options
    .map((option, index) => {
      const recommended = field.pick?.optionIds.includes(option.id) === true;
      return `${index + 1}. ${spokenLabel(option)}${recommended ? ", recommended" : ""}`;
    })
    .join("; ");
  return {
    text: joined([`The choices are: ${list}`, pick]),
    closing: field.type === "multiChoice" ? "Which ones?" : "Which one?",
  };
}

function spokenLabel({ label }: Pick<CardOption, "label">): string {
  return clipped(oneLine(label));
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
    }
  | {
      readonly kind: "skip";
      readonly card: QuestionCard | ApprovalCard;
    };

const DECISION_WORDS: Readonly<Record<VoiceAnswerDecision, string>> = {
  allow: "Allow",
  allowInChat: "Allow in this chat",
  allowAlways: "Always allow",
  deny: "Deny",
};

/** A choice in words, as it is read back and as the route is told it was. */
export function choiceWords(choice: CardChoice, fieldIndex: number): string {
  switch (choice.kind) {
    case "decision": {
      const words = `${DECISION_WORDS[choice.decision]}: ${choice.card.asks}`;
      return choice.card.from === undefined
        ? words
        : joined([choice.card.from, words]);
    }
    case "skip":
      return choice.card.kind === "question" ? SKIP_WORDS : LEAVE_WORDS;
    case "value":
      return valueParts(choice.value, choice.card.fields[fieldIndex]).join(
        ", ",
      );
  }
}

/** Each option chosen, and then the person's own words. */
function valueParts(
  { optionIds, text }: ChatRequestFieldValue,
  { options }: CardField,
): ReadonlyArray<string> {
  const chosen = options.flatMap((option, place) =>
    optionIds.includes(option.id) ? [optionWords(options, place)] : [],
  );
  return text === null ? chosen : [...chosen, ...ownWords(oneLine(text))];
}

/** Of a longer answer in the person's own words, how much is read back to them. */
const FIRST_WORDS_MAX_CHARS = 100;

/**
 * An answer in the person's own words, whole where it is short. Of a longer one
 * they hear how it begins and how long it is: it is on no screen yet, so a part
 * cut off without a word would go unnoticed.
 */
function ownWords(text: string): ReadonlyArray<string> {
  if (text.length <= SPOKEN_WORDS_MAX_CHARS) return [text];
  const begins = cutBetweenWords(text, FIRST_WORDS_MAX_CHARS);
  return [
    begins.replace(/[\s.,;:!?]+$/u, ""),
    `and so on, for about ${lengthInWords(text)}`,
  ];
}

/** Words, or characters in a script that puts no spaces between them. */
function lengthInWords(text: string): string {
  const words = text.split(" ").length;
  const [count, unit] =
    text.length > words * 20 ? [text.length, "characters"] : [words, "words"];
  return `${Math.round(count / 10) * 10} ${unit}`;
}

/**
 * An option by its label, and by its number too where another can sound the
 * same: a sign may be left out as it is said, so "C++" sounds like "C#".
 */
function optionWords(
  options: ReadonlyArray<CardOption>,
  place: number,
): string {
  const label = spokenLabel(options[place]);
  const alike = options.filter(
    (option) => soundOf(spokenLabel(option)) === soundOf(label),
  );
  return alike.length > 1 ? `Option ${place + 1}, ${label}` : label;
}

function soundOf(label: string): string {
  return label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}

export function readBackLine(choice: CardChoice, fieldIndex: number): CardLine {
  return {
    text: joined([choiceWords(choice, fieldIndex)]),
    closing: READ_BACK_CLOSING,
  };
}

/** All the voice is given of a line, after what leads it in, if anything. */
export function lineText({ text, closing }: CardLine, lead: string): string {
  return [lead, text, closing].filter((part) => part.length > 0).join(" ");
}

export function sentLine(words: string): string {
  return joined([`Sent: ${words}`]);
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** The words, cut where they run long, and said to be. */
function clipped(text: string): string {
  return text.length <= SPOKEN_WORDS_MAX_CHARS
    ? text
    : `${cutBetweenWords(text, SPOKEN_WORDS_MAX_CHARS)}. ${MORE_ON_SCREEN_LINE}`;
}

/** The start of a longer text, up to a space unless that loses most of it. */
function cutBetweenWords(text: string, max: number): string {
  const space = text.lastIndexOf(" ", max);
  return text.slice(0, space > max / 2 ? space : max);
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
 * The choice an outcome names for what the person `said`, held to what the
 * card offers: the route is not told which decisions a card has, and may name
 * one it does not. `null` for none.
 */
export function choiceOf(
  card: QuestionCard | ApprovalCard,
  fieldIndex: number,
  said: string,
  outcome: AnsweringOutcome,
): CardChoice | null {
  if (card.kind === "approval") {
    return outcome.outcome === "decision" &&
      card.offers.includes(outcome.decision)
      ? { kind: "decision", card, decision: outcome.decision }
      : null;
  }
  if (outcome.outcome !== "answer") return null;
  const value = answeredValue(card.fields[fieldIndex], said, outcome.fields);
  return value === null ? null : { kind: "value", card, value };
}

/** The value the route's answer gives the field; `null` for one it cannot take. */
function answeredValue(
  field: CardField,
  said: string,
  answered: ReadonlyArray<VoiceAnsweredField>,
): ChatRequestFieldValue | null {
  const answer = answered.find(({ fieldId }) => fieldId === ROUTED_FIELD_ID);
  if (answer === undefined) return null;
  const optionIds = field.options.flatMap((option, index) =>
    answer.optionIds.includes(String(index + 1)) ? [option.id] : [],
  );
  const text = answer.text?.trim() ?? "";
  const takesText =
    (field.type === "text" || field.allowsCustomAnswer) &&
    HAS_WORDS_RE.test(text) &&
    isOwnText(field, said, text);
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

/**
 * Whether a text is the person's own words, or the recommendation the card
 * itself holds. The voice reads it back, and never says words of the route's.
 */
function isOwnText(field: CardField, said: string, text: string): boolean {
  const pick = field.pick?.text?.slice(0, VOICE_ANSWER_LIMITS.pickText);
  return text === pick?.trim() || wereSaid(said, text);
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
      interviewAnswer(question, card.fields[index], index, values[index]),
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
  question: AskedQuestion,
  { options }: CardField,
  questionIndex: number,
  value: ChatRequestFieldValue,
): InterviewAnswer {
  const optionIndices = value.optionIds.map(Number);
  const optionLabels = optionIndices.map((index) => options[index].label);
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
