import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ChatMessage,
  InterviewSegment,
  MessageSegment,
  SubagentChildSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

export interface CourierTranscriptInput {
  /** The rendered rows the transcript would otherwise draw. */
  readonly messages: ReadonlyArray<ChatMessage>;
}

/**
 * What a chat's transcript draws in the bot layout: rendered rows in, rendered
 * rows out, in source order.
 *
 * Kept:
 * - the person's own messages, as written;
 * - each send the agent addressed to the person that finished cleanly, as a
 *   text segment under the send's own segment id;
 * - in a settled turn with no such send, the turn's last plain text, so a
 *   chat whose agent never addressed the person still reads as a
 *   conversation;
 * - in a turn waiting on the person, the last plain text before what it
 *   waits on, when nothing since the person last answered it was a send to
 *   them;
 * - artifact cards and tool calls stamped with an artifact, including the
 *   stamped calls a subagent made, lifted out of its dropped card in order
 *   under their own ids;
 * - the settled routing card (its error and the notice it absorbs), the error
 *   a failed turn ended on, and the error row a failed send's notification
 *   points at;
 * - a decided approval, as its own segment, for its settled card;
 * - what the person chose on a question, answered or skipped, as a one-line
 *   text segment under its own id that {@link isCourierPersonSegment} names
 *   as the person's;
 * - the running turn's row, even when nothing else on it is kept, because it
 *   carries the working indicator; a turn waiting on an open question or an
 *   approval is drawn as not running, so it carries none.
 *
 * Dropped: everything else, including reasoning, every other plain text,
 * subagent cards, every other tool call, a question or an approval still
 * open, messages other agents sent this chat, and an assistant row left
 * with nothing. A dropped row is simply absent from the result, which the
 * list's withheld-row rule turns into an empty ordinal, so window and ordinal
 * hydration do not move. A kept row is the source row itself when nothing on
 * it changed, and otherwise a copy carrying the same id and segment ids, so
 * row keys hold.
 */
export type CourierTranscriptProjection = (
  input: CourierTranscriptInput,
) => ReadonlyArray<ChatMessage>;

export const projectCourierTranscript: CourierTranscriptProjection = (
  input,
) => {
  const fallbackByTurn = fallbackTextIdsByTurn(input.messages);
  const projected: ChatMessage[] = [];
  for (const row of input.messages) {
    const fallbackTextId = fallbackByTurn.get(turnKeyOf(row)) ?? null;
    let entry = projectedRows.get(row);
    if (entry === undefined || entry.fallbackTextId !== fallbackTextId) {
      entry = { row: projectRow(row, fallbackTextId), fallbackTextId };
      projectedRows.set(row, entry);
    }
    if (entry.row !== null) projected.push(entry.row);
  }
  return projected;
};

/**
 * Rendered rows are immutable and an unchanged row keeps its identity across
 * renders. A row's projection reads that row and its turn's fallback text, so
 * it is decided once per pair. A streamed token then re-projects only the row
 * it changed, and every other kept row keeps the identity the list compares.
 */
interface ProjectedRowEntry {
  readonly row: ChatMessage | null;
  readonly fallbackTextId: string | null;
}
const projectedRows = new WeakMap<ChatMessage, ProjectedRowEntry>();

/**
 * A steer splits one turn into several assistant rows that share its
 * `turnId`, so the turn is what has a send to the person or a last text.
 */
function turnKeyOf(row: ChatMessage): string {
  return row.turnId ?? row.id;
}

/** Each assistant turn's fallback text, by {@link turnKeyOf}. */
function fallbackTextIdsByTurn(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyMap<string, string | null> {
  const turns = new Map<string, ChatMessage[]>();
  for (const row of messages) {
    if (row.role !== "assistant") continue;
    const key = turnKeyOf(row);
    const rows = turns.get(key);
    if (rows === undefined) turns.set(key, [row]);
    else rows.push(row);
  }
  const fallback = new Map<string, string | null>();
  for (const [key, rows] of turns) fallback.set(key, fallbackTextIdOf(rows));
  return fallback;
}

/** Top-level only: a subagent's send never reaches the person. */
function isCleanPersonSend(segment: MessageSegment): boolean {
  return (
    segment.kind === "tool" &&
    segment.agentMessageSend?.receiverAgentId === COURIER_PERSON_RECIPIENT &&
    finishedCleanly(segment)
  );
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
  fallbackTextId: string | null,
): ChatMessage | null {
  if (row.role === "user") return row.agentSenderInfo === null ? row : null;
  if (row.role !== "assistant") return null;
  const segments = row.segments.flatMap((segment) =>
    projectSegment(segment, row, fallbackTextId),
  );
  const runState = row.segments.some(isOpenRequest) ? null : row.runState;
  if (segments.length === 0 && runState === null) return null;
  const unchanged =
    runState === row.runState &&
    segments.length === row.segments.length &&
    segments.every((segment, index) => segment === row.segments[index]);
  return unchanged ? row : { ...row, segments, runState };
}

/**
 * The text that speaks for a turn: its last plain text across all its rows,
 * once the turn has settled with no clean send to the person. A turn waiting
 * on the person speaks too, with the last plain text before what it waits on,
 * so the card comes with the bot's reason for it. A turn still working has
 * none, so its working notes never flash up as a reply that a later send
 * replaces.
 */
function fallbackTextIdOf(rows: ReadonlyArray<ChatMessage>): string | null {
  const segments = rows.flatMap((row) => row.segments);
  const openAt = segments.findIndex(isOpenRequest);
  if (openAt !== -1) return pausedTextId(segments.slice(0, openAt));
  if (rows.some((row) => row.runState !== null)) return null;
  if (segments.some(isCleanPersonSend)) return null;
  const last = segments.findLast(isPlainText);
  return last === undefined ? null : last.id;
}

/**
 * The last plain text since the person last answered this turn, unless the
 * turn has sent the person a message since then, which already says why it
 * waits. What came before that answer was read when the turn last waited.
 */
function pausedTextId(before: ReadonlyArray<MessageSegment>): string | null {
  const since = before.slice(before.findLastIndex(isSettledRequest) + 1);
  if (since.some(isCleanPersonSend)) return null;
  const last = since.findLast(isPlainText);
  return last === undefined ? null : last.id;
}

/** A question or an approval no longer waiting on the person. */
function isSettledRequest(segment: MessageSegment): boolean {
  return (
    (segment.kind === "interview" || segment.kind === "approval") &&
    !isOpenRequest(segment)
  );
}

/** The main agent's own prose, not a subagent's and not a browser reference. */
function isPlainText(segment: MessageSegment): boolean {
  return (
    segment.kind === "text" &&
    segment.parentId === undefined &&
    segment.browserSession === undefined &&
    segment.markdown.trim().length > 0
  );
}

/**
 * A question or an approval still waiting on the person. While one is open
 * the bot is waiting, not typing, so its turn is drawn as not running.
 */
function isOpenRequest(segment: MessageSegment): boolean {
  if (segment.kind === "interview") {
    return segment.status === "streaming" && !segment.forkedWithoutAnswer;
  }
  return segment.kind === "approval" && segment.decision === null;
}

function projectSegment(
  segment: MessageSegment,
  row: ChatMessage,
  fallbackTextId: string | null,
): ReadonlyArray<MessageSegment> {
  switch (segment.kind) {
    case "tool":
      return projectToolSegment(segment);
    case "artifact_operation":
      return [segment];
    case "subagent":
      return nestedArtifactCalls(segment.children);
    case "text":
      return segment.id === fallbackTextId ? [segment] : [];
    case "interview":
      return personLine(segment.id, interviewLine(segment), null);
    case "approval":
      return segment.decision === null ? [] : [segment];
    case "error":
      return isSettledCardPart(row, segment.id) || isShownError(row, segment.id)
        ? [segment]
        : [];
    case "provider_notice":
      return isSettledCardPart(row, segment.id) ? [segment] : [];
    default:
      return [];
  }
}

function projectToolSegment(
  segment: ToolSegment,
): ReadonlyArray<MessageSegment> {
  const send = segment.agentMessageSend;
  if (send?.receiverAgentId === COURIER_PERSON_RECIPIENT) {
    return finishedCleanly(segment)
      ? [
          timed(
            {
              id: segment.id,
              kind: "text",
              markdown: send.message,
              isStreaming: false,
            },
            segment.startedAt,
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

/**
 * The artifact-stamped calls a subagent made, at any depth, in block order.
 * The subagent's card is dropped; these are the only part of it the person
 * sees. Its sends stay hidden: only the main agent speaks to the person.
 */
function nestedArtifactCalls(
  children: ReadonlyArray<SubagentChildSegment>,
): ReadonlyArray<MessageSegment> {
  return children.flatMap((child) => {
    if (child.kind === "subagent") return nestedArtifactCalls(child.children);
    return child.kind === "tool" && child.artifact !== null ? [child] : [];
  });
}

/**
 * An error the person has to see: the one a failed turn ended on (its
 * recovery anchor), and the error of a row no turn produced, which a failed
 * send's notification points at.
 */
function isShownError(row: ChatMessage, segmentId: string): boolean {
  return segmentId === row.manualRungAnchorId || row.turnId === undefined;
}

/** The settled card is the row's anchor error with the notice it absorbs. */
function isSettledCardPart(row: ChatMessage, segmentId: string): boolean {
  if (row.routingSettledNoticeId === undefined) return false;
  return (
    segmentId === row.routingSettledNoticeId ||
    segmentId === row.manualRungAnchorId
  );
}

/**
 * The text segments the projection made from the person's own choices. A
 * projected row is cached per source row, so each such segment is one object
 * for as long as its row is unchanged.
 */
const personSegments = new WeakSet<MessageSegment>();

/** Whether a projected segment is the person's side of the conversation. */
export function isCourierPersonSegment(segment: MessageSegment): boolean {
  return personSegments.has(segment);
}

function personLine(
  id: string,
  markdown: string | null,
  at: number | null,
): ReadonlyArray<MessageSegment> {
  if (markdown === null) return [];
  const segment: MessageSegment = {
    id,
    kind: "text",
    markdown,
    isStreaming: false,
  };
  personSegments.add(segment);
  return [at === null ? segment : timed(segment, at)];
}

/** An answered or skipped question; a pending, failed or forked one is not the person's. */
function interviewLine(segment: InterviewSegment): string | null {
  if (segment.status === "streaming" || segment.forkedWithoutAnswer) {
    return null;
  }
  if (segment.outcome === "skipped") return "Skipped";
  if (segment.outcome !== "answered") return null;
  const values = segment.answers
    .flatMap((answer) => answer.values)
    .map((value) => oneLine(value))
    .filter((value) => value.length > 0);
  return values.length === 0
    ? "Answered"
    : `Answered: ${plainText(values.join(", "))}`;
}

const LINE_MAX = 80;

function oneLine(text: string): string {
  const line = text.split("\n", 1)[0].trim();
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

/** Text the bubble's markdown shows as written, with no emphasis or code. */
function plainText(text: string): string {
  return text.replace(/[\\`*_[\]<>~|#]/g, "\\$&");
}
