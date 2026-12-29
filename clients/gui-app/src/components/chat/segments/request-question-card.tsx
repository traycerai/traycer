import { useCanStartRowAction } from "@/components/chat/chat-timeline-row-share";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  appendBlocks,
  buildQuoteBlockquote,
  type QuoteTextSnapshot,
} from "@/components/chat/quote/append-quote-to-draft";
import { registerQuestionQuote } from "@/components/chat/quote/question-quote";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { announceQuestionPageLeaving } from "@/components/chat/chat-timeline-follow-latch";
import {
  hasMobileQuestionEditingCard,
  useMobileQuestionCardCleanup,
} from "@/hooks/ui/use-mobile-question-editing";
import { AnswerSendButton } from "./answer-send-button";
import { useQuestionDigits } from "./use-question-digits";
import { ADVANCE_DELAY_MS } from "./pending-interview/use-interview-card";
import { Check, Clock, Star } from "lucide-react";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  InterviewMarkdown,
  InterviewProgress,
  InterviewQuestionPager,
} from "@/components/chat/segments/interview-visuals";
import {
  OptionRow,
  OTHER_ANSWER_LABEL,
  OTHER_PLACEHOLDER,
  OtherAnswerFrame,
  OtherPickRow,
} from "@/components/chat/segments/pending-interview/question-page";
import { focusAnswerOnFramePress } from "@/components/chat/segments/answer-frame-press";
import {
  RequestAnswerEditor,
  type AnswerMentionRoots,
} from "@/components/chat/segments/request-answer-editor";
import {
  readRequestDraft,
  updateRequestDraft,
  useRequestSession,
  type FieldDraft,
  type RequestSession,
} from "@/components/chat/segments/use-request-session";
import {
  RequestAsk,
  RequestFacts,
  RequestShell,
  RequestWhy,
  type RequestSettledHead,
} from "@/components/chat/segments/request-shell";
import {
  RequestAnswerPlacementsContext,
  settledByPerson,
  useRequestAnswerDownLink,
  useSettler,
  type RequestSettler,
} from "@/components/chat/segments/request-answer-links";
import {
  docFromText,
  hasAnswer,
  NOT_ANSWERED,
  requestTitle,
  sentAnswerText,
  settledFieldValue,
  valueText,
} from "@/components/chat/segments/request-question-values";
import {
  outcomeLook,
  type OutcomeLook,
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
} from "@/components/chat/segments/request-look";
import {
  questionBodyFindUnitId,
  questionIndexOfFindUnit,
  questionLabelFindUnitId,
  questionTitleFindUnitId,
} from "@/components/chat/segments/question-find-units";
import {
  useCardFind,
  type CardFind,
} from "@/stores/chats/chat-find-force-store-context";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useMessageTime } from "@/lib/relative-time";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { cn } from "@/lib/utils";

type RequestField = ChatRequestInput["fields"][number];

function draftFromValue(
  field: RequestField,
  value: ChatRequestFieldValue | null,
): FieldDraft {
  const text = value?.text ?? "";
  return {
    optionIds: value?.optionIds ?? [],
    text,
    content: null,
    otherSelected: field.type !== "text" && text.length > 0,
  };
}

function answerOf(
  field: RequestField,
  draft: FieldDraft,
): ChatRequestFieldValue {
  const text = draft.text.trim();
  if (field.type === "text") {
    return { optionIds: [], text: text.length === 0 ? null : text };
  }
  return {
    optionIds: [...draft.optionIds],
    text: draft.otherSelected && text.length > 0 ? text : null,
  };
}

type SentAnswers = ChatRequestSettlement["answers"];

/**
 * The answers to send. A question left out is left off the list: the host
 * refuses an empty value, and tells the agent of a missing one to decide it.
 */
function answersGiven(answers: SentAnswers): SentAnswers {
  return answers.filter(({ value }) => hasAnswer(value));
}

/** One question needs its answer; a card with several can leave any out. */
function canSendAnswers(input: ChatRequestInput, answered: number): boolean {
  return input.fields.length > 1 || answered > 0;
}

/**
 * A question the agent raised, drawn where its tool call sits in the
 * transcript. Open, it takes an answer in the request shell; settled, the same
 * bubble closed to one row, opening to the card frozen with the answer marked.
 * The
 * block's stamp is the record; the chat's `pendingRequests` adds who may answer
 * while it is live, and its `settledRequests` a settlement the held stamp does
 * not carry yet.
 */
export function RequestQuestionCard(props: {
  readonly stamp: ChatRequestStamp;
  /** When the agent asked, from its call; `null` when the record does not say. */
  readonly askedAt: number | null;
}): ReactNode {
  const { stamp } = props;
  const session = useRequestSession(stamp.requestId, "input");
  const input = stamp.input;
  if (input === null) return null;
  const settlement = stamp.settlement ?? session.settlement;
  if (settlement === null) {
    return (
      <OpenQuestionCard
        requestId={stamp.requestId}
        input={input}
        session={session}
        askedAt={props.askedAt}
      />
    );
  }
  return (
    <SettledQuestionCard
      requestId={stamp.requestId}
      input={input}
      settlement={settlement}
      session={session}
      askedAt={props.askedAt}
    />
  );
}

function useQuestionAddress() {
  const scope = useChatAttachmentScope();
  return scope && { epicId: scope.epicId, chatId: scope.chatId };
}

function OpenQuestionCard(props: {
  readonly requestId: string;
  readonly input: ChatRequestInput;
  readonly session: RequestSession<"input">;
  readonly askedAt: number | null;
}): ReactNode {
  const { requestId, input, session } = props;
  const canStart = useCanStartRowAction();
  const { live, draft } = session;
  const address = useQuestionAddress();
  const mayAnswer =
    live !== null &&
    session.supported &&
    (session.isOwner || live.responders === "members");
  const restricted =
    live !== null && !session.isOwner && live.responders === "owner";
  const draftOf = (field: RequestField): FieldDraft =>
    draft !== null && Object.hasOwn(draft.fields, field.fieldId)
      ? draft.fields[field.fieldId]
      : draftFromValue(field, null);
  const answers = input.fields.map((field) => ({
    fieldId: field.fieldId,
    value: answerOf(field, draftOf(field)),
  }));
  const given = answersGiven(answers);
  const send = (answerList: typeof answers | null): void => {
    if (!canStart() || session.requestAnswer(requestId, answerList) === null)
      return;
    updateRequestDraft(requestId, (current) => ({
      ...current,
      sent: answerList === null ? "skip" : "send",
    }));
  };
  // The transcript recycles rows on scroll. Keep the accepted choice, its
  // delay and the next page with the request rather than a mounted button.
  function choose(page: number, optionId: string) {
    if (
      !canStart() ||
      !mayAnswer ||
      session.busy ||
      (readRequestDraft(requestId)?.highlight ?? null) !== null
    )
      return;
    const field = input.fields[page];
    const picked = {
      ...draftOf(field),
      optionIds: [optionId],
      otherSelected: false,
    };
    updateRequestDraft(requestId, (current) => ({
      ...current,
      page,
      address,
      highlight: optionId,
      fields: { ...current.fields, [field.fieldId]: picked },
    }));
    const selected = readRequestDraft(requestId);
    const values = answers.map((item, index) =>
      index === page ? { ...item, value: answerOf(field, picked) } : item,
    );
    window.setTimeout(() => {
      if (!selected || readRequestDraft(requestId) !== selected) return;
      const allowed = session.canStillAnswer();
      const isLast = page + 1 === input.fields.length;
      const sent =
        allowed &&
        isLast &&
        session.requestAnswer(requestId, answersGiven(values)) !== null;
      updateRequestDraft(requestId, (current) =>
        current === selected
          ? {
              ...current,
              page: allowed && !isLast ? page + 1 : page,
              highlight: null,
              sent: sent ? "send" : null,
            }
          : current,
      );
    }, ADVANCE_DELAY_MS);
  }
  return (
    <QuestionCardBody
      requestId={requestId}
      input={input}
      draftOf={draftOf}
      disabled={!mayAnswer || session.busy}
      mentionRoots={{
        roots: mentionRootsFromWorktreeBinding(session.worktreeBinding),
        fallbackToGlobal:
          session.worktreeBinding?.workspaceMode !== "folderless",
      }}
      onChange={(fieldId, next) => {
        updateRequestDraft(requestId, (current) => ({
          ...current,
          address,
          fields: { ...current.fields, [fieldId]: next },
        }));
      }}
      askedAt={props.askedAt}
      actions={{
        canSend: canSendAnswers(input, given.length),
        answeredCount: given.length,
        pending: session.busy && draft !== null ? draft.sent : null,
        page: draft?.page ?? 0,
        highlight: draft?.highlight ?? null,
        choose,
        onSend: () => send(given),
        onSkip: () => send(null),
      }}
      footerOverride={
        restricted ? (
          <RequestWhy>
            Only {session.ownerName ?? "the chat owner"} can answer this.
          </RequestWhy>
        ) : null
      }
      settled={null}
    />
  );
}

type RequestOwner = Pick<
  RequestSession<ChatRequest["kind"]>,
  "isOwner" | "ownerName"
>;

/**
 * The person who settled a request. An owner on a team's computer can be any
 * member, so the role names the owner only to a reader who isn't one.
 */
function settlerName(
  settlement: ChatRequestSettlement,
  session: RequestOwner,
  settler: RequestSettler,
): string {
  if (settler === "viewer") return "You";
  if (settler === "other" && settlement.byName !== undefined) {
    return settlement.byName;
  }
  if (settlement.by !== "owner") return "A teammate";
  if (session.isOwner) return settler === "other" ? "A teammate" : "You";
  return session.ownerName ?? "The chat owner";
}

/** What a frozen question's footer marks: the answer sent, or the skip. */
type FrozenAnswer = "sent" | "skipped" | null;

const ANSWERED = "Answered";

function useQuestionOutcome(
  requestId: string,
  settlement: ChatRequestSettlement,
  session: RequestSession<"input">,
): { look: OutcomeLook; delivery: "queued" | "delivered" | null } {
  const look = outcomeLook(settlement.outcome);
  const settler = useSettler(settlement);
  if (settlement.outcome !== "answered") return { look, delivery: null };
  // The transcript index can confirm delivery before the answer body loads.
  // A request disappearing from the queue alone can also mean it was dropped.
  const placement = use(RequestAnswerPlacementsContext).get(requestId);
  if (
    session.toldAt !== null ||
    placement === "adjacent" ||
    placement === "apart"
  ) {
    return { look: { ...look, verdict: ANSWERED }, delivery: "delivered" };
  }
  if (session.live !== null) {
    return {
      look: { icon: Clock, tone: "muted", verdict: "Answer queued" },
      delivery: "queued",
    };
  }
  return {
    look:
      settlement.by === "owner" &&
      session.isOwner &&
      settler !== "other" &&
      settlement.byName === undefined
        ? look
        : { ...look, verdict: ANSWERED },
    delivery: null,
  };
}

function SettledQuestionCard(props: {
  readonly input: ChatRequestInput;
  readonly settlement: ChatRequestSettlement;
  readonly session: RequestSession<"input">;
  readonly requestId: string;
  readonly askedAt: number | null;
}): ReactNode {
  const { input, settlement, session } = props;
  const detailed = !useCourierSkin();
  const answerLink = useRequestAnswerDownLink(props.requestId, settlement);
  const { look, delivery } = useQuestionOutcome(
    props.requestId,
    settlement,
    session,
  );
  const answered = settlement.outcome === "answered";
  const settler = useSettler(settlement);
  const preempted =
    session.draft !== null &&
    session.draft.sent === null &&
    settledByPerson(settlement);
  let frozen: FrozenAnswer = null;
  if (answered) frozen = "sent";
  else if (settlement.outcome === "skipped") frozen = "skipped";
  return (
    <QuestionCardBody
      requestId={props.requestId}
      input={input}
      draftOf={(field) =>
        draftFromValue(field, settledFieldValue(settlement, field))
      }
      disabled
      mentionRoots={NO_MENTION_ROOTS}
      onChange={() => undefined}
      askedAt={props.askedAt}
      actions={FROZEN_ACTIONS}
      footerOverride={
        delivery === "queued" ? (
          <QueuedAnswerFooter
            requestId={props.requestId}
            session={session}
            theirs={settler === "other"}
          />
        ) : null
      }
      settled={{
        head: {
          ...look,
          subject: (
            <>
              <QuestionSummary
                input={input}
                settlement={settlement}
                answerOnly={delivery !== null}
              />
              {settlement.via === "assistant" ||
              settlement.byName === undefined ||
              settlement.outcome !== "answered"
                ? null
                : ` · ${look.verdict === ANSWERED ? "by" : "answered by"} ${settlement.byName}`}
            </>
          ),
          mono: false,
          at: settlement.at,
          answerLink,
          notice: (
            <>
              <RequestSettlementAttribution
                settlement={settlement}
                session={session}
              />
              {preempted ? (
                <RequestWhy>
                  {`${settlerName(settlement, session, settler)} answered this a moment ago. Your answer was not sent.`}
                </RequestWhy>
              ) : null}
              <UndeliveredNotice
                requestId={props.requestId}
                undelivered={!answered && session.live !== null}
                session={session}
              />
            </>
          ),
          facts: detailed ? (
            <SettledFacts settlement={settlement} session={session} />
          ) : null,
        },
        frozen,
        outcomeLine: questionOutcomeLine(settlement, session, settler),
      }}
    />
  );
}

/** A frozen card draws its answers static and mounts no editor to mention in. */
const NO_MENTION_ROOTS: AnswerMentionRoots = {
  roots: [],
  fallbackToGlobal: false,
};

/** A frozen card's footer does nothing. */
const FROZEN_ACTIONS: CardActions = {
  page: null,
  highlight: null,
  choose: () => undefined,
  canSend: false,
  answeredCount: null,
  pending: null,
  onSend: () => undefined,
  onSkip: () => undefined,
};

/**
 * The sentence in a frozen question, when the verdict alone does not say what
 * became of it: a skip, said by who skipped it, or a question taken
 * back.
 */
function questionOutcomeLine(
  settlement: ChatRequestSettlement,
  session: RequestSession<"input">,
  settler: RequestSettler,
): string | null {
  if (settlement.outcome === "withdrawn") {
    return "The agent no longer needs an answer.";
  }
  if (settlement.outcome !== "skipped") return null;
  return settledByPerson(settlement)
    ? `${settlerName(settlement, session, settler)} skipped it.`
    : null;
}

/**
 * Delivery rows lead with the answer so a long question cannot push it
 * out of view. Other outcomes keep the title or individual field labels.
 */
function QuestionSummary(props: {
  readonly input: ChatRequestInput;
  readonly settlement: ChatRequestSettlement;
  readonly answerOnly: boolean;
}): ReactNode {
  const { input, settlement } = props;
  const textOf = (field: RequestField): string =>
    settlement.outcome === "answered"
      ? sentAnswerText(settlement, field)
      : valueText(field, settledFieldValue(settlement, field));
  const answered = (text: string): ReactNode =>
    text.length === 0 ? null : (
      <>
        {" "}
        <span className="font-medium text-foreground">{text}</span>
      </>
    );
  if (props.answerOnly || input.title !== null || input.fields.length <= 1) {
    const answer = input.fields
      .map(textOf)
      .filter((text) => text.length > 0)
      .join("; ");
    if (props.answerOnly && answer.length > 0) return answer;
    return (
      <>
        {requestTitle(input) ?? "Question"}
        {answered(answer)}
      </>
    );
  }
  return input.fields.map((field, index) => (
    <span key={field.fieldId}>
      {index === 0 ? null : "; "}
      {field.label}
      {answered(textOf(field))}
    </span>
  ));
}

/** One choice under an opened question line, marked when chosen. */
export function AnswerChoice(props: {
  readonly label: string;
  readonly chosen: boolean;
}): ReactNode {
  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-2",
        props.chosen ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {props.chosen ? (
        <Check className="size-3.5 shrink-0" aria-hidden />
      ) : (
        <span aria-hidden className="size-3.5 shrink-0" />
      )}
      {props.chosen ? <span className="sr-only">Chosen: </span> : null}
      <span className="min-w-0 break-words">{props.label}</span>
    </li>
  );
}

export function RequestSettlementAttribution(props: {
  readonly settlement: ChatRequestSettlement | null;
  readonly session: RequestOwner;
}): ReactNode {
  const { settlement, session } = props;
  return settlement?.via === "assistant" ? (
    <AssistantSettlementAttribution settlement={settlement} session={session} />
  ) : null;
}

function AssistantSettlementAttribution(props: {
  readonly settlement: ChatRequestSettlement;
  readonly session: RequestOwner;
}): ReactNode {
  const { settlement, session } = props;
  const settler = useSettler(settlement);
  return (
    <RequestWhy>
      {settlement.byName ?? settlerName(settlement, session, settler)}
      {" · "}
      <span>Answered through Tracy</span>
    </RequestWhy>
  );
}

/**
 * The detailed view's facts under an opened line: who settled it and when,
 * and when the agent was told.
 */
export function SettledFacts(props: {
  readonly settlement: ChatRequestSettlement;
  readonly session: Pick<
    RequestSession<ChatRequest["kind"]>,
    "isOwner" | "ownerName" | "toldAt"
  >;
}): ReactNode {
  const { settlement, session } = props;
  const person = settlerName(settlement, session, useSettler(settlement));
  const decidedAt = useMessageTime(settlement.at);
  const toldAt = useMessageTime(session.toldAt ?? settlement.at);
  const role = {
    owner: person,
    member: person,
    agent: "The agent",
    host: "Traycer",
  }[settlement.by];
  const who = settlement.byName ?? role;
  // A question answered in a message was settled by the agent reading it; the
  // person wrote the answer, so the line's verdict says it all.
  const decided =
    settlement.outcome === "answeredInChat"
      ? []
      : [{ label: "Decided by", value: `${who}, ${decidedAt}` }];
  // Told in the same minute it was decided reads as the same time twice.
  const told =
    session.toldAt === null || toldAt === decidedAt
      ? []
      : [{ label: "Agent told", value: toldAt }];
  return <RequestFacts facts={[...decided, ...told]} />;
}

type InterruptSession = Pick<
  RequestSession<ChatRequest["kind"]>,
  | "running"
  | "isOwner"
  | "supported"
  | "interrupting"
  | "interruptRefused"
  | "interruptRequestNow"
>;

export function UndeliveredNotice(props: {
  readonly requestId: string;
  readonly undelivered: boolean;
  readonly session: InterruptSession;
}): ReactNode {
  if (!props.undelivered || !props.session.running) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <RequestWhy>
        The agent gets this when it finishes its current step.
      </RequestWhy>
      <InterruptNow requestId={props.requestId} session={props.session} />
    </div>
  );
}

/** What an answer the agent has not received yet waits for. */
function QueuedAnswerFooter(props: {
  readonly requestId: string;
  readonly session: InterruptSession;
  readonly theirs: boolean;
}): ReactNode {
  const { requestId, session, theirs } = props;
  if (theirs) {
    return (
      <UndeliveredNotice requestId={requestId} undelivered session={session} />
    );
  }
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-input pt-2">
      <RequestWhy>
        {session.running
          ? "Your answer will be sent after this step."
          : "Your answer is waiting for the agent."}
      </RequestWhy>
      <InterruptNow requestId={requestId} session={session} />
    </div>
  );
}

/** Only the owner can end the running turn to deliver a queued response. */
function InterruptNow(props: {
  readonly requestId: string;
  readonly session: InterruptSession;
}): ReactNode {
  const canStart = useCanStartRowAction();
  const { session } = props;
  if (
    !session.running ||
    !session.isOwner ||
    !session.supported ||
    session.interruptRefused
  )
    return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={session.interrupting}
      onClick={() => {
        if (canStart()) session.interruptRequestNow(props.requestId);
      }}
    >
      Interrupt now
      {session.interrupting ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="dots2"
        />
      ) : null}
    </Button>
  );
}

interface CardActions {
  readonly page: number | null;
  readonly highlight: string | null;
  readonly choose: (page: number, optionId: string) => void;
  readonly canSend: boolean;
  /** How many questions have an answer; `null` on a frozen card. */
  readonly answeredCount: number | null;
  /** The press whose answer is in flight; its button shows the spinner. */
  readonly pending: "send" | "skip" | null;
  readonly onSend: () => void;
  readonly onSkip: () => void;
}

/**
 * The open question in the request shell: what it asks, the fields (one per
 * page), the option the agent recommends, and the actions in the footer.
 */
function QuestionCardBody(props: {
  readonly requestId: string;
  readonly input: ChatRequestInput;
  readonly draftOf: (field: RequestField) => FieldDraft;
  readonly disabled: boolean;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onChange: (fieldId: string, next: FieldDraft) => void;
  readonly askedAt: number | null;
  readonly actions: CardActions;
  /** Replaces the actions when only the owner may answer or delivery is pending. */
  readonly footerOverride: ReactNode;
  /** A settled question: its closed row, the footer's mark, its sentence. */
  readonly settled: {
    readonly head: RequestSettledHead;
    readonly frozen: FrozenAnswer;
    readonly outcomeLine: string | null;
  } | null;
}): ReactNode {
  const { requestId, input, actions, settled } = props;
  const find = useCardFind(requestId);
  const {
    page: safePage,
    setPage,
    cardScopeRef,
    carryFocusPage,
  } = useQuestionPage(requestId, input.fields.length, actions.page, find);
  const paged = input.fields.length > 1;
  const field = input.fields[safePage];
  // A frozen card's footer is the last page's: what was sent, or skipped.
  const isLast = settled !== null || safePage === input.fields.length - 1;
  // A page shows one field: with no title of its own, that field's question
  // is what the page asks.
  const titleIsLabel = input.title === null;
  const next = (): void => setPage(safePage + 1);
  const { highlight } = actions;
  const disabled = props.disabled || highlight !== null;
  useMobileQuestionCardCleanup(cardScopeRef, settled === null && !disabled);
  const onEnter = enterAction(disabled, isLast, actions, next);
  const draft = props.draftOf(field);
  const sentence = settled && frozenSentence(settled, answerOf(field, draft));
  const inPlace = answersInPlace(props, input.fields);
  return (
    <RequestShell
      ref={cardScopeRef}
      find={find}
      label="Question from the agent"
      kind="Question"
      askedAt={props.askedAt}
      settled={settled?.head ?? null}
      aside={
        paged ? (
          <CardPager
            page={safePage}
            total={input.fields.length}
            actions={actions}
            onPage={setPage}
          />
        ) : null
      }
      footer={
        props.footerOverride ?? (
          <CardActionsRow
            paged={paged}
            isLast={isLast}
            answersInPlace={inPlace}
            disabled={disabled}
            actions={actions}
            frozen={settled?.frozen ?? null}
            onNext={next}
          />
        )
      }
    >
      <FieldControl
        key={field.fieldId}
        title={
          <QuestionTitle
            requestId={requestId}
            input={input}
            field={titleIsLabel ? field : null}
          />
        }
        openAt={openQuestionTime(settled === null, props.askedAt)}
        highlight={highlight}
        sending={actions.pending === "send"}
        autoFocusField={carryFocusPage === safePage}
        onChoose={(optionId) => {
          find?.release();
          actions.choose(safePage, optionId);
        }}
        findUnits={{
          label: questionLabelFindUnitId(requestId, safePage),
          body: questionBodyFindUnitId(requestId, safePage),
        }}
        field={field}
        showLabel={!titleIsLabel}
        draft={draft}
        disabled={disabled}
        mentionRoots={props.mentionRoots}
        onEnter={onEnter}
        sendArrow={
          inPlace ? (
            <AnswerSendButton
              disabled={disabled || !actions.canSend}
              sending={actions.pending === "send"}
              onSend={actions.onSend}
            />
          ) : null
        }
        onChange={(draft) => props.onChange(field.fieldId, draft)}
      />
      {sentence === null ? null : <RequestWhy>{sentence}</RequestWhy>}
    </RequestShell>
  );
}

/** Which question the card shows and, with room beside it, how many are answered. */
function CardPager(props: {
  readonly page: number;
  readonly total: number;
  readonly actions: CardActions;
  readonly onPage: (page: number) => void;
}): ReactNode {
  const { page, total, actions, onPage } = props;
  return (
    <>
      <InterviewQuestionPager
        current={page + 1}
        total={total}
        disabled={Boolean(actions.highlight ?? actions.pending)}
        onPrevious={() => onPage(page - 1)}
        onNext={() => onPage(page + 1)}
      />
      {actions.answeredCount === null ? null : (
        <div className="@max-md:hidden">
          <InterviewProgress
            answeredCount={actions.answeredCount}
            total={total}
          />
        </div>
      )}
    </>
  );
}

/** Under a frozen question: that it was left out, or what became of the card. */
function frozenSentence(
  settled: {
    readonly frozen: FrozenAnswer;
    readonly outcomeLine: string | null;
  },
  value: ChatRequestFieldValue,
): string | null {
  if (settled.frozen === "sent" && !hasAnswer(value)) return NOT_ANSWERED;
  return settled.outcomeLine;
}

/** What the card asks: `field`'s question where the page shows it alone, else the title. */
function QuestionTitle(props: {
  readonly requestId: string;
  readonly input: ChatRequestInput;
  readonly field: RequestField | null;
}): ReactNode {
  const { field, input, requestId } = props;
  const title = field === null ? input.title : field.label;
  if (title === null) return null;
  return (
    <div
      data-quotable="true"
      data-chat-find-unit={
        field === null
          ? questionTitleFindUnitId(requestId)
          : questionLabelFindUnitId(requestId, input.fields.indexOf(field))
      }
    >
      <RequestAsk>{title}</RequestAsk>
    </div>
  );
}

function rememberPage(requestId: string, page: number): void {
  updateRequestDraft(requestId, (current) => ({
    ...current,
    page,
    highlight: null,
  }));
}

/**
 * The page a card of `count` questions shows. A match on another page turns the
 * card as the reader would, so it stays there after find.
 */
function useQuestionPage(
  requestId: string,
  count: number,
  livePage: number | null,
  find: CardFind | null,
): {
  readonly page: number;
  readonly setPage: (page: number) => void;
  readonly cardScopeRef: RefObject<HTMLElement | null>;
  readonly carryFocusPage: number | null;
} {
  const cardScopeRef = useRef<HTMLElement>(null);
  const [carryFocusPage, setCarryFocusPage] = useState<number | null>(null);
  const [frozenPage, setFrozenPage] = useState(0);
  const page = livePage ?? frozenPage;
  const matched =
    find === null
      ? null
      : questionIndexOfFindUnit(requestId, count, find.activeUnitId);
  if (livePage === null && matched !== null && matched !== frozenPage)
    setFrozenPage(matched);
  useEffect(() => {
    if (livePage !== null && matched !== null && matched !== livePage)
      rememberPage(requestId, matched);
  }, [livePage, matched, requestId]);
  return {
    cardScopeRef,
    carryFocusPage,
    page: Math.min(matched ?? page, count - 1),
    setPage: (next) => {
      setCarryFocusPage(
        hasMobileQuestionEditingCard(cardScopeRef.current) ? next : null,
      );
      find?.release();
      if (livePage === null) setFrozenPage(next);
      else rememberPage(requestId, next);
    },
  };
}

/**
 * The footer: Send (or Next while paged) first, unless the answer is sent in
 * place, and Skip at the far end; the header's pager counts the pages. On a
 * narrow column the primary takes the whole row and every target is 44px tall.
 */
function CardActionsRow(props: {
  readonly paged: boolean;
  readonly isLast: boolean;
  readonly answersInPlace: boolean;
  readonly disabled: boolean;
  readonly actions: CardActions;
  /** On a frozen card, what it marks; `null` while the question is open. */
  readonly frozen: FrozenAnswer;
  readonly onNext: () => void;
}): ReactNode {
  const { actions, frozen } = props;
  return (
    <>
      {props.isLast && !props.answersInPlace ? (
        <Button
          type="button"
          size="sm"
          variant="default"
          className={cn(
            REQUEST_PRIMARY_TARGET,
            frozen === "sent" && "disabled:opacity-100",
          )}
          disabled={props.disabled || !actions.canSend}
          onClick={(event) => {
            // The second press of a double click on Next lands here.
            if (event.detail < 2) actions.onSend();
          }}
        >
          {frozen === "sent" ? <Check aria-hidden /> : null}
          {sendLabel(frozen, props.paged)}
          {actions.pending === "send" ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant="dots2"
            />
          ) : null}
        </Button>
      ) : null}
      {props.isLast ? null : (
        <Button
          type="button"
          size="sm"
          variant="default"
          className={REQUEST_PRIMARY_TARGET}
          disabled={props.disabled}
          onClick={props.onNext}
        >
          Next
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={cn(
          REQUEST_END_TARGET,
          frozen === "skipped" && "disabled:opacity-100",
        )}
        disabled={props.disabled}
        onClick={actions.onSkip}
      >
        {frozen === "skipped" ? <Check aria-hidden /> : null}
        {skipLabel(frozen, props.paged)}
        {actions.pending === "skip" ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="dots2"
          />
        ) : null}
      </Button>
    </>
  );
}

/**
 * One question that a pick, or the arrow in its typed answer's field, sends:
 * its footer has no Send. Not for a card this person cannot answer.
 */
function answersInPlace(
  card: { readonly settled: object | null; readonly footerOverride: ReactNode },
  fields: ChatRequestInput["fields"],
): boolean {
  return (
    card.settled === null &&
    card.footerOverride === null &&
    fields.length === 1 &&
    fields[0].type !== "multiChoice"
  );
}

/** Enter in a typed answer goes on as Send or Next would, while it is on. */
function enterAction(
  disabled: boolean,
  isLast: boolean,
  actions: CardActions,
  next: () => void,
): (() => void) | null {
  if (disabled) return null;
  if (!isLast) return next;
  return actions.canSend ? actions.onSend : null;
}

function sendLabel(frozen: FrozenAnswer, paged: boolean): string {
  if (frozen === "sent") return paged ? "Answers sent" : "Answer sent";
  return paged ? "Send answers" : "Send answer";
}

function skipLabel(frozen: FrozenAnswer, paged: boolean): string {
  if (frozen === "skipped") return "Skipped";
  return paged ? "Skip all" : "Skip";
}

function openQuestionTime(open: boolean, askedAt: number | null) {
  return open ? (askedAt ?? 0) : null;
}

function useAnswerEditor(props: {
  readonly field: RequestField;
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly autoFocusField: boolean;
  readonly onChange: (next: FieldDraft) => void;
}) {
  const { field, draft, onChange } = props;
  // A restored answer starts static. Picking or quoting into it mounts a
  // focused editor, while subsequent quotes edit the live document in place.
  const [editorKey, setEditorKey] = useState(0);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const openEditor = (next: FieldDraft) => {
    setEditorKey((key) => key + 1);
    onChange({
      ...next,
      otherSelected: field.type !== "text",
      optionIds: field.type === "multiChoice" ? next.optionIds : [],
    });
  };
  const quoteAnswer = (quote: QuoteTextSnapshot): void => {
    const editor = editorRef.current?.isReady() ? editorRef.current : null;
    const content = appendBlocks(
      editor?.getJSON() ?? draft.content ?? docFromText(draft.text),
      [buildQuoteBlockquote(quote), { type: "paragraph" }],
    );
    if (editor) {
      editor.setContent(content, null);
      editor.focusAtEnd("reveal-caret");
      return;
    }
    openEditor({
      ...draft,
      content,
      text: extractPlainTextFromComposerJSONContent(content),
    });
  };
  const canQuoteAnswer =
    !props.disabled && (field.type === "text" || field.allowsCustomAnswer);
  return {
    editorKey,
    editorRef,
    startLive: editorKey > 0 || props.autoFocusField,
    registerPage: (page: HTMLElement | null) =>
      registerQuestionQuote(page, canQuoteAnswer ? quoteAnswer : null),
    selectOther: () => openEditor(draft),
  };
}

/** One field's control, with the agent's recommendation tagged beside it. */
function FieldControl(props: {
  readonly title: ReactNode;
  readonly openAt: number | null;
  readonly highlight: string | null;
  readonly sending: boolean;
  readonly autoFocusField: boolean;
  readonly onChoose: (optionId: string) => void;
  readonly findUnits: { readonly label: string; readonly body: string };
  readonly field: RequestField;
  readonly showLabel: boolean;
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onEnter: (() => void) | null;
  /** Sends the typed answer from inside its field; `null` where the footer does. */
  readonly sendArrow: ReactNode;
  readonly onChange: (next: FieldDraft) => void;
}): ReactNode {
  const { field, findUnits, draft, onChange } = props;
  const open = props.openAt !== null;
  const pageRef = useQuestionDigits(open);
  // Each field has its own key. Its last layout still has the old height,
  // both when the next field replaces it and when the request settles.
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!open || !page) return;
    return () => announceQuestionPageLeaving(page);
  }, [open, pageRef]);
  const { editorKey, editorRef, startLive, registerPage, selectOther } =
    useAnswerEditor(props);
  const editText = (content: JsonContent, text: string): void =>
    onChange({ ...draft, content, text });
  const recommended = field.pick;
  // Its own line under the field, wrapping: a long recommendation never
  // squeezes the field it answers.
  const recommendedText =
    recommended === null || recommended.text === null ? null : (
      <span
        data-quotable="true"
        className="min-w-0 text-ui-xs break-words text-muted-foreground"
      >
        <span data-find-skip="">Recommended: </span>
        {recommended.text}
      </span>
    );
  const label = props.showLabel ? (
    <span
      data-quotable="true"
      data-chat-find-unit={findUnits.label}
      className="wrap-anywhere text-foreground/90"
    >
      {field.label}
    </span>
  ) : null;
  const details =
    field.details === null ? null : (
      <InterviewMarkdown
        markdown={field.details}
        className="text-muted-foreground"
      />
    );
  const inBody = (body: ReactNode): ReactNode => (
    <div className="contents" data-question-quote="" ref={registerPage}>
      {props.title}
      <div
        ref={pageRef}
        data-open-question={props.openAt ?? undefined}
        className="flex flex-col gap-1.5"
      >
        {label}
        <div
          data-chat-find-unit={findUnits.body}
          className="flex flex-col gap-1.5"
        >
          {details}
          {body}
          {recommendedText}
        </div>
      </div>
    </div>
  );
  if (field.type === "text") {
    return inBody(
      <div
        role="presentation"
        onMouseDown={focusAnswerOnFramePress}
        className={cn(
          "flex w-full min-w-0 gap-2 rounded-sm border border-input px-2.5 py-1.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
          props.disabled && "bg-input/50 dark:bg-input/80",
        )}
      >
        <RequestAnswerEditor
          key={editorKey}
          editorRef={editorRef}
          content={draft.content}
          text={draft.text}
          accessibleName={field.label}
          placeholder={OTHER_PLACEHOLDER}
          disabled={props.disabled}
          startLive={startLive}
          mentionRoots={props.mentionRoots}
          onChange={editText}
          onEnter={props.onEnter}
        />
        {props.sendArrow}
      </div>,
    );
  }
  const multi = field.type === "multiChoice";
  const toggle = (optionId: string): void => {
    if (props.disabled) return;
    if (!multi) {
      props.onChoose(optionId);
      return;
    }
    const has = draft.optionIds.includes(optionId);
    onChange({
      ...draft,
      optionIds: has
        ? draft.optionIds.filter((id) => id !== optionId)
        : [...draft.optionIds, optionId],
    });
  };
  return inBody(
    <>
      <ul className="m-0 flex list-none flex-col gap-1.5 pl-0">
        {field.options.map((option, index) => (
          <li key={option.id}>
            <OptionRow
              label={option.label}
              ariaLabel={option.label}
              option={
                option.preview !== null
                  ? {
                      label: option.label,
                      description: null,
                      preview: option.preview,
                    }
                  : null
              }
              description={option.description}
              selected={draft.optionIds.includes(option.id)}
              pending={props.highlight === option.id}
              number={props.openAt === null ? null : index + 1}
              sending={
                !multi && props.sending
                  ? draft.optionIds[0] === option.id
                  : false
              }
              disabled={props.disabled}
              choiceKind={multi ? "multi" : "single"}
              badge={
                recommended?.optionIds.includes(option.id) === true ? (
                  <RecommendedTag />
                ) : null
              }
              badgeDescribesRow={
                recommended?.optionIds.includes(option.id) === true
              }
              onToggle={(event) => {
                // A pick turns the page, so the second press of a double click
                // on one lands on the next question's options.
                if (multi || event.detail < 2) toggle(option.id);
              }}
            />
          </li>
        ))}
      </ul>
      {field.allowsCustomAnswer ? (
        <OtherAnswer
          key={editorKey}
          editorRef={editorRef}
          number={props.openAt === null ? null : field.options.length + 1}
          draft={draft}
          disabled={props.disabled}
          startLive={startLive}
          recommendedTag={
            recommended === null || recommended.text === null ? null : (
              <RecommendedTag />
            )
          }
          mentionRoots={props.mentionRoots}
          onEnter={props.onEnter}
          sendArrow={props.sendArrow}
          onSelect={selectOther}
          onEdit={editText}
        />
      ) : null}
    </>,
  );
}

/** The typed-answer row: a pickable row, then the field in its frame. */
function OtherAnswer(props: {
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly number: number | null;
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly startLive: boolean;
  readonly recommendedTag: ReactNode;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onEnter: (() => void) | null;
  readonly sendArrow: ReactNode;
  readonly onSelect: () => void;
  readonly onEdit: (content: JsonContent, text: string) => void;
}): ReactNode {
  const { draft } = props;
  if (!draft.otherSelected) {
    return (
      <div data-find-skip="" className="contents">
        <OtherPickRow
          number={props.number}
          disabled={props.disabled}
          recommendedTag={props.recommendedTag}
          onSelect={props.onSelect}
        />
      </div>
    );
  }
  return (
    <OtherAnswerFrame
      recommendedTag={props.recommendedTag}
      action={props.sendArrow}
    >
      <RequestAnswerEditor
        editorRef={props.editorRef}
        content={draft.content}
        text={draft.text}
        accessibleName={OTHER_ANSWER_LABEL}
        placeholder={OTHER_PLACEHOLDER}
        disabled={props.disabled}
        startLive={props.startLive}
        mentionRoots={props.mentionRoots}
        onChange={props.onEdit}
        onEnter={props.onEnter}
      />
    </OtherAnswerFrame>
  );
}

/**
 * "Recommended" at the far end of the row of the option or answer the agent
 * recommends, wherever that row's text ends. On a narrow card a star stands
 * for the word, which would take the option's own room; the word stays for a
 * screen reader.
 */
function RecommendedTag(): ReactNode {
  return (
    <span
      data-find-skip=""
      className="pointer-events-none relative z-10 ml-auto flex shrink-0 items-center text-ui-xs text-muted-foreground"
    >
      <Star
        aria-hidden
        className="hidden size-3.5 fill-warning text-warning @max-md:block"
      />
      <span className="@max-md:sr-only">Recommended</span>
    </span>
  );
}
