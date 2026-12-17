import {
  COURIER_PERSON_RECIPIENT,
  isBotGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { isRepeatWaitingOnRequest } from "@/lib/chat/denied-command-attempts";
import { isBotGreetingRow } from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  courierExchangeOf,
  joinedExchangePeers,
  leadingExchangeCount,
  markCourierExchange,
  NO_EXCHANGE_PEERS,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import {
  courierDocumentsOf,
  joinedDocumentChanges,
  markCourierDocuments,
  withDocumentChanges,
} from "@/components/courier/courier-documents";
import { isCourierLine } from "@/components/courier/courier-lines";
import type {
  ApprovalSegment,
  ArtifactOperationSegment,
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
  /**
   * The bots and threads of the task a send to draws as a line, by the chat
   * id a send names, to the chat the line names.
   */
  readonly exchangePeers: CourierExchangePeers;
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
 * - each send the agent made to a bot or a thread of the task that finished
 *   cleanly, as a copy of its segment marked with the chat its line names
 *   (`courierExchangeOf`) and timed by its send, with no clock of its own;
 *   sends one after another with nothing kept between them in one turn are
 *   one line, on the first, naming each chat once (across turns, see
 *   {@link joinCourierLinesAcrossRows});
 * - each message a bot or a thread of the task sent this chat, as a copy of
 *   its row marked the same way (one after another, see
 *   {@link joinCourierLinesAcrossRows});
 * - the documents the agent created, edited or deleted, one after another
 *   with nothing kept between them in one turn, as one line on the first
 *   change's segment (a copy, timed by that change, marked with every
 *   document it touched: `courierDocumentsOf`); a run that only created and
 *   deleted again draws nothing (across turns, see
 *   {@link joinCourierLinesAcrossRows});
 * - tool calls stamped with an artifact, including the stamped calls a
 *   subagent made, lifted out of its dropped card in order under their own
 *   ids, and the cards the host wrote for changed skills;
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
 * judge, and messages workers and Traycer sent this chat. An assistant row left with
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
  const { exchangePeers } = input;
  const judging = input.judgingApprovalIds;
  const projectedRows = projectedRowsFor(exchangePeers);
  const projected: ChatMessage[] = [];
  let inGreetingTurn = false;
  for (const row of input.messages) {
    if (row.role === "user") inGreetingTurn = isBotGreetingRow(row);
    const decisionKey = rowDecisionKey(row, judging);
    let entry = projectedRows.get(row);
    if (entry === undefined || entry.decisionKey !== decisionKey) {
      entry = { row: projectRow(row, { judging, exchangePeers }), decisionKey };
      projectedRows.set(row, entry);
    }
    if (entry.row === null) continue;
    const shown = inGreetingTurn ? greetingTurnRow(entry.row) : entry.row;
    if (shown !== null) projected.push(shown);
  }
  return projected;
};

/**
 * `rows` (projected) with each turn that opens with lines right after a turn
 * that ended on one of the same kind, the same day, joined into that line: it
 * names each chat or document once, and the turn keeps the rest, or is not
 * drawn when nothing is left; a documents line the join leaves with nothing
 * to show is not drawn either, nor a turn it leaves empty; and each message
 * from a bot or a thread right after another, the same day, joined into the
 * first one's line. Only rows `adjacent` says nothing unloaded stands between
 * are joined.
 */
export function joinCourierLinesAcrossRows(
  rows: ReadonlyArray<ChatMessage>,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): ReadonlyArray<ChatMessage> {
  let joinedAny = false;
  const joinedRows: ChatMessage[] = [];
  // For each joined row, the last source row it holds: what the next row
  // must follow, so a long run is checked one step at a time, and a row a
  // join leaves with nothing takes its sources with it.
  const lastSources: ChatMessage[] = [];
  for (const row of rows) {
    const previous = joinedRows.at(-1);
    const lastSource = lastSources.at(-1);
    const follows = (): boolean =>
      lastSource !== undefined && adjacent(lastSource, row);
    const joined =
      previous === undefined
        ? null
        : (linesJoinedAcrossRows(previous, row, follows) ??
          documentsJoinedAcrossRows(previous, row, follows) ??
          receivedJoinedAcrossRows(previous, row, follows));
    if (joined === null) {
      joinedRows.push(row);
      lastSources.push(row);
      continue;
    }
    joinedAny = true;
    if (joined.previous === null) {
      joinedRows.pop();
      lastSources.pop();
    } else {
      joinedRows[joinedRows.length - 1] = joined.previous;
      lastSources[lastSources.length - 1] = row;
    }
    if (joined.rest !== null) {
      joinedRows.push(joined.rest);
      lastSources.push(row);
    }
  }
  return joinedAny ? joinedRows : rows;
}

/**
 * Whether no row the transcript holds but has not loaded stands between two
 * loaded rows, by its index: two rows it does not index (a live row) are not
 * known to be next to each other. Asked only for rows that could join, so the
 * loaded rows are listed once, at the first question.
 */
export function courierRowsAdjacent(
  messages: readonly ChatMessage[],
  transcriptWindow: TranscriptWindow | null,
): (earlier: ChatMessage, later: ChatMessage) => boolean {
  if (transcriptWindow === null) return () => true;
  let loaded: ReadonlySet<string> | null = null;
  return (earlier, later) => {
    const ordinals = skeletonOrdinalByRowId(transcriptWindow.skeleton);
    const from = ordinals.get(earlier.id);
    const to = ordinals.get(later.id);
    if (from === undefined || to === undefined || to <= from) return false;
    if (to === from + 1) return true;
    loaded ??= new Set(messages.map((message) => message.id));
    for (let ordinal = from + 1; ordinal < to; ordinal += 1) {
      const rowId = transcriptWindow.skeleton[ordinal]?.rowId;
      if (rowId === undefined || !loaded.has(rowId)) return false;
    }
    return true;
  };
}

/**
 * Messages bots or threads sent this chat one after another, the same day,
 * with nothing between them: one line, on the first one's row, naming each
 * chat once; the later row is not drawn.
 */
function receivedJoinedAcrossRows(
  previous: ChatMessage,
  row: ChatMessage,
  follows: () => boolean,
): { readonly previous: ChatMessage; readonly rest: null } | null {
  const before = courierExchangeOf(previous);
  const after = courierExchangeOf(row);
  if (before?.direction !== "received" || after?.direction !== "received") {
    return null;
  }
  if (!sameLocalDay(rowTime(previous), rowTime(row))) return null;
  if (!follows()) return null;
  const held = joinedRows.get(row);
  if (held?.previous === previous && held.joined.rest === null) {
    return { previous: held.joined.previous, rest: null };
  }
  // A segments array of its own, which the list compares, so the line is
  // drawn again with the chats it now names.
  const line = markCourierExchange(
    { ...previous, segments: [...previous.segments] },
    {
      direction: "received",
      peers: joinedExchangePeers(before.peers, after.peers),
      messageId: before.messageId,
    },
  );
  joinedRows.set(row, { previous, joined: { previous: line, rest: null } });
  return { previous: line, rest: null };
}

function rowTime(row: ChatMessage): number {
  return row.sentAt ?? row.createdAt;
}

/** One join of {@link joinCourierLinesAcrossRows}, or `null` for none. */
function linesJoinedAcrossRows(
  previous: ChatMessage,
  row: ChatMessage,
  follows: () => boolean,
): {
  readonly previous: ChatMessage;
  readonly rest: ChatMessage | null;
} | null {
  if (previous.role !== "assistant" || row.role !== "assistant") return null;
  const last = previous.segments.at(-1);
  const line = last === undefined ? null : courierExchangeOf(last);
  const leading = leadingExchangeCount(row.segments);
  if (last === undefined || line === null || leading === 0) return null;
  const lineAt = courierSegmentTime(last);
  const nextAt = courierSegmentTime(row.segments[0]);
  if (lineAt === null || nextAt === null || !sameLocalDay(lineAt, nextAt)) {
    return null;
  }
  if (!follows()) return null;
  const held = joinedRows.get(row);
  if (held?.previous === previous) return held.joined;
  const peers = row.segments
    .slice(0, leading)
    .reduce(
      (joined, segment) =>
        joinedExchangePeers(joined, courierExchangeOf(segment)?.peers ?? []),
      line.peers,
    );
  const joinedLine = timed(
    markCourierExchange(
      { ...last },
      { direction: "sent", peers, messageId: line.messageId },
    ),
    lineAt,
  );
  const rest = row.segments.slice(leading);
  const joined = {
    previous: {
      ...previous,
      segments: [...previous.segments.slice(0, -1), joinedLine],
    },
    rest: rest.length === 0 ? null : { ...row, segments: rest },
  };
  joinedRows.set(row, { previous, joined });
  return joined;
}

/**
 * A turn that opens with a documents line right after a turn that ended on
 * one, the same day, with nothing between them: one line, on the earlier
 * one's segment, naming each document once. `previous` is `null` when the
 * joined line has nothing left to show and was the earlier turn's only
 * segment.
 */
function documentsJoinedAcrossRows(
  previous: ChatMessage,
  row: ChatMessage,
  follows: () => boolean,
): {
  readonly previous: ChatMessage | null;
  readonly rest: ChatMessage | null;
} | null {
  if (previous.role !== "assistant" || row.role !== "assistant") return null;
  const last = previous.segments.at(-1);
  const first = row.segments.at(0);
  if (last === undefined || first === undefined) return null;
  const line = courierDocumentsOf(last);
  const next = courierDocumentsOf(first);
  if (line === null || next === null) return null;
  const lineAt = courierSegmentTime(last);
  const nextAt = courierSegmentTime(first);
  if (lineAt === null || nextAt === null || !sameLocalDay(lineAt, nextAt)) {
    return null;
  }
  if (!follows()) return null;
  const held = joinedDocumentRows.get(row);
  if (held?.previous === previous) return held.joined;
  const documents = joinedDocumentChanges(line.documents, next.documents);
  const kept = previous.segments.slice(0, -1);
  if (documents.length > 0) {
    // A segment of its own, which the list compares, so the line is drawn
    // again with the documents it now names.
    kept.push(timed(markCourierDocuments({ ...last }, { documents }), lineAt));
  }
  const rest = row.segments.slice(1);
  const joined = {
    previous: kept.length === 0 ? null : { ...previous, segments: kept },
    rest: rest.length === 0 ? null : { ...row, segments: rest },
  };
  joinedDocumentRows.set(row, { previous, joined });
  return joined;
}

/** Each turn's documents join, held while the turn before it is the same. */
const joinedDocumentRows = new WeakMap<
  ChatMessage,
  {
    readonly previous: ChatMessage;
    readonly joined: {
      readonly previous: ChatMessage | null;
      readonly rest: ChatMessage | null;
    };
  }
>();

/** Each joined turn's result, held while the turn before it is the same. */
const joinedRows = new WeakMap<
  ChatMessage,
  {
    readonly previous: ChatMessage;
    readonly joined: {
      readonly previous: ChatMessage;
      readonly rest: ChatMessage | null;
    };
  }
>();

function sameLocalDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/**
 * A kept row of a greeting turn as the bots view draws it: whole when it
 * carries something for the person; otherwise without the error or notice
 * the failed greeting ended on, keeping only a warning that a command ran
 * unchecked, and `null` when nothing is left.
 */
function greetingTurnRow(row: ChatMessage): ChatMessage | null {
  const reachesPerson = row.segments.some(
    (segment) =>
      segment.kind !== "error" &&
      segment.kind !== "provider_notice" &&
      !isCourierLine(segment),
  );
  if (reachesPerson) return row;
  // A line naming the chats it messaged or the documents it changed stays,
  // as a warning does.
  const kept = row.segments.filter(
    (segment) =>
      isCourierLine(segment) ||
      (segment.kind === "provider_notice" &&
        isUncheckedCommandNotice(segment.id)),
  );
  if (kept.length === 0) return null;
  return kept.length === row.segments.length ? row : { ...row, segments: kept };
}

/**
 * Whether the bot view never draws a row, from its index entry alone, before
 * its body loads: a message another agent sent, which
 * {@link projectCourierTranscript} drops unless it is the person's answer to
 * a request or comes from a bot or a thread. The index does not say who sent
 * it, so a line for a bot's or a thread's message takes no place until its
 * body loads, and then appears. Every other row is decided by its body, and so is a new bot's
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
  readonly exchangePeers: CourierExchangePeers;
}

/**
 * Rendered rows are immutable and an unchanged row keeps its identity across
 * renders. A row's projection reads that row, which of its approvals the
 * judge holds, and the chats its sends' lines name, so it is decided once
 * per row, decision and set of chats: each set of chats has its cache, kept
 * while that set is, so a reader with none (a thread's reply count) and the
 * list never evict each other's rows. A streamed token then re-projects only
 * the row it changed, and every other kept row keeps the identity the list
 * compares.
 */
interface ProjectedRowEntry {
  readonly row: ChatMessage | null;
  readonly decisionKey: string;
}
const projectedRowsByPeers = new WeakMap<
  CourierExchangePeers,
  WeakMap<ChatMessage, ProjectedRowEntry>
>();

function projectedRowsFor(
  exchangePeers: CourierExchangePeers,
): WeakMap<ChatMessage, ProjectedRowEntry> {
  let rows = projectedRowsByPeers.get(exchangePeers);
  if (rows === undefined) {
    rows = new WeakMap();
    projectedRowsByPeers.set(exchangePeers, rows);
  }
  return rows;
}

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
 * The agent a send to another agent went to, by the receipt's full id where
 * it has one: the send names the id, or a prefix of it, the agent wrote.
 * `null` for a send to the person and for any other call.
 */
function agentReceiverOf(segment: ToolSegment): string | null {
  const send = segment.agentMessageSend;
  if (send === null || send.receiverAgentId === COURIER_PERSON_RECIPIENT) {
    return null;
  }
  return segment.agentMessageReceipt?.receiverAgentId ?? send.receiverAgentId;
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
    if (
      row.agentSenderInfo === null ||
      requestIdOfAnswerMessage(row.id) !== null
    ) {
      return row;
    }
    // A message a bot or a thread sent this chat: a line naming it. One from
    // a worker, or from Traycer, is not drawn.
    const peer = decision.exchangePeers.get(row.agentSenderInfo.agentId);
    return peer === undefined
      ? null
      : markCourierExchange(
          { ...row },
          // A received row's own id is the receipt its sender's send carries.
          { direction: "received", peers: [peer], messageId: row.id },
        );
  }
  if (row.role !== "assistant") return null;
  const segments = joinedExchangeLines(
    documentLines(
      row.segments.flatMap((segment) =>
        projectSegment(segment, row, decision.exchangePeers),
      ),
    ),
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

/**
 * Sends to bots or threads one after another, with nothing kept between them,
 * as one line: the first send's, naming each chat once, in order.
 */
function joinedExchangeLines(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  if (segments.length < 2) return segments;
  const joined: MessageSegment[] = [];
  let line: {
    readonly segment: MessageSegment;
    peers: ReadonlyArray<string>;
    readonly messageId: string | null;
  } | null = null;
  for (const segment of segments) {
    const exchange = courierExchangeOf(segment);
    if (exchange === null) {
      line = null;
      joined.push(segment);
    } else if (line === null) {
      line = {
        segment,
        peers: exchange.peers,
        messageId: exchange.messageId,
      };
      joined.push(segment);
    } else {
      // A line is a copy this projection made, so it can be marked again.
      line.peers = joinedExchangePeers(line.peers, exchange.peers);
      markCourierExchange(line.segment, {
        direction: "sent",
        peers: line.peers,
        messageId: line.messageId,
      });
    }
  }
  return joined.length === segments.length ? segments : joined;
}

/**
 * Document changes one after another on one local day, with nothing kept
 * between them, as one line: a copy of the first change's segment, at its
 * time, naming each document once. A run with nothing left to show (created
 * and deleted again) is not drawn.
 */
function documentLines(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  if (!segments.some((segment) => segment.kind === "artifact_operation")) {
    return segments;
  }
  const lines: MessageSegment[] = [];
  let run: ArtifactOperationSegment[] = [];
  const closeRun = (): void => {
    if (run.length === 0) return;
    const first = run[0];
    const documents = withDocumentChanges([], run);
    run = [];
    if (documents.length === 0) return;
    lines.push(
      timed(markCourierDocuments({ ...first }, { documents }), first.changedAt),
    );
  };
  for (const segment of segments) {
    if (segment.kind === "artifact_operation") {
      const first = run.at(0);
      if (
        first !== undefined &&
        !sameLocalDay(first.changedAt, segment.changedAt)
      ) {
        closeRun();
      }
      run.push(segment);
      continue;
    }
    closeRun();
    lines.push(segment);
  }
  closeRun();
  return lines;
}

function projectSegment(
  segment: MessageSegment,
  row: ChatMessage,
  exchangePeers: CourierExchangePeers,
): ReadonlyArray<MessageSegment> {
  switch (segment.kind) {
    case "tool":
      return projectToolSegment(segment, exchangePeers);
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
  exchangePeers: CourierExchangePeers,
): ReadonlyArray<MessageSegment> {
  // A question the agent raised for the person, open or settled: its own card.
  if (segment.request !== undefined) return [segment];
  const receiver = agentReceiverOf(segment);
  if (receiver !== null) {
    // A message to a bot or a thread that went out: a line naming it. One to
    // a worker, or one that did not go out, is not drawn.
    // It keeps its send's time, for the day it is drawn in, and shows none.
    const peer = exchangePeers.get(receiver);
    return peer !== undefined && finishedCleanly(segment)
      ? [
          timed(
            markCourierExchange(
              { ...segment },
              {
                direction: "sent",
                peers: [peer],
                messageId: segment.agentMessageReceipt?.messageId ?? null,
              },
            ),
            segment.startedAt,
          ),
        ]
      : [];
  }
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
                ...(segment.nextSteps === undefined
                  ? {}
                  : { nextSteps: segment.nextSteps }),
              },
              segment.startedAt,
            ),
            segment.quotedPersonMessage,
          ),
        ]
      : [];
  }
  return segment.artifact === null && segment.skillChange === undefined
    ? []
    : [timed(segment, segment.startedAt)];
}

/**
 * When each projected segment was sent or decided, for those whose data says:
 * a send to the person, an artifact call and a skill card by the call's own
 * start, a documents line by its first change, and the person's file-edit
 * decision by its event. A segment the data
 * gives no time is absent, and its turn's other times stand around it.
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
 * The artifact-stamped calls, the skill cards and the clean sends to the
 * person a subagent made, at any depth, in block order, each send as the text
 * the person reads.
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
      const sends = projectToolSegment(child, NO_EXCHANGE_PEERS);
      for (const send of sends) liftedSendCards.set(send, cardId);
      return sends;
    }
    return child.artifact === null && child.skillChange === undefined
      ? []
      : [child];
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
