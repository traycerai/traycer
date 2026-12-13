import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenContentBlock } from "@traycer/protocol/host/agent/gui/open-harness-wire";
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
import { useRequestAnswerDownLink } from "@/components/chat/segments/request-answer-links";
import {
  requestTitle,
  settledFieldValue,
  valueText,
} from "@/components/chat/segments/request-question-values";
import {
  outcomeLook,
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
} from "@/components/chat/segments/request-look";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMessageTime } from "@/lib/relative-time";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import {
  deniedCommandAttemptIds,
  type CommandAttemptEntry,
} from "@/lib/chat/denied-command-attempts";
import { cn } from "@/lib/utils";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";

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

/** Short enough to answer in one view: a text field or a choice of two. */
function isShortField(field: RequestField): boolean {
  return field.type === "text" || field.options.length <= 2;
}

/**
 * A question the agent raised, drawn where its tool call sits in the
 * transcript. Open, it takes an answer in the request shell; settled, the same
 * bubble closed to one row, opening to the card frozen with the answer marked.
 * The
 * block's stamp is the record; the chat's `pendingRequests` adds what only a
 * live request has (who may answer, a settlement not yet delivered).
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
  const settlement = session.live?.settlement ?? stamp.settlement;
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
  const [pressed, setPressed] = useState<"send" | "skip" | null>(null);
  const [correction, setCorrection] = useState<AgentWork | null>(null);
  const mayAnswer =
    live !== null &&
    session.supported &&
    (session.isOwner || live.responders === "members");
  const restricted =
    live !== null && !session.isOwner && live.responders === "owner";
  const draftOf = (field: RequestField): FieldDraft =>
    draft !== null && Object.hasOwn(draft.fields, field.fieldId)
      ? draft.fields[field.fieldId]
      : draftFromValue(field, field.pick);
  const answers = input.fields.map((field) => ({
    fieldId: field.fieldId,
    value: answerOf(field, draftOf(field)),
  }));
  const send = (answerList: typeof answers | null): void => {
    setPressed(answerList === null ? "skip" : "send");
    if (session.requestAnswer(requestId, answerList) === null) return;
    updateRequestDraft(requestId, (current) => ({ ...current, sent: true }));
  };
  // The agent has been working on its picks: an answer that differs is a
  // correction, and the owner confirms it first.
  const sendOrConfirm = (): void => {
    const correcting =
      live !== null &&
      session.isOwner &&
      input.fields.every((field) => field.pick !== null) &&
      input.fields.some((field, index) =>
        differsFromPick(field, answers[index].value),
      );
    if (live === null || !correcting) {
      send(answers);
      return;
    }
    const work = workSinceBlock(
      session.readMessages(),
      live.blockId,
      mentionRootsFromWorktreeBinding(session.worktreeBinding),
    );
    // Nothing to revise: the answer goes straight to the agent.
    if (work.editedPaths.length === 0 && work.commandCount === 0) {
      send(answers);
      return;
    }
    setCorrection(work);
  };
  return (
    <>
      <QuestionCardBody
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
          onSend: sendOrConfirm,
          onSkip: () => send(null),
        }}
        restrictedTo={
          restricted ? (session.ownerName ?? "the chat owner") : null
        }
        settled={null}
      />
      <LateCorrectionDialog
        input={input}
        work={correction}
        onCancel={() => setCorrection(null)}
        onSend={() => {
          setCorrection(null);
          send(answers);
        }}
      />
    </>
  );
}

/** Whether a field's answer is not the pick the agent went with. */
function differsFromPick(
  field: RequestField,
  value: ChatRequestFieldValue,
): boolean {
  const pick = field.pick;
  if (pick === null) return false;
  const picked = new Set(pick.optionIds);
  return (
    value.optionIds.length !== picked.size ||
    value.optionIds.some((id) => !picked.has(id)) ||
    (value.text ?? "") !== (pick.text?.trim() ?? "")
  );
}

/** What the agent did after it asked, as far as this client has loaded. */
interface AgentWork {
  /** Each file by its path, and as the person reads it under its folder. */
  readonly editedPaths: ReadonlyArray<{
    readonly path: string;
    readonly shown: string;
  }>;
  readonly commandCount: number;
}

/**
 * The files the agent edited and the commands it ran in the rows after
 * `blockId` and before the next question it asked, from the transcript this
 * client holds; rows it has not loaded count for nothing. Work after a later
 * question may rest on that one's answer instead, so it is left out.
 */
function workSinceBlock(
  messages: ChatSessionState["messages"],
  blockId: string,
  workspaceRoots: ReadonlyArray<string>,
): AgentWork {
  const editedPaths = new Set<string>();
  const after: OpenContentBlock[] = [];
  let seen = false;
  let nextQuestion = false;
  for (const message of messages) {
    if (message.role !== "assistant" || nextQuestion) continue;
    for (const block of message.blocks) {
      if (!seen) {
        seen = block.blockId === blockId;
        continue;
      }
      nextQuestion =
        block.type === "tool_call" && (block.request?.input ?? null) !== null;
      if (nextQuestion) break;
      after.push(block);
    }
  }
  for (const block of after) {
    // A denied edit, converted to a request or refused, did not happen.
    if (block.type === "file_change" && block.reason !== "denied") {
      editedPaths.add(block.filePath);
    }
  }
  // Counted by the path itself: two files that read the same under their
  // folders are still two files.
  return {
    editedPaths: [...editedPaths].map((path) => ({
      path,
      shown: shownPath(path, workspaceRoots),
    })),
    commandCount: commandsRun(after),
  };
}

/** The commands `blocks` ran; a denied one did not. */
function commandsRun(blocks: ReadonlyArray<OpenContentBlock>): number {
  const denied = deniedCommandAttemptIds(blocks.map(commandAttemptEntryOf));
  return blocks.filter(
    (block) =>
      block.type === "command" ||
      (block.type === "tool_call" &&
        block.inputDetail?.kind === "command" &&
        !denied.has(block.blockId)),
  ).length;
}

function commandAttemptEntryOf(block: OpenContentBlock): CommandAttemptEntry {
  const id = block.blockId;
  if (block.type === "approval" && block.decision?.approved === false) {
    const { toolName, inputSummary } = block;
    return { id, kind: "deniedApproval", toolName, inputSummary };
  }
  if (
    block.type === "tool_call" &&
    block.inputDetail?.kind === "command" &&
    block.status === "errored"
  ) {
    const { toolName, inputSummary } = block;
    return { id, kind: "failedCall", toolName, inputSummary };
  }
  return { id, kind: "other", toolName: null, inputSummary: null };
}

const LISTED_EDITS = 5;

/**
 * Confirms an answer that differs from the picks the agent has already been
 * working on: it goes to the agent as a correction.
 */
function LateCorrectionDialog(props: {
  readonly input: ChatRequestInput;
  /** Open while set: what the agent did since it asked. */
  readonly work: AgentWork | null;
  readonly onCancel: () => void;
  readonly onSend: () => void;
}): ReactNode {
  const { input, work } = props;
  const only = input.fields.length === 1 ? input.fields[0] : null;
  const title =
    only === null
      ? "The agent already went with its picks"
      : `The agent already went with "${valueText(only, only.pick)}"`;
  const items =
    work === null
      ? []
      : [
          ...work.editedPaths
            .slice(0, LISTED_EDITS)
            .map(({ path, shown }) => ({ key: path, text: `Edited ${shown}` })),
          ...(work.editedPaths.length > LISTED_EDITS
            ? [
                {
                  key: "more",
                  text: `Edited ${plural(work.editedPaths.length - LISTED_EDITS, "more file")}`,
                },
              ]
            : []),
          ...(work.commandCount > 0
            ? [
                {
                  key: "commands",
                  text: `Ran ${plural(work.commandCount, "command")}`,
                },
              ]
            : []),
        ];
  return (
    <Dialog
      open={work !== null}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {items.length === 0 ? null : (
          <div className="flex flex-col gap-1">
            <p className="m-0 text-muted-foreground">Since it asked, it has:</p>
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
              {items.map((item) => (
                <li key={item.key} className="break-words">
                  {item.text}
                </li>
              ))}
            </ul>
          </div>
        )}
        <DialogDescription>
          Your answer will be sent as a correction so the agent revises this
          work.
        </DialogDescription>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={props.onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="default" onClick={props.onSend}>
            Send correction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Who answered first, when someone else settled what this window was editing. */
function preemptedBy(
  by: ChatRequestSettlement["by"],
  session: RequestSession<"input">,
): string {
  if (by !== "owner") return "A teammate";
  if (session.isOwner) return "You";
  return session.ownerName ?? "The chat owner";
}

/** What a frozen question's footer marks: the answer sent, or the skip. */
type FrozenAnswer = "sent" | "skipped" | null;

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
  const preempted =
    session.draft !== null &&
    !session.draft.sent &&
    (settlement.by === "owner" || settlement.by === "member");
  const outcome = outcomeLook(settlement.outcome);
  const outcomeLine = questionOutcomeLine(settlement, session);
  const verdict =
    settlement.outcome === "answered" &&
    !(settlement.by === "owner" && session.isOwner)
      ? "Answered"
      : outcome.verdict;
  let frozen: FrozenAnswer = null;
  if (settlement.outcome === "answered") frozen = "sent";
  else if (settlement.outcome === "skipped") frozen = "skipped";
  return (
    <QuestionCardBody
      input={input}
      draftOf={(field) =>
        draftFromValue(field, settledFieldValue(settlement, field))
      }
      disabled
      mentionRoots={NO_MENTION_ROOTS}
      onChange={() => undefined}
      askedAt={props.askedAt}
      actions={FROZEN_ACTIONS}
      restrictedTo={null}
      settled={{
        head: {
          icon: outcome.icon,
          tone: outcome.tone,
          verdict,
          subject: <QuestionSummary input={input} settlement={settlement} />,
          mono: false,
          at: settlement.at,
          answerLink,
          notice: (
            <>
              {preempted ? (
                <RequestWhy>
                  {`${preemptedBy(settlement.by, session)} answered this a moment ago. Your answer was not sent.`}
                </RequestWhy>
              ) : null}
              <UndeliveredNotice
                requestId={props.requestId}
                undelivered={session.live !== null}
                session={session}
              />
            </>
          ),
          facts: detailed ? (
            <SettledFacts settlement={settlement} session={session} />
          ) : null,
        },
        frozen,
        outcomeLine,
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
): string | null {
  if (settlement.outcome === "withdrawn") {
    return "The agent no longer needs an answer.";
  }
  if (settlement.outcome !== "skipped") return null;
  switch (settlement.by) {
    case "owner":
      return session.isOwner
        ? "You skipped it. The agent kept its pick."
        : `${session.ownerName ?? "The chat owner"} skipped it. The agent kept its pick.`;
    case "member":
      return "A teammate skipped it. The agent kept its pick.";
    default:
      return "Nobody answered, so the agent kept its pick.";
  }
}

/**
 * The question and its answer on one line: what was picked or typed, or, for
 * a skipped question, the pick the agent kept. A request with a title reads
 * as the title and every answer; one without, as each field and its answer.
 */
function QuestionSummary(props: {
  readonly input: ChatRequestInput;
  readonly settlement: ChatRequestSettlement;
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
  if (input.title !== null || input.fields.length <= 1) {
    const answer = input.fields
      .map((field) => valueText(field, valueOf(field)))
      .filter((text) => text.length > 0)
      .join("; ");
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

/** One choice under an opened question line: chosen, or the agent's pick. */
export function AnswerChoice(props: {
  readonly label: string;
  readonly chosen: boolean;
  readonly pick: boolean;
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
      {props.pick ? (
        <span className="shrink-0 text-ui-xs text-muted-foreground">
          Agent&apos;s pick
        </span>
      ) : null}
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
  const decidedAt = useMessageTime(settlement.at);
  const toldAt = useMessageTime(session.toldAt ?? settlement.at);
  const who = {
    owner: session.isOwner ? "You" : (session.ownerName ?? "The chat owner"),
    member: "A teammate",
    agent: "The agent",
    host: "Traycer",
  }[settlement.by];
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

/**
 * Under a settled request the agent has not received yet: when it will, and,
 * while its turn runs, the owner may end the turn so the agent takes it now;
 * only the host refusing an interrupt (nothing left to interrupt) drops the
 * button.
 */
export function UndeliveredNotice(props: {
  readonly requestId: string;
  /** The settlement is still on the stream: the agent has not taken it. */
  readonly undelivered: boolean;
  readonly session: Pick<
    RequestSession<ChatRequest["kind"]>,
    | "running"
    | "isOwner"
    | "supported"
    | "interrupting"
    | "interruptRefused"
    | "interruptRequestNow"
  >;
}): ReactNode {
  const { session } = props;
  const waiting = props.undelivered && session.running;
  if (!waiting) return null;
  const canInterrupt =
    session.isOwner && session.supported && !session.interruptRefused;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <RequestWhy>
        The agent gets this when it finishes its current step.
      </RequestWhy>
      {canInterrupt ? (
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
      ) : null}
    </div>
  );
}

interface CardActions {
  readonly canSend: boolean;
  /** The press whose answer is in flight; its button shows the spinner. */
  readonly pending: "send" | "skip" | null;
  readonly onSend: () => void;
  readonly onSkip: () => void;
}

/**
 * The open question in the request shell: what it asks, the fields (all at
 * once when every one is short, else paged), the pick the agent went ahead
 * with, and the actions in the footer.
 */
function QuestionCardBody(props: {
  readonly input: ChatRequestInput;
  readonly draftOf: (field: RequestField) => FieldDraft;
  readonly disabled: boolean;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onChange: (fieldId: string, next: FieldDraft) => void;
  readonly askedAt: number | null;
  readonly actions: CardActions;
  /** Who alone may answer, when that is not this person. */
  readonly restrictedTo: string | null;
  /** A settled question: its closed row, the footer's mark, its sentence. */
  readonly settled: {
    readonly head: RequestSettledHead;
    readonly frozen: FrozenAnswer;
    readonly outcomeLine: string | null;
  } | null;
}): ReactNode {
  const { input, actions, settled } = props;
  const [page, setPage] = useState(0);
  const stopped = input.fields.some((field) => field.pick === null);
  const paged = input.fields.length > 1 && !input.fields.every(isShortField);
  const safePage = Math.min(page, input.fields.length - 1);
  const shown = paged ? [input.fields[safePage]] : input.fields;
  // A frozen card's footer is the last page's: what was sent, or skipped.
  const isLast =
    settled !== null || !paged || safePage === input.fields.length - 1;
  // A page shows one field: with no title of its own, that field's question
  // is what the page asks.
  const titleIsLabel = input.title === null && shown.length === 1;
  const title = titleIsLabel ? shown[0].label : input.title;
  const next = (): void => setPage(safePage + 1);
  const onEnter = enterAction(props.disabled, isLast, actions, next);
  const sentence = bodySentence(
    settled?.outcomeLine ?? null,
    settled !== null,
    stopped,
    shown,
  );
  return (
    <RequestShell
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
        <QuestionFooter restrictedTo={props.restrictedTo}>
          <CardActionsRow
            fields={input.fields}
            paged={paged}
            isLast={isLast}
            stopped={stopped}
            disabled={props.disabled}
            actions={actions}
            frozen={settled?.frozen ?? null}
            onNext={next}
          />
        </QuestionFooter>
      }
    >
      {title === null ? null : <RequestAsk>{title}</RequestAsk>}
      {shown.map((field) => (
        <FieldControl
          key={field.fieldId}
          field={field}
          showLabel={!titleIsLabel}
          draft={props.draftOf(field)}
          disabled={props.disabled}
          mentionRoots={props.mentionRoots}
          onEnter={onEnter}
          onChange={(draft) => props.onChange(field.fieldId, draft)}
        />
      ))}
      {sentence === null ? null : <RequestWhy>{sentence}</RequestWhy>}
    </RequestShell>
  );
}

/**
 * The footer: Send (or Next while paged) first, and Skip at the far end (not
 * while no pick is made yet); the header's pager counts the pages. On a
 * narrow column the primary takes the whole row and every target is 44px tall.
 */
function CardActionsRow(props: {
  readonly fields: ChatRequestInput["fields"];
  readonly paged: boolean;
  readonly isLast: boolean;
  readonly stopped: boolean;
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
      {props.stopped && frozen !== "skipped" ? null : (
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

/** The footer's actions, or who alone may answer when it is not this person. */
function QuestionFooter(props: {
  readonly restrictedTo: string | null;
  readonly children: ReactNode;
}): ReactNode {
  if (props.restrictedTo === null) return props.children;
  return <RequestWhy>Only {props.restrictedTo} can answer this.</RequestWhy>;
}

/**
 * The quiet line under the fields: a frozen question's outcome, or, while it
 * is open, that the agent goes on with its typed pick.
 */
function bodySentence(
  outcomeLine: string | null,
  frozen: boolean,
  stopped: boolean,
  shown: ReadonlyArray<RequestField>,
): string | null {
  if (frozen) return outcomeLine;
  return !stopped && shown.some((field) => field.type === "text")
    ? "Using its pick until you answer."
    : null;
}

function skipLabel(frozen: FrozenAnswer, paged: boolean): string {
  if (frozen === "skipped") return "Skipped";
  return paged ? "Skip all" : "Skip";
}

/** One field's control, with the agent's pick tagged beside it. */
function FieldControl(props: {
  readonly field: RequestField;
  readonly showLabel: boolean;
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onEnter: (() => void) | null;
  readonly onChange: (next: FieldDraft) => void;
}): ReactNode {
  const { field, draft, onChange } = props;
  // The custom-answer field opens for typing only when the person picks it,
  // never because a card with a typed pick scrolled into view.
  const [otherPicked, setOtherPicked] = useState(false);
  const editText = (content: JsonContent, text: string): void =>
    onChange({ ...draft, content, text });
  const pick = field.pick;
  const label = (
    <>
      {props.showLabel ? (
        <span className="text-foreground/90">{field.label}</span>
      ) : null}
      {field.details === null ? null : (
        <InterviewMarkdown
          markdown={field.details}
          className="text-muted-foreground"
        />
      )}
    </>
  );
  if (field.type === "text") {
    return (
      <div className="flex flex-col gap-1.5">
        {label}
        <div
          className={cn(
            "flex w-full min-w-0 rounded-sm border border-input px-2.5 py-1.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
            props.disabled && "bg-input/50 dark:bg-input/80",
          )}
        >
          <RequestAnswerEditor
            content={draft.content}
            text={draft.text}
            accessibleName={field.label}
            placeholder=""
            disabled={props.disabled}
            startLive={false}
            mentionRoots={props.mentionRoots}
            onChange={editText}
            onEnter={props.onEnter}
          />
        </div>
        {/* Its own line under the field, wrapping: a long pick never squeezes
            the field it answers. */}
        {pick === null || pick.text === null ? null : (
          <span className="min-w-0 text-ui-xs break-words text-muted-foreground">
            Agent&apos;s pick: {pick.text}
          </span>
        )}
      </div>
    );
  }
  const multi = field.type === "multiChoice";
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
  return (
    <div className="flex flex-col gap-1.5">
      {label}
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
                pick?.optionIds.includes(option.id) === true ? (
                  <PickTag />
                ) : null
              }
              onToggle={() => toggle(option.id)}
            />
          </li>
        ))}
      </ul>
      {field.allowsCustomAnswer ? (
        <OtherAnswer
          draft={draft}
          disabled={props.disabled}
          startLive={otherPicked}
          pickTag={pick === null || pick.text === null ? null : <PickTag />}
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
      ) : null}
    </div>
  );
}

/** The "Other" row: a pickable row, then the answer field in its frame. */
function OtherAnswer(props: {
  readonly draft: FieldDraft;
  readonly disabled: boolean;
  readonly startLive: boolean;
  readonly pickTag: ReactNode;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onEnter: (() => void) | null;
  readonly onSelect: () => void;
  readonly onEdit: (content: JsonContent, text: string) => void;
}): ReactNode {
  const { draft } = props;
  if (!draft.otherSelected) {
    return (
      <OtherPickRow
        disabled={props.disabled}
        pickTag={props.pickTag}
        onSelect={props.onSelect}
      />
    );
  }
  return (
    <OtherAnswerFrame pickTag={props.pickTag}>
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

/** "Agent's pick" next to the option or field the agent went ahead with. */
function PickTag(): ReactNode {
  return (
    <span className="pointer-events-none relative z-10 shrink-0 text-ui-xs text-muted-foreground">
      Agent&apos;s pick
    </span>
  );
}
