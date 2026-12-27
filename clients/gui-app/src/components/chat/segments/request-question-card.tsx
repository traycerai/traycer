import { use, useState, type ReactNode } from "react";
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
  requestTitle,
  settledFieldValue,
  valueText,
} from "@/components/chat/segments/request-question-values";
import {
  outcomeLook,
  type OutcomeLook,
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
  REQUEST_PROPOSAL_TARGET,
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

function OpenQuestionCard(props: {
  readonly requestId: string;
  readonly input: ChatRequestInput;
  readonly session: RequestSession<"input">;
  readonly askedAt: number | null;
}): ReactNode {
  const { requestId, input, session } = props;
  const { live, draft } = session;
  const [pressed, setPressed] = useState<CardActions["pending"]>(null);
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
  const send = (
    answerList: typeof answers | null,
    action: CardActions["pending"],
  ): void => {
    setPressed(action);
    if (session.requestAnswer(requestId, answerList) === null) return;
    updateRequestDraft(requestId, (current) => ({ ...current, sent: true }));
  };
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
          fields: { ...current.fields, [fieldId]: next },
        }));
      }}
      askedAt={props.askedAt}
      actions={{
        canSend: answers.every(
          (answer) =>
            answer.value.optionIds.length > 0 || answer.value.text !== null,
        ),
        pending: session.busy ? pressed : null,
        onChoose: (optionId) =>
          send(
            [
              {
                fieldId: input.fields[0].fieldId,
                value: { optionIds: [optionId], text: null },
              },
            ],
            { optionId },
          ),
        onSend: () => send(answers, "send"),
        onSkip: () => send(null, "skip"),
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

/**
 * The person who settled a request. An owner on a team's computer can be any
 * member, so the role names the owner only to a reader who isn't one.
 */
function settlerName(
  settlement: ChatRequestSettlement,
  session: Pick<RequestSession<ChatRequest["kind"]>, "isOwner" | "ownerName">,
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
    return { look: { ...look, verdict: "Delivered" }, delivery: "delivered" };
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
        : { ...look, verdict: "Answered" },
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
    !session.draft.sent &&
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
              {settlement.byName === undefined ||
              settlement.outcome !== "answered"
                ? null
                : ` · answered by ${settlement.byName}`}
            </>
          ),
          mono: false,
          at: settlement.at,
          answerLink,
          notice: (
            <>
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
  canSend: false,
  pending: null,
  onChoose: null,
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
  const valueOf = (field: RequestField): ChatRequestFieldValue | null =>
    settledFieldValue(settlement, field);
  const answered = (text: string): ReactNode =>
    text.length === 0 ? null : (
      <>
        {" "}
        <span className="font-medium text-foreground">{text}</span>
      </>
    );
  if (props.answerOnly || input.title !== null || input.fields.length <= 1) {
    const answer = input.fields
      .map((field) => valueText(field, valueOf(field)))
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
      {answered(valueText(field, valueOf(field)))}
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
      onClick={() => session.interruptRequestNow(props.requestId)}
    >
      Interrupt now
      {session.interrupting ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

interface CardActions {
  readonly canSend: boolean;
  /** The press whose answer is in flight; its button shows the spinner. */
  readonly pending: "send" | "skip" | { readonly optionId: string } | null;
  readonly onChoose: ((optionId: string) => void) | null;
  readonly onSend: () => void;
  readonly onSkip: () => void;
}

function pendingOption(action: CardActions["pending"]): string | undefined {
  return typeof action === "object" ? action?.optionId : undefined;
}

function hasShortPair(field: RequestField): boolean {
  return (
    field.type === "choice" &&
    field.options.length === 2 &&
    field.options.every(
      (option) =>
        option.preview === null &&
        option.label.length <= 32 &&
        !option.label.includes("\n"),
    )
  );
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
  const { page: safePage, setPage } = useQuestionPage(
    requestId,
    input.fields.length,
    find,
  );
  const paged = input.fields.length > 1;
  const field = input.fields[safePage];
  // A frozen card's footer is the last page's: what was sent, or skipped.
  const isLast = settled !== null || safePage === input.fields.length - 1;
  // A page shows one field: with no title of its own, that field's question
  // is what the page asks.
  const titleIsLabel = input.title === null;
  const next = (): void => setPage(safePage + 1);
  const onEnter = enterAction(props.disabled, isLast, actions, next);
  const sentence = settled && settled.outcomeLine;
  const draft = props.draftOf(field);
  const sendingChoice = pendingOption(actions.pending);
  const choose = !paged && hasShortPair(field) ? actions.onChoose : null;
  return (
    <RequestShell
      find={find}
      label="Question from the agent"
      kind="Question"
      askedAt={props.askedAt}
      settled={settled?.head ?? null}
      aside={
        paged ? (
          <InterviewQuestionPager
            current={safePage + 1}
            total={input.fields.length}
            disabled={false}
            onPrevious={() => setPage(safePage - 1)}
            onNext={next}
          />
        ) : null
      }
      footer={
        props.footerOverride ??
        (choose !== null &&
        (!draft.otherSelected || sendingChoice !== undefined) ? null : (
          <CardActionsRow
            direct={choose !== null}
            fields={input.fields}
            paged={paged}
            isLast={isLast}
            disabled={props.disabled}
            actions={actions}
            frozen={settled?.frozen ?? null}
            onNext={next}
          />
        ))
      }
    >
      <QuestionTitle
        requestId={requestId}
        input={input}
        field={titleIsLabel ? field : null}
      />
      <FieldControl
        key={field.fieldId}
        findUnits={{
          label: questionLabelFindUnitId(requestId, safePage),
          body: questionBodyFindUnitId(requestId, safePage),
        }}
        field={field}
        showLabel={!titleIsLabel}
        draft={draft}
        onChoose={choose}
        sendingChoice={sendingChoice}
        disabled={props.disabled}
        mentionRoots={props.mentionRoots}
        onEnter={onEnter}
        onChange={(draft) => props.onChange(field.fieldId, draft)}
      />
      {sentence === null ? null : <RequestWhy>{sentence}</RequestWhy>}
    </RequestShell>
  );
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

/**
 * The page a card of `count` questions shows. A match on another page turns the
 * card as the reader would, so it stays there after find.
 */
function useQuestionPage(
  requestId: string,
  count: number,
  find: CardFind | null,
): { readonly page: number; readonly setPage: (page: number) => void } {
  const [page, setPage] = useState(0);
  const matched =
    find === null
      ? null
      : questionIndexOfFindUnit(requestId, count, find.activeUnitId);
  if (matched !== null && matched !== page) setPage(matched);
  return {
    page: Math.min(page, count - 1),
    setPage: (next) => {
      find?.release();
      setPage(next);
    },
  };
}

/**
 * The footer: Send (or Next while paged) first, and Skip at the far end; the
 * header's pager counts the pages. On a
 * narrow column the primary takes the whole row and every target is 44px tall.
 */
function CardActionsRow(props: {
  readonly direct: boolean;
  readonly fields: ChatRequestInput["fields"];
  readonly paged: boolean;
  readonly isLast: boolean;
  readonly disabled: boolean;
  readonly actions: CardActions;
  /** On a frozen card, what it marks; `null` while the question is open. */
  readonly frozen: FrozenAnswer;
  readonly onNext: () => void;
}): ReactNode {
  const { actions, frozen } = props;
  const one = props.fields.length === 1;
  let sendLabel = one ? "Send answer" : "Send answers";
  if (frozen === "sent") sendLabel = one ? "Answer sent" : "Answers sent";
  return (
    <>
      {props.isLast ? (
        <Button
          type="button"
          size="sm"
          variant="default"
          className={cn(
            REQUEST_PRIMARY_TARGET,
            REQUEST_PROPOSAL_TARGET,
            frozen === "sent" && "disabled:opacity-100",
          )}
          disabled={props.disabled || !actions.canSend}
          onClick={actions.onSend}
        >
          {frozen === "sent" ? <Check aria-hidden /> : null}
          {sendLabel}
          {actions.pending === "send" ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      ) : (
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
      {props.direct ? null : (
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
              variant={undefined}
            />
          ) : null}
        </Button>
      )}
    </>
  );
}

/** Enter in a typed answer presses the footer's primary button, while it is on. */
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

function skipLabel(frozen: FrozenAnswer, paged: boolean): string {
  if (frozen === "skipped") return "Skipped";
  return paged ? "Skip all" : "Skip";
}

/** One field's control, with the agent's recommendation tagged beside it. */
function FieldControl(props: {
  readonly onChoose: CardActions["onChoose"];
  readonly sendingChoice: string | undefined;
  readonly findUnits: { readonly label: string; readonly body: string };
  readonly field: RequestField;
  readonly showLabel: boolean;
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onEnter: (() => void) | null;
  readonly onChange: (next: FieldDraft) => void;
}): ReactNode {
  const { field, findUnits, draft, onChange } = props;
  // The custom-answer field opens for typing only when the person picks it,
  // never because a card with a typed answer scrolled into view.
  const [otherPicked, setOtherPicked] = useState(false);
  const editText = (content: JsonContent, text: string): void =>
    onChange({ ...draft, content, text });
  const recommended = field.pick;
  // Its own line under the field, wrapping: a long recommendation never
  // squeezes the field it answers.
  const recommendedText =
    recommended === null || recommended.text === null ? null : (
      <span className="min-w-0 text-ui-xs break-words text-muted-foreground">
        <span data-find-skip="">Recommended: </span>
        {recommended.text}
      </span>
    );
  const label = props.showLabel ? (
    <span data-chat-find-unit={findUnits.label} className="text-foreground/90">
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
    <div className="flex flex-col gap-1.5">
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
  );
  if (field.type === "text") {
    return inBody(
      <div
        role="presentation"
        onMouseDown={focusAnswerOnFramePress}
        className={cn(
          "flex w-full min-w-0 rounded-sm border border-input px-2.5 py-1.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
          props.disabled && "bg-input/50 dark:bg-input/80",
        )}
      >
        <RequestAnswerEditor
          content={draft.content}
          text={draft.text}
          accessibleName={field.label}
          placeholder={OTHER_PLACEHOLDER}
          disabled={props.disabled}
          startLive={false}
          mentionRoots={props.mentionRoots}
          onChange={editText}
          onEnter={props.onEnter}
        />
      </div>,
    );
  }
  const { onChoose } = props;
  const multi = field.type === "multiChoice";
  const other =
    field.allowsCustomAnswer && props.sendingChoice === undefined ? (
      <OtherAnswer
        direct={onChoose !== null}
        draft={draft}
        disabled={props.disabled}
        startLive={otherPicked}
        recommendedTag={
          recommended === null || recommended.text === null ? null : (
            <RecommendedTag />
          )
        }
        mentionRoots={props.mentionRoots}
        onEnter={props.onEnter}
        onSelect={() => {
          setOtherPicked(true);
          onChange(
            multi
              ? { ...draft, otherSelected: true }
              : { ...draft, optionIds: [], otherSelected: true },
          );
        }}
        onEdit={editText}
      />
    ) : null;
  if (onChoose !== null) {
    const described = field.options.some(
      (option) => option.description !== null,
    );
    return inBody(
      <>
        <div className="flex flex-wrap items-start gap-2">
          {field.options.map((option) => {
            const picked = recommended?.optionIds.includes(option.id) === true;
            return (
              <div
                key={option.id}
                className={cn(
                  "flex min-w-0 flex-col items-start gap-1",
                  described && "@max-md:w-full",
                )}
              >
                <Button
                  type="button"
                  variant={picked ? "default" : "outline"}
                  size="route-chip"
                  className={cn(
                    REQUEST_PROPOSAL_TARGET,
                    described && "@max-md:w-full",
                  )}
                  disabled={props.disabled}
                  aria-label={option.label}
                  aria-busy={props.sendingChoice === option.id || undefined}
                  aria-description={
                    [option.description, picked ? "Recommended" : null]
                      .filter(Boolean)
                      .join(". ") || undefined
                  }
                  onClick={() => onChoose(option.id)}
                >
                  <span className="wrap-anywhere">{option.label}</span>
                  {props.sendingChoice === option.id ? (
                    <AgentSpinningDots
                      className={undefined}
                      testId={undefined}
                      variant={undefined}
                    />
                  ) : null}
                </Button>
                {option.description === null ? null : (
                  <span className="text-ui-xs wrap-anywhere text-muted-foreground">
                    {option.description}
                  </span>
                )}
              </div>
            );
          })}
          {draft.otherSelected ? null : other}
        </div>
        {draft.otherSelected ? other : null}
      </>,
    );
  }
  const toggle = (optionId: string): void => {
    if (!multi) {
      onChange({ ...draft, optionIds: [optionId], otherSelected: false });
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
        {field.options.map((option) => (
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
              pending={false}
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
              onToggle={() => toggle(option.id)}
            />
          </li>
        ))}
      </ul>
      {other}
    </>,
  );
}

/** The "Other" row: a pickable row, then the answer field in its frame. */
function OtherAnswer(props: {
  readonly direct: boolean;
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly startLive: boolean;
  readonly recommendedTag: ReactNode;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onEnter: (() => void) | null;
  readonly onSelect: () => void;
  readonly onEdit: (content: JsonContent, text: string) => void;
}): ReactNode {
  const { draft } = props;
  if (!draft.otherSelected && props.direct)
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={REQUEST_PROPOSAL_TARGET}
        disabled={props.disabled}
        data-find-skip=""
        onClick={props.onSelect}
      >
        Other…
      </Button>
    );
  if (!draft.otherSelected) {
    return (
      <div data-find-skip="" className="contents">
        <OtherPickRow
          disabled={props.disabled}
          recommendedTag={props.recommendedTag}
          onSelect={props.onSelect}
        />
      </div>
    );
  }
  return (
    <OtherAnswerFrame recommendedTag={props.recommendedTag}>
      <RequestAnswerEditor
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
