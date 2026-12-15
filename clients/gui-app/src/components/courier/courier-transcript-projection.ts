import {
  COURIER_PERSON_RECIPIENT,
  isBotGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { isRepeatWaitingOnRequest } from "@/lib/chat/denied-command-attempts";
import { isBotGreetingRow } from "@/lib/bots-in-tasks/bot-greeting-row";
import type {
  ApprovalSegment,
  ChatMessage,
  InterviewSegment,
  MessageSegment,
  SubagentChildSegment,
  TextSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

export interface CourierTranscriptInput {
  /** The rendered rows the transcript would otherwise draw. */
  readonly messages: ReadonlyArray<ChatMessage>;
  /**
   * The approvals an automatic judge is still deciding, by approval id (an
   * approval segment's id). Not the person's to answer, so the bot is still
   * working, not waiting on them.
   */
  readonly judgingApprovalIds: ReadonlySet<string>;
}

/**
 * What a chat's transcript draws in the bot layout: rendered rows in, rendered
 * rows out, in source order. The person sees what the bot sent them, never the
 * agent's own prose.
 *
 * Kept:
 * - the person's own messages, as written, and their answers to the agent's
 *   requests (the message Traycer delivered each answer in);
 * - each send the agent or one of its subagents addressed to the person that
 *   finished cleanly, as a text segment under the send's own segment id;
 * - artifact cards and tool calls stamped with an artifact, including the
 *   stamped calls a subagent made, lifted out of its dropped card in order
 *   under their own ids;
 * - the settled routing card (its error and the notice it absorbs), the error
 *   a failed turn ended on, and the error row a failed send's notification
 *   points at;
 * - the host's unchecked-command warning;
 * - a decided approval, as its own segment, for its settled card, except a
 *   repeat that only waits on a request another card carries;
 * - a question the person answered or skipped, as its own segment, for its
 *   settled card;
 * - a tool call stamped with a request (a question raised for the person),
 *   and a file change stamped with one (an edit's permission), open or
 *   settled, drawn by the request card.
 *
 * A new bot's greeting turn that sent the person nothing keeps no error or
 * notice of its own: the bot's empty start is drawn in its place, and the
 * error stays in the Detailed view. A warning that a command ran unchecked is kept.
 *
 * Dropped: everything else, including plain text with no external reply stamp,
 * reasoning, subagent cards, every other tool call, a question or an approval
 * still open (the lower surface draws those), an approval still with the
 * judge, and messages other agents sent this chat. An assistant row left with
 * nothing is not drawn, running or not: the line above the message box says
 * the bot is working. A turn waiting on the person's answer to a question or
 * an approval is drawn as not running. A dropped row is simply absent from
 * the result, which the list's withheld-row rule turns into an empty ordinal,
 * so window and ordinal hydration do not move. A kept row is the source row
 * itself when nothing on it changed, and otherwise a copy carrying the same id
 * and segment ids, so row keys hold.
 */
export type CourierTranscriptProjection = (
  input: CourierTranscriptInput,
) => ReadonlyArray<ChatMessage>;

export const projectCourierTranscript: CourierTranscriptProjection = (
  input,
) => {
  const judging = input.judgingApprovalIds;
  const projected: ChatMessage[] = [];
  let inGreetingTurn = false;
  for (const row of input.messages) {
    if (row.role === "user") inGreetingTurn = isBotGreetingRow(row);
    const decisionKey = rowDecisionKey(row, judging);
    let entry = projectedRows.get(row);
    if (entry === undefined || entry.decisionKey !== decisionKey) {
      entry = { row: projectRow(row, { judging }), decisionKey };
      projectedRows.set(row, entry);
    }
    if (entry.row === null) continue;
    const shown = inGreetingTurn ? greetingTurnRow(entry.row) : entry.row;
    if (shown !== null) projected.push(shown);
  }
  return projected;
};

/**
 * Whether {@link projectCourierTranscript} dropped `row` for what its own body
 * says: the bot's own work, a message another agent sent, a reaction. Not a
 * row it kept but a greeting turn, a request card or another row hides, whose
 * showing can change while its body does not. Answers for the projection
 * already run over `row`; `false` for a row it has not seen.
 */
export function courierHidesByOwnBody(row: ChatMessage): boolean {
  return projectedRows.get(row)?.row === null;
}

/**
 * A kept row of a greeting turn as the bots view draws it: whole when it
 * carries something for the person; otherwise without the error or notice
 * the failed greeting ended on, keeping only a warning that a command ran
 * unchecked, and `null` when nothing is left.
 */
function greetingTurnRow(row: ChatMessage): ChatMessage | null {
  const reachesPerson = row.segments.some(
    (segment) => segment.kind !== "error" && segment.kind !== "provider_notice",
  );
  if (reachesPerson) return row;
  const kept = row.segments.filter(
    (segment) =>
      segment.kind === "provider_notice" &&
      isUncheckedCommandNotice(segment.id),
  );
  if (kept.length === 0) return null;
  return kept.length === row.segments.length ? row : { ...row, segments: kept };
}

/**
 * Whether the bot view never draws a row, from its index entry alone, before
 * its body loads: a message another agent sent, which
 * {@link projectCourierTranscript} drops unless it is the person's answer to
 * a request. Every other row is decided by its body, and so is a new bot's
 * greeting instruction: never drawn, but the projection reads it to draw the
 * greeting turn after it, so it keeps its placeholder and loads.
 */
export function courierHidesUnloadedRow(
  entry: RowSkeletonEntry | null,
): boolean {
  return (
    entry?.role === "user" &&
    entry.sentByAgent === true &&
    requestIdOfAnswerMessage(entry.rowId) === null &&
    !isBotGreetingMessageId(entry.rowId)
  );
}

/** What a row's projection reads beyond the row itself. */
interface RowDecision {
  readonly judging: ReadonlySet<string>;
}

/**
 * Rendered rows are immutable and an unchanged row keeps its identity across
 * renders. A row's projection reads that row and which of its approvals the
 * judge holds, so it is decided once per row and decision. A streamed token then re-projects only the row it changed, and
 * every other kept row keeps the identity the list compares.
 */
interface ProjectedRowEntry {
  readonly row: ChatMessage | null;
  readonly decisionKey: string;
}
const projectedRows = new WeakMap<ChatMessage, ProjectedRowEntry>();

function rowDecisionKey(
  row: ChatMessage,
  judging: ReadonlySet<string>,
): string {
  if (judging.size === 0 || row.role !== "assistant") return "";
  const held = row.segments
    .filter((segment) => segment.kind === "approval" && judging.has(segment.id))
    .map((segment) => segment.id);
  return held.length === 0 ? "" : JSON.stringify(held);
}

/**
 * Only a completed call with no error reached the person. A refused send ends
 * `errored`, and its error text can be null, so `status` decides, not `error`
 * alone.
 */
function finishedCleanly(segment: ToolSegment): boolean {
  return segment.status === "completed" && segment.error === null;
}

function projectRow(
  row: ChatMessage,
  decision: RowDecision,
): ChatMessage | null {
  if (row.role === "user") {
    // A person's reaction is a mark under the bot's bubble it names, never a
    // message: no bubble, no reply count, no thread preview.
    if (personReactionOfRow(row) !== null) return null;
    return row.agentSenderInfo === null ||
      requestIdOfAnswerMessage(row.id) !== null
      ? row
      : null;
  }
  if (row.role !== "assistant") return null;
  const segments = row.segments.flatMap((segment) =>
    projectSegment(segment, row),
  );
  // A turn with nothing to show is not drawn, running or not: the line above
  // the message box says the bot is working.
  if (segments.length === 0) return null;
  const runState = row.segments.some((segment) =>
    waitsOnPerson(segment, decision.judging),
  )
    ? null
    : row.runState;
  const unchanged =
    runState === row.runState &&
    segments.length === row.segments.length &&
    segments.every((segment, index) => segment === row.segments[index]);
  return unchanged ? row : { ...row, segments, runState };
}

/**
 * A question or an approval waiting on the person's answer. While one is
 * open the bot is waiting, not typing, so its turn is drawn as not running.
 * An approval the judge still holds is the bot's own wait.
 */
function waitsOnPerson(
  segment: MessageSegment,
  judging: ReadonlySet<string>,
): boolean {
  if (segment.kind === "interview") {
    return segment.status === "streaming" && !segment.forkedWithoutAnswer;
  }
  return (
    segment.kind === "approval" &&
    segment.decision === null &&
    !judging.has(segment.id)
  );
}

function projectSegment(
  segment: MessageSegment,
  row: ChatMessage,
): ReadonlyArray<MessageSegment> {
  switch (segment.kind) {
    case "tool":
      return projectToolSegment(segment);
    case "artifact_operation":
      return [segment];
    case "subagent":
      return nestedKeptCalls(segment.children, segment.id);
    case "text":
      return projectStampedRecoveryText(segment);
    case "interview":
      return isSettledQuestion(segment) ? [segment] : [];
    case "approval":
      return isDecidedApproval(segment) ? [segment] : [];
    case "file_change":
      return segment.request === undefined ? [] : [segment];
    case "error":
      return isSettledCardPart(row, segment.id) || isShownError(row, segment.id)
        ? [segment]
        : [];
    case "provider_notice":
      return isShownNotice(row, segment.id) ? [segment] : [];
    default:
      return [];
  }
}

/**
 * The host's shell-gate warning that a command ran unchecked
 * (`shellGateUncheckedNotice`, block id `shell-gate-unchecked:<callId>`). A
 * safety warning, so it stays in the bot layout like a request card.
 */
function isShownNotice(row: ChatMessage, segmentId: string): boolean {
  return (
    isSettledCardPart(row, segmentId) || isUncheckedCommandNotice(segmentId)
  );
}

/** Decided, and not a repeat that only waits on another card's request. */
function isDecidedApproval(segment: ApprovalSegment): boolean {
  return segment.decision !== null && !isRepeatWaitingOnRequest(segment);
}

/**
 * The agent's own prose stays out of Courier. A recovery stamp stays, at the
 * block's own time, so a later status does not move the bubble.
 */
function projectStampedRecoveryText(
  segment: TextSegment,
): ReadonlyArray<MessageSegment> {
  if (segment.externalReply === undefined) return [];
  return segment.sentAt === undefined
    ? [segment]
    : [timed(segment, segment.sentAt)];
}

function projectToolSegment(
  segment: ToolSegment,
): ReadonlyArray<MessageSegment> {
  // A question the agent raised for the person, open or settled: its own card.
  if (segment.request !== undefined) return [segment];
  const send = segment.agentMessageSend;
  if (send?.receiverAgentId === COURIER_PERSON_RECIPIENT) {
    return finishedCleanly(segment)
      ? [
          quoting(
            timed(
              {
                id: segment.id,
                kind: "text",
                markdown: send.message,
                isStreaming: false,
                ...(segment.externalReply === undefined
                  ? {}
                  : { externalReply: segment.externalReply }),
              },
              segment.startedAt,
            ),
            segment.quotedPersonMessage,
          ),
        ]
      : [];
  }
  return segment.artifact === null ? [] : [timed(segment, segment.startedAt)];
}

/**
 * When each projected segment was sent or decided, for those whose data says:
 * a send to the person and an artifact call by the call's own start, and the
 * person's file-edit decision by its event. A segment the data gives no time
 * is absent, and its turn's other times stand around it.
 */
const segmentTimes = new WeakMap<MessageSegment, number>();

/** When a projected segment was sent or decided, or `null` when the data does not say. */
export function courierSegmentTime(segment: MessageSegment): number | null {
  return segmentTimes.get(segment) ?? null;
}

function timed<T extends MessageSegment>(segment: T, at: number): T {
  if (Number.isFinite(at)) segmentTimes.set(segment, at);
  return segment;
}

/** The person's message each projected send to them answers, where it names one. */
const segmentQuotes = new WeakMap<
  MessageSegment,
  ToolCallQuotedPersonMessage
>();

/** The person's message a projected send to them answers, or `null` when it names none. */
export function courierSegmentQuote(
  segment: MessageSegment,
): ToolCallQuotedPersonMessage | null {
  return segmentQuotes.get(segment) ?? null;
}

function quoting<T extends MessageSegment>(
  segment: T,
  quote: ToolCallQuotedPersonMessage | undefined,
): T {
  if (quote !== undefined) segmentQuotes.set(segment, quote);
  return segment;
}

/**
 * For each send to the person a subagent made, the id of the turn's own
 * subagent card it was lifted out of: the card the full transcript draws it
 * in, the outermost one when subagents nest.
 */
const liftedSendCards = new WeakMap<MessageSegment, string>();

/**
 * The subagent card a projected send was lifted out of, or `null` for a send
 * the bot made itself.
 */
export function courierLiftedSendCard(segment: MessageSegment): string | null {
  return liftedSendCards.get(segment) ?? null;
}

/**
 * The artifact-stamped calls and the clean sends to the person a subagent
 * made, at any depth, in block order, each send as the text the person reads.
 * The subagent's card is dropped; these are the only part of it the person
 * sees. `cardId` is the turn's own subagent card they all sit under.
 */
function nestedKeptCalls(
  children: ReadonlyArray<SubagentChildSegment>,
  cardId: string,
): ReadonlyArray<MessageSegment> {
  return children.flatMap((child) => {
    if (child.kind === "subagent") {
      return nestedKeptCalls(child.children, cardId);
    }
    if (child.kind !== "tool") return [];
    if (child.agentMessageSend?.receiverAgentId === COURIER_PERSON_RECIPIENT) {
      const sends = projectToolSegment(child);
      for (const send of sends) liftedSendCards.set(send, cardId);
      return sends;
    }
    return child.artifact === null ? [] : [child];
  });
}

/**
 * An error the person has to see: the one a failed turn ended on (its
 * recovery anchor), and the error on a chat event's own row, which a failed
 * send's notification points at because no turn took the send.
 */
function isShownError(row: ChatMessage, segmentId: string): boolean {
  return (
    segmentId === row.manualRungAnchorId || row.id.startsWith(EVENT_ROW_PREFIX)
  );
}

/** What every chat event's row id starts with. */
const EVENT_ROW_PREFIX = chatTranscriptEventRowId("");

/** The settled card is the row's anchor error with the notice it absorbs. */
function isSettledCardPart(row: ChatMessage, segmentId: string): boolean {
  if (row.routingSettledNoticeId === undefined) return false;
  return (
    segmentId === row.routingSettledNoticeId ||
    segmentId === row.manualRungAnchorId
  );
}

/** An answered or skipped question; a pending, failed or forked one is not the person's. */
function isSettledQuestion(segment: InterviewSegment): boolean {
  if (segment.status === "streaming" || segment.forkedWithoutAnswer) {
    return false;
  }
  return segment.outcome === "answered" || segment.outcome === "skipped";
}
