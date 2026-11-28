import { isReservedAgentId } from "@traycer/protocol/host/agent/roles";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  assistantRowTurnKey,
  chatTranscriptEventRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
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
  /**
   * The approvals an automatic judge is still deciding, by approval id (an
   * approval segment's id). Not the person's to answer, so the bot is still
   * working, not waiting on them.
   */
  readonly judgingApprovalIds: ReadonlySet<string>;
  /**
   * Whether the bot is working now: a turn running, or a message waiting to
   * start one. The last exchange keeps its last text back until it stops or
   * waits on the person, so a text that a following turn sends to the person
   * is never drawn first.
   */
  readonly working: boolean;
}

/**
 * What a chat's transcript draws in the bot layout: rendered rows in, rendered
 * rows out, in source order.
 *
 * Kept:
 * - the person's own messages, as written;
 * - each send the agent addressed to the person that finished cleanly, as a
 *   text segment under the send's own segment id;
 * - in an exchange (a person's message and everything up to their next one)
 *   with no such send, once the bot has stopped or waits on the person's
 *   answer, the last plain text of a turn the person or another agent
 *   started, so a chat
 *   whose agent never addressed the person still reads as a conversation. A
 *   turn Traycer's own message started answers Traycer, not the person;
 * - before each question or approval the person sees, waiting or settled,
 *   the last plain text since the one before it, when nothing in between was
 *   a send to them: the bot's reason stays with the card and the answer,
 *   until a send to them follows it in the exchange;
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
 *   carries the working indicator; a turn waiting on the person's answer to
 *   a question or an approval is drawn as not running, so it carries none.
 *
 * Dropped: everything else, including reasoning, every other plain text,
 * subagent cards, every other tool call, a question or an approval still
 * open, an approval still with the judge, messages other agents sent this
 * chat, and an assistant row left with nothing. A dropped row is simply absent from the result, which the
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
  const judging = input.judgingApprovalIds;
  const keptByTurn = keptTextsByTurn(input.messages, judging, input.working);
  const projected: ChatMessage[] = [];
  for (const row of input.messages) {
    const kept = keptByTurn.get(turnKeyOf(row)) ?? NO_KEPT_TEXTS;
    const decisionKey = rowDecisionKey(row, kept, judging);
    let entry = projectedRows.get(row);
    if (entry === undefined || entry.decisionKey !== decisionKey) {
      entry = {
        row: projectRow(row, { keptTextIds: kept.ids, judging }),
        decisionKey,
      };
      projectedRows.set(row, entry);
    }
    if (entry.row !== null) projected.push(entry.row);
  }
  return projected;
};

/** The plain texts a turn keeps, with a key that changes when they do. */
interface KeptTexts {
  readonly ids: ReadonlySet<string>;
  readonly key: string;
}

const NO_KEPT_TEXTS: KeptTexts = { ids: new Set(), key: "" };

/** What a row's projection reads beyond the row itself. */
interface RowDecision {
  readonly keptTextIds: ReadonlySet<string>;
  readonly judging: ReadonlySet<string>;
}

/**
 * Rendered rows are immutable and an unchanged row keeps its identity across
 * renders. A row's projection reads that row, the texts its turn keeps and
 * which of its approvals the judge holds, so it is decided once per row and
 * decision. A streamed token then re-projects only the row it changed, and
 * every other kept row keeps the identity the list compares.
 */
interface ProjectedRowEntry {
  readonly row: ChatMessage | null;
  readonly decisionKey: string;
}
const projectedRows = new WeakMap<ChatMessage, ProjectedRowEntry>();

function rowDecisionKey(
  row: ChatMessage,
  kept: KeptTexts,
  judging: ReadonlySet<string>,
): string {
  if (judging.size === 0 || row.role !== "assistant") return kept.key;
  const held = row.segments
    .filter((segment) => segment.kind === "approval" && judging.has(segment.id))
    .map((segment) => segment.id);
  return held.length === 0 ? kept.key : JSON.stringify([kept.key, held]);
}

/**
 * A steer splits one turn into several assistant rows, so the turn is what
 * has a send to the person or a last text. Its rows share a `turnId`, or,
 * where history recorded none, the turn key in their row ids.
 */
function turnKeyOf(row: ChatMessage): string {
  return row.turnId ?? assistantRowTurnKey(row.id) ?? row.id;
}

/**
 * The plain texts each assistant turn keeps, by {@link turnKeyOf}: its
 * reasons for the person's requests, and the last text of an exchange that
 * sent the person nothing, under the turn that wrote it.
 */
function keptTextsByTurn(
  messages: ReadonlyArray<ChatMessage>,
  judging: ReadonlySet<string>,
  working: boolean,
): ReadonlyMap<string, KeptTexts> {
  const turns = new Map<string, ChatMessage[]>();
  for (const row of messages) {
    if (row.role !== "assistant") continue;
    const key = turnKeyOf(row);
    const rows = turns.get(key);
    if (rows === undefined) turns.set(key, [row]);
    else rows.push(row);
  }
  const { exchanges, startedByTraycer } = exchangesOf(messages);
  const answered = textsBeforeLastSend(exchanges);
  const ids = new Map<string, string[]>();
  for (const [key, rows] of turns) {
    const reasons = reasonTextIdsOf(rows, judging).filter(
      (id) => !answered.has(id),
    );
    if (reasons.length > 0) ids.set(key, reasons);
  }
  const lastTurns = new Set((exchanges.at(-1) ?? []).map(turnKeyOf));
  exchanges.forEach((rows, index) => {
    // The bot works on the last exchange, and on one a steer ended while its
    // turn runs on into the last.
    const workedOn =
      index === exchanges.length - 1 ||
      rows.some((row) => lastTurns.has(turnKeyOf(row)));
    const last = lastTextOf(rows, {
      judging,
      startedByTraycer,
      working: working && workedOn,
    });
    if (last === null) return;
    const turnIds = ids.get(last.turnKey);
    if (turnIds === undefined) ids.set(last.turnKey, [last.id]);
    else if (!turnIds.includes(last.id)) turnIds.push(last.id);
  });
  const kept = new Map<string, KeptTexts>();
  for (const [key, turnIds] of ids) {
    kept.set(key, { ids: new Set(turnIds), key: turnIds.join("\n") });
  }
  return kept;
}

/**
 * The conversation's exchanges in order, each the assistant rows from one of
 * the person's messages up to their next, with the turns a message from
 * Traycer itself started (`isReservedAgentId`), such as its reminder at the
 * end of a turn that sent the person nothing. A message the person steered
 * into a running turn opens an exchange too: a send before it does not
 * answer it.
 */
function exchangesOf(messages: ReadonlyArray<ChatMessage>): {
  readonly exchanges: ReadonlyArray<ReadonlyArray<ChatMessage>>;
  readonly startedByTraycer: ReadonlySet<string>;
} {
  const exchanges: ChatMessage[][] = [[]];
  const seenTurns = new Set<string>();
  const startedByTraycer = new Set<string>();
  let lastUserRow: ChatMessage | null = null;
  for (const row of messages) {
    if (row.role === "user") {
      lastUserRow = row;
      if (row.agentSenderInfo === null) exchanges.push([]);
      continue;
    }
    if (row.role !== "assistant") continue;
    const key = turnKeyOf(row);
    if (!seenTurns.has(key)) {
      seenTurns.add(key);
      const sender = lastUserRow?.agentSenderInfo ?? null;
      if (sender !== null && isReservedAgentId(sender.agentId)) {
        startedByTraycer.add(key);
      }
    }
    exchanges[exchanges.length - 1].push(row);
  }
  return { exchanges, startedByTraycer };
}

/**
 * The plain texts a clean send to the person follows in their exchange. That
 * send is what the person reads, and it may repeat them, so a text kept as a
 * card's reason goes once one comes.
 */
function textsBeforeLastSend(
  exchanges: ReadonlyArray<ReadonlyArray<ChatMessage>>,
): ReadonlySet<string> {
  const before = new Set<string>();
  for (const rows of exchanges) {
    const segments = rows.flatMap((row) => row.segments);
    const lastSend = segments.findLastIndex(isCleanPersonSend);
    for (const segment of segments.slice(0, Math.max(lastSend, 0))) {
      if (isPlainText(segment)) before.add(segment.id);
    }
  }
  return before;
}

/**
 * An exchange's last plain text, once it has no clean send to the person and
 * the bot is not working on it, or waits on the person's answer to a question
 * or an approval in it: the text of a turn the person or another agent
 * started, under that turn's key. `null` while any of it still runs and waits
 * on nobody, so working notes never flash up as a reply that a later send
 * replaces.
 */
function lastTextOf(
  rows: ReadonlyArray<ChatMessage>,
  input: {
    readonly judging: ReadonlySet<string>;
    readonly startedByTraycer: ReadonlySet<string>;
    readonly working: boolean;
  },
): { readonly id: string; readonly turnKey: string } | null {
  const paused = rows.some((row) =>
    row.segments.some((segment) => waitsOnPerson(segment, input.judging)),
  );
  if (input.working && !paused) return null;
  let last: { readonly id: string; readonly turnKey: string } | null = null;
  for (const row of rows) {
    if (row.runState !== null && !paused) return null;
    const turnKey = turnKeyOf(row);
    for (const segment of row.segments) {
      if (isCleanPersonSend(segment)) return null;
      if (isPlainText(segment) && !input.startedByTraycer.has(turnKey)) {
        last = { id: segment.id, turnKey };
      }
    }
  }
  return last;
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
  decision: RowDecision,
): ChatMessage | null {
  if (row.role === "user") return row.agentSenderInfo === null ? row : null;
  if (row.role !== "assistant") return null;
  const segments = row.segments.flatMap((segment) =>
    projectSegment(segment, row, decision.keptTextIds),
  );
  const runState = row.segments.some((segment) =>
    waitsOnPerson(segment, decision.judging),
  )
    ? null
    : row.runState;
  if (segments.length === 0 && runState === null) return null;
  const unchanged =
    runState === row.runState &&
    segments.length === row.segments.length &&
    segments.every((segment, index) => segment === row.segments[index]);
  return unchanged ? row : { ...row, segments, runState };
}

/**
 * A turn's reasons, in order: before each question or approval the person
 * sees, the last plain text since the request before it, unless the turn
 * sent the person a message in between, which already says why. It stays
 * once the person has answered, so the settled card and the answer keep
 * their context, until a send follows it (`textsBeforeLastSend`). An approval still with the judge is not a request to the
 * person and is passed over.
 */
function reasonTextIdsOf(
  rows: ReadonlyArray<ChatMessage>,
  judging: ReadonlySet<string>,
): string[] {
  const segments = rows.flatMap((row) => row.segments);
  const kept: string[] = [];
  let since = 0;
  for (let index = 0; index < segments.length; index += 1) {
    if (!isPersonRequest(segments[index], judging)) continue;
    const reason = reasonIn(segments.slice(since, index));
    if (reason !== null) kept.push(reason);
    since = index + 1;
  }
  return kept;
}

/** The last plain text of `between`, unless a send to the person is there. */
function reasonIn(between: ReadonlyArray<MessageSegment>): string | null {
  if (between.some(isCleanPersonSend)) return null;
  const last = between.findLast(isPlainText);
  return last === undefined ? null : last.id;
}

/**
 * A question or an approval the person sees: waiting on them, answered or
 * skipped, or decided. An approval the judge still holds is not, nor a
 * question that failed or was forked away without an answer.
 */
function isPersonRequest(
  segment: MessageSegment,
  judging: ReadonlySet<string>,
): boolean {
  if (waitsOnPerson(segment, judging)) return true;
  if (segment.kind === "interview") return interviewLine(segment) !== null;
  return segment.kind === "approval" && segment.decision !== null;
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
  keptTextIds: ReadonlySet<string>,
): ReadonlyArray<MessageSegment> {
  switch (segment.kind) {
    case "tool":
      return projectToolSegment(segment);
    case "artifact_operation":
      return [segment];
    case "subagent":
      return nestedArtifactCalls(segment.children);
    case "text":
      return keptTextIds.has(segment.id) ? [segment] : [];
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
