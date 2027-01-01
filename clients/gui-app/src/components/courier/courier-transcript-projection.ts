import { isConnectorCard } from "@/stores/chats/hidden-transcript-notices";
import { segmentKey, segmentSources } from "@/stores/chats/segment-block-ids";
import {
  isRecoveryReply,
  isReplyBubble,
  isReplySend,
} from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { replaceEqualDeep } from "@tanstack/react-query";
import { isBotGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import { singleSpecialSegment } from "@/components/chat/chat-special-segment";
import { focusedSandboxCard } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  isSendToPerson,
  personMessageOf,
  type PersonMessage,
} from "@traycer/protocol/persistence/chat-transcript/person-message";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import {
  assistantRowId,
  assistantRowTurnKey,
  chatTranscriptEventRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  focusedIndexLeavesOut,
  isRowLeftOut,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  ToolCallQuotedPersonMessage,
  ToolCallSkillChange,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import { pastEventsOf } from "@/components/chat/segments/past-events";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { agentSkillChange } from "@/components/chat/segments/worker-skills";
import { isRepeatWaitingOnRequest } from "@/lib/chat/denied-command-attempts";
import { isBotGreetingRow } from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  courierExchangeOf,
  joinedExchange,
  leadingExchangeCount,
  markCourierExchange,
  NO_EXCHANGE_PEERS,
  type CourierExchange,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import {
  courierDocumentsOf,
  joinedDocumentChanges,
  markCourierDocuments,
  withDocumentChanges,
} from "@/components/courier/courier-documents";
import {
  courierConnectorLineOf,
  drawnConnectorLine,
  markCourierConnectorLine,
  type DrawnConnectorLine,
} from "@/components/courier/courier-connector-lines";
import { isCourierLine, isLinesOnly } from "@/components/courier/courier-lines";
import {
  courierPlaceOf,
  drawnPlaceLine,
  markCourierPlace,
} from "@/components/courier/courier-places";
import {
  courierSkillChangesOf,
  joinedSkillChanges,
  markCourierSkillChanges,
} from "@/components/courier/courier-skills";
import {
  stampedEvent,
  unpostedOutsideTexts,
} from "@/components/courier/outside-events";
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
  readonly skeleton?: TranscriptWindow["skeleton"];
  readonly outsideView?: TranscriptWindow["outsideView"];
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
 * - each message the agent or one of its subagents posted into a service
 *   outside, whatever became of it, as a text segment under the call's own id
 *   carrying its stamp;
 * - its last words on a message from outside it is done with and posted
 *   nothing for, which nobody there got (`unpostedOutsideTexts`);
 * - each place outside the agent gave to a worker or a thread, as a quiet line
 *   (`courierPlaceOf`);
 * - each send the agent made to a bot or a thread of the task that went out
 *   or is known not to have arrived, as a copy of its segment marked with the
 *   chat its line names (`courierExchangeOf`) and whether it arrived, timed
 *   by its send, with no clock of its own;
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
 *   ids;
 * - the cards the host wrote for changed skills, one after another with
 *   nothing kept between them in one turn, as one line on the first change's
 *   segment (a copy, timed by that change, marked with every change:
 *   `courierSkillChangesOf`); across turns, and what draws nothing, as the
 *   documents line;
 * - a call the host stamped with a line about one of the bot's services (a
 *   change it made without asking, what it listens to, who gets its events),
 *   as that line (a copy of its segment marked with it:
 *   `courierConnectorLineOf`), one each; a change that asked first draws its
 *   line in the question's card, and the last two stand under the message that
 *   tells of them ({@link triggerLinesUnderMessages}), or that was saved with
 *   one ({@link lineOnMessage});
 * - the settled routing card (its error and the notice it absorbs), the error
 *   a failed turn ended on, and the error row a failed send's notification
 *   points at;
 * - the host's unchecked-command warning;
 * - the live worktree setup line while the latest outcome of a repository's
 *   setup is a failure, whole: its reason and Retry, then the retry's progress
 *   (a setup that finished or was cancelled is settled and not drawn, nor is a
 *   first run or one after that; the line above the message box names its
 *   step);
 * - a decided approval, as its own segment, for its settled card, except a
 *   repeat that only waits on a request another card carries;
 * - a question the person answered or skipped, as its own segment, for its
 *   settled card;
 * - stamped setup proposals and created sandbox cards, including those
 *   lifted from subagents, with the live cards' original identities;
 * - connector and trigger proposals, including settled ones and those under
 *   a subagent, as requests at their original position;
 * - a call that lists past events for the person, those under a subagent too;
 * - a call that answered a dashboard request with a preview, for the card with
 *   its Keep and Discard, those under a subagent too;
 * - a tool call stamped with a request (a question raised for the person),
 *   and a file change stamped with one (an edit's permission), open or
 *   settled, drawn by the request card.
 *
 * A new bot's greeting turn that sent the person nothing keeps no error or
 * notice of its own: the bot's empty start is drawn in its place, and the
 * error stays in the Detailed view. A warning that a command ran unchecked is kept.
 *
 * Dropped: everything else, including the rest of the agent's plain text,
 * reasoning, subagent cards, every other tool call, open questions and approvals
 * in ordinary turns, approvals still with the judge, and messages
 * workers and Traycer sent this chat. An assistant row left with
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

export const projectCourierTranscript: CourierTranscriptProjection = (input) =>
  projectRows(input, false);

// Open questions and approvals split outside activity lines. Only stamped
// permissions also appear inline. The others stay at the message box.
export const projectActivityTranscript: CourierTranscriptProjection = (input) =>
  projectRows(input, true);

type TurnBoundary = "outside" | "stop" | "none";

function turnBoundary(
  row: ChatMessage,
  input: CourierTranscriptInput,
): TurnBoundary {
  if (row.joiningOutside || row.outsideInputs?.byRow.size) return "outside";
  const first = row.outsideInputs?.unloadedStarter;
  const { skeleton } = input;
  if (first !== undefined && skeleton) {
    const ordinal = skeletonOrdinalByRowId(skeleton).get(first);
    const fact = ordinal === undefined ? undefined : skeleton[ordinal]?.outside;
    if (fact?.kind === "arrival") return "outside";
    // Older indexes cannot rule out an outside starter. Keep just the stop
    // until the starter loads, without exposing other hidden controls.
    if (!fact && input.outsideView === undefined && row.stopped) return "stop";
  }
  return "none";
}

function projectRows(
  input: CourierTranscriptInput,
  retainBoundaries: boolean,
): ReadonlyArray<ChatMessage> {
  const { exchangePeers } = input;
  const judging = input.judgingApprovalIds;
  const unpostedTexts = unpostedOutsideTexts(input.messages);
  const projectedRows = projectedRowsFor(exchangePeers);
  const projected: ChatMessage[] = [];
  let inGreetingTurn = false;
  for (const row of input.messages) {
    if (row.role === "user") inGreetingTurn = isBotGreetingRow(row);
    const boundary = retainBoundaries ? turnBoundary(row, input) : "none";
    const decisionKey =
      (boundary === "none" ? "" : boundary) +
      rowDecisionKey(row, judging, unpostedTexts);
    let entry = projectedRows.get(row);
    if (entry === undefined || entry.decisionKey !== decisionKey) {
      entry = {
        row: projectRow(row, {
          judging,
          exchangePeers,
          unpostedTexts,
          boundary,
        }),
        decisionKey,
      };
      projectedRows.set(row, entry);
    }
    if (entry.row === null) continue;
    const shown = inGreetingTurn ? greetingTurnRow(entry.row) : entry.row;
    if (shown !== null) projected.push(shown);
  }
  return projected;
}

/**
 * `rows` (projected) with lines one right after another, with nothing drawn
 * between them, joined into one line. Lines naming other chats join as
 * {@link joinedExchange} says, on the run's newest row (see
 * {@link exchangesJoined}), so a back and forth with one chat is one line
 * counting its messages; a documents line joins the documents line before it,
 * and a skills line the skills line before it, naming each thing once (see
 * {@link changesJoined}). A row a join leaves with
 * nothing is not drawn, and what a join leaves is joined in turn with what
 * is drawn next to it. Only rows `adjacent` says nothing unloaded stands between
 * are joined, and lines naming chats never across a day line.
 */
export function joinCourierLinesAcrossRows(
  rows: ReadonlyArray<ChatMessage>,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): ReadonlyArray<ChatMessage> {
  // Read only when lines that could join meet, so a chat with none never
  // walks its days here.
  let dayStarts: ReadonlySet<ChatMessage> | null = null;
  let joinedAny = false;
  const joined: JoinedRow[] = [];
  // The day line above rows a join left with nothing, which the list draws
  // above the row after them.
  let carriedDay = noDayLine;
  for (const row of rows) {
    const carried = carriedDay;
    carriedDay = noDayLine;
    let next: JoinedRow | null = {
      row,
      first: row,
      last: row,
      opensDay: () =>
        (dayStarts ??= courierDayStarts(rows)).has(row) || carried(),
    };
    while (next !== null) {
      const previous = joined.at(-1);
      if (previous === undefined) break;
      const join: RowJoin | null =
        exchangesJoined(previous, next, adjacent) ??
        changesJoined(previous, next, adjacent);
      if (join === null) break;
      joinedAny = true;
      joined.pop();
      if (join.next === null) {
        const gone = next;
        carriedDay =
          join.previous === null
            ? () => previous.opensDay() || gone.opensDay()
            : gone.opensDay;
      }
      next = join.next;
      // What a join leaves is tried again with the row before it: a
      // cancelled document can leave two lines side by side.
      if (join.previous !== null) joined.push(join.previous);
    }
    if (next !== null) joined.push(next);
  }
  return joinedAny ? joined.map((entry) => entry.row) : rows;
}

function noDayLine(): boolean {
  return false;
}

/** A row as the join draws it, with the source rows it starts and ends on. */
interface JoinedRow {
  readonly row: ChatMessage;
  readonly first: ChatMessage;
  readonly last: ChatMessage;
  /**
   * Whether the list draws a day line above its first source row, or above a
   * row a join left with nothing and folded into it.
   */
  readonly opensDay: () => boolean;
}

/**
 * Two rows drawn one after the other, joined: what is left of the earlier,
 * `null` when nothing is, and what is left of the later, `null` likewise.
 */
interface RowJoin {
  readonly previous: JoinedRow | null;
  readonly next: JoinedRow | null;
}

/**
 * The rows `rows` opens a local day with, as the list reads them down
 * ({@link courierDayOpened}): a day line is drawn above each.
 */
function courierDayStarts(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlySet<ChatMessage> {
  const walk: CourierDayWalk = { floor: Number.NEGATIVE_INFINITY, day: null };
  const starts = new Set<ChatMessage>();
  for (const row of rows) {
    if (courierDayOpened(walk, row) !== null) starts.add(row);
  }
  return starts;
}

/**
 * Whether no row the transcript holds but has not loaded stands between two
 * loaded rows, by their places in the transcript. The index streams from the
 * oldest row, so when a chat opens it names the newest rows last; a loaded
 * block names its own rows and where they start, so a row the index does not
 * name yet takes its place from its block. A live row neither names is drawn
 * after every row they do, so it follows one of those rows when every row
 * after that one is loaded; nothing is known to be next to anything after it.
 * A row the Focused index leaves out draws nothing, loaded or not, so it keeps
 * no two rows apart.
 * While the index is replaced, a place past the old one that has no name yet is
 * such a live row too: the new count already has it.
 * Asked only for rows that could join, so the loaded rows are listed once, at
 * the first question.
 */
export function courierRowsAdjacent(
  messages: readonly ChatMessage[],
  transcriptWindow: TranscriptWindow | null,
  exchangePeers: CourierExchangePeers,
): (earlier: ChatMessage, later: ChatMessage) => boolean {
  if (transcriptWindow === null) return () => true;
  const { rowCount, carriedSkeleton } = transcriptWindow;
  const addedSince = (ordinal: number): boolean =>
    carriedSkeleton.length > 0 && ordinal >= carriedSkeleton.length;
  let loaded: ReadonlySet<string> | null = null;
  const { ordinalOf, rowIdAt } = courierRowPlaces(transcriptWindow);
  return (earlier, later) => {
    const from = ordinalOf(earlier.id);
    if (from === undefined) return false;
    const to = ordinalOf(later.id) ?? rowCount;
    if (to <= from) return false;
    if (to === from + 1) return true;
    loaded ??= new Set(messages.map((message) => message.id));
    for (let ordinal = from + 1; ordinal < to; ordinal += 1) {
      if (isLeftOutAt(transcriptWindow, ordinal, exchangePeers)) continue;
      const rowId = rowIdAt(ordinal);
      if (rowId === undefined ? !addedSince(ordinal) : !loaded.has(rowId))
        return false;
    }
    return true;
  };
}

/** Where rows stand in the transcript, and the rows that stand there. */
export interface CourierRowPlaces {
  readonly ordinalOf: (rowId: string) => number | undefined;
  readonly rowIdAt: (ordinal: number) => string | undefined;
}

/**
 * By the index, and by the loaded blocks for a row it does not name yet. While
 * the index is replaced, a place neither names is still what the old one says,
 * as the list draws it: else every line over several turns would fall apart
 * until the new index arrives.
 */
export function courierRowPlaces(
  transcriptWindow: TranscriptWindow,
): CourierRowPlaces {
  const { skeleton, carriedSkeleton, spans } = transcriptWindow;
  let blocks: LoadedBlockRows | null = null;
  const blockRows = (): LoadedBlockRows => (blocks ??= loadedBlockRows(spans));
  const rowIdAt = (ordinal: number): string | undefined =>
    skeleton[ordinal]?.rowId ??
    blockRows().rowIdByOrdinal.get(ordinal) ??
    carriedSkeleton[ordinal]?.rowId;
  const carriedOrdinalOf = (rowId: string): number | undefined => {
    const ordinal = skeletonOrdinalByRowId(carriedSkeleton).get(rowId);
    return ordinal !== undefined && rowIdAt(ordinal) === rowId
      ? ordinal
      : undefined;
  };
  const namedAt = (rowId: string): number | undefined =>
    skeletonOrdinalByRowId(skeleton).get(rowId) ??
    blockRows().ordinalByRowId.get(rowId) ??
    carriedOrdinalOf(rowId);
  return {
    ordinalOf: (rowId) => {
      const turnKey = assistantRowTurnKey(rowId);
      return (
        namedAt(rowId) ??
        // A message that steers a running turn cuts it at once, and only the
        // next index names the pieces: until then they stand where it stood.
        (turnKey === null ? undefined : namedAt(assistantRowId(turnKey)))
      );
    },
    rowIdAt,
  };
}

/** The rows the loaded blocks name, by id and by place. */
interface LoadedBlockRows {
  readonly ordinalByRowId: ReadonlyMap<string, number>;
  readonly rowIdByOrdinal: ReadonlyMap<number, string>;
}

function loadedBlockRows(spans: TranscriptWindow["spans"]): LoadedBlockRows {
  const ordinalByRowId = new Map<string, number>();
  const rowIdByOrdinal = new Map<number, string>();
  for (const span of spans) {
    for (const [offset, rowId] of span.rowIds.entries()) {
      // An older host's block leaves a row unnamed until the index reaches it.
      if (rowId === "") continue;
      ordinalByRowId.set(rowId, span.fromOrdinal + offset);
      rowIdByOrdinal.set(span.fromOrdinal + offset, rowId);
    }
  }
  return { ordinalByRowId, rowIdByOrdinal };
}

/**
 * A row that ends on a line naming other chats (a message a bot or a thread
 * sent this chat, or a turn's last send) and a row that opens with such
 * lines, with nothing between them: the lines that join it
 * ({@link joinedExchange}) are one line on the LATER row, in place of the
 * first line it opens with, at the run's first message. The earlier row
 * keeps the rest, or is not drawn when nothing is left. The run is drawn on
 * its newest row, so rows that load above it only change what it says.
 */
function exchangesJoined(
  previous: JoinedRow,
  next: JoinedRow,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): RowJoin | null {
  const end = endingExchange(previous.row);
  const opening = openingExchanges(next.row);
  if (end === null || opening.length === 0 || next.opensDay()) return null;
  if (!adjacent(previous.last, next.first)) return null;
  const joined =
    heldJoin(exchangeJoins, previous.row, next.row) ??
    joinedExchangeRows(previous.row, next.row, end, opening);
  if (joined === null) return null;
  return joinedRows(previous, next, joined);
}

/**
 * The two rows of {@link exchangesJoined}, built: what is left of the earlier
 * row without the line it ended on, and the later row opening with the
 * joined line, or `null` when its first line does not join.
 */
function joinedExchangeRows(
  previous: ChatMessage,
  next: ChatMessage,
  end: CourierExchange,
  opening: ReadonlyArray<CourierExchange>,
): HeldRows | null {
  let exchange = end;
  let taken = 0;
  for (const line of opening) {
    const joined = joinedExchange(exchange, line);
    if (joined === null) break;
    exchange = joined;
    taken += 1;
  }
  if (taken === 0) return null;
  const kept = withoutEndingLine(previous);
  const rows = {
    previous: kept,
    // A row the join takes in whole (a message another chat sent, or a turn
    // of nothing but sends) stood between runs; the line keeps it there.
    next: withOpeningExchange(next, exchange, taken, {
      opensRun: kept === null,
      previous: lineAt(previous, -1),
    }),
  };
  lineSources.set(lineAt(rows.next, 0), {
    line: lineAt(previous, -1),
    row: previous,
  });
  exchangeJoins.set(next, { previous, rows });
  return rows;
}

/** What draws a line: a message another chat sent, or a turn's segment. */
type DrawnLine = ChatMessage | MessageSegment;

/**
 * By a line that took in an earlier one: that line, and the row it ended.
 * Held by the line and not its row, so a row that later gives its last line
 * away keeps the sources of the line it still opens with. One link for each
 * join, as a long run joins row by row.
 */
const lineSources = new WeakMap<
  DrawnLine,
  { readonly line: DrawnLine; readonly row: ChatMessage }
>();

/** The earlier rows that `row` draws names of, on the line it opens with. */
export function rowsNamedOn(row: ChatMessage): ReadonlyArray<ChatMessage> {
  const rows: ChatMessage[] = [];
  let source = lineSources.get(lineAt(row, 0));
  while (source !== undefined) {
    rows.push(source.row);
    source = lineSources.get(source.line);
  }
  return rows;
}

/** The first or the last line of `row`; a message is its own line. */
function lineAt(row: ChatMessage, index: 0 | -1): DrawnLine {
  const segment = row.role === "user" ? undefined : row.segments.at(index);
  return segment ?? row;
}

/** The rows a join drew, held while the row before it is the same. */
interface HeldRows {
  readonly previous: ChatMessage | null;
  readonly next: ChatMessage | null;
}

/** Each join's rows, by its later row, held while its earlier row is the same. */
type HeldJoins = WeakMap<
  ChatMessage,
  { readonly previous: ChatMessage; readonly rows: HeldRows }
>;

const exchangeJoins: HeldJoins = new WeakMap();
const changeJoins: HeldJoins = new WeakMap();

function heldJoin(
  joins: HeldJoins,
  previous: ChatMessage,
  next: ChatMessage,
): HeldRows | null {
  const held = joins.get(next);
  return held?.previous === previous ? held.rows : null;
}

/**
 * `previous` and `next` as a join left them: a row a join leaves with
 * nothing takes its source rows, and the day line above them, into the row
 * drawn after it.
 */
function joinedRows(
  previous: JoinedRow,
  next: JoinedRow,
  rows: HeldRows,
): RowJoin {
  const kept: JoinedRow | null =
    rows.previous === null
      ? null
      : {
          row: rows.previous,
          first: previous.first,
          last: rows.next === null ? next.last : previous.last,
          opensDay: previous.opensDay,
        };
  return {
    previous: kept,
    next:
      rows.next === null
        ? null
        : {
            row: rows.next,
            first: kept === null ? previous.first : next.first,
            last: next.last,
            opensDay:
              kept === null
                ? () => next.opensDay() || previous.opensDay()
                : next.opensDay,
          },
  };
}

/**
 * The line a row ends on: a message another chat sent, or a turn's last
 * segment; `null` for a row ending on anything else.
 */
function endingExchange(row: ChatMessage): CourierExchange | null {
  if (row.role === "user") return courierExchangeOf(row);
  if (row.role !== "assistant") return null;
  const last = row.segments.at(-1);
  return last === undefined ? null : courierExchangeOf(last);
}

/**
 * The lines a row opens with: a message another chat sent, whole, or the
 * sends a turn opens with, in order.
 */
function openingExchanges(row: ChatMessage): ReadonlyArray<CourierExchange> {
  if (row.role === "user") {
    const exchange = courierExchangeOf(row);
    return exchange === null ? [] : [exchange];
  }
  if (row.role !== "assistant") return [];
  return row.segments
    .slice(0, leadingExchangeCount(row.segments))
    .flatMap((segment) => {
      const exchange = courierExchangeOf(segment);
      return exchange === null ? [] : [exchange];
    });
}

/**
 * `row` without the line it ends on, or `null` when nothing else is left: a
 * message another chat sent is its line.
 */
function withoutEndingLine(row: ChatMessage): ChatMessage | null {
  if (row.role !== "assistant" || row.segments.length < 2) return null;
  return { ...row, segments: row.segments.slice(0, -1) };
}

/**
 * `row` opening with `exchange` in place of the first `taken` lines it opens
 * with: a copy, so the list draws the line again with what it now says. The
 * line keeps its own segment id and time, so the row's key and day stay as
 * they were, and opens a run (`courierLineOpensRun`) when `opensRun` or when
 * the line it replaces did.
 */
function withOpeningExchange(
  row: ChatMessage,
  exchange: CourierExchange,
  taken: number,
  {
    opensRun,
    previous,
  }: { readonly opensRun: boolean; readonly previous: DrawnLine },
): ChatMessage {
  const send =
    "kind" in previous ? previous : courierExchangeOf(previous)?.send;
  if (row.role === "user") {
    // A segments array of its own, which the list compares.
    return markCourierExchange(
      { ...row, segments: [...row.segments] },
      send?.blockAddresses ? { ...exchange, send } : exchange,
    );
  }
  const [first, ...rest] = row.segments;
  const at = courierSegmentTime(first);
  const sources = rest.slice(0, taken - 1);
  if (send) sources.push(send);
  const line = markCourierExchange(
    { ...first, ...segmentSources(first, sources) },
    exchange,
  );
  if (opensRun || runOpeningLines.has(first)) runOpeningLines.add(line);
  return {
    ...row,
    segments: [at === null ? line : timed(line, at), ...rest.slice(taken - 1)],
  };
}

/**
 * A turn that opens with a documents or a skills line right after a turn that
 * ended on one of the same kind, with nothing between them: one line, on the
 * earlier one's segment ({@link joinedChangesLine}).
 */
function changesJoined(
  previous: JoinedRow,
  next: JoinedRow,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): RowJoin | null {
  const joined =
    heldJoin(changeJoins, previous.row, next.row) ??
    joinedChangesRows(previous.row, next.row);
  if (joined === null || !adjacent(previous.last, next.first)) return null;
  return joinedRows(previous, next, joined);
}

/**
 * The two rows of {@link changesJoined}, built, or `null` when their lines do
 * not join. The earlier row is not drawn when the joined line has nothing left
 * to show and was its only segment.
 */
function joinedChangesRows(
  previous: ChatMessage,
  next: ChatMessage,
): HeldRows | null {
  if (previous.role !== "assistant" || next.role !== "assistant") return null;
  const last = previous.segments.at(-1);
  const first = next.segments.at(0);
  if (last === undefined || first === undefined) return null;
  const line = joinedChangesLine(last, first);
  if (line === null) return null;
  const kept = [...previous.segments.slice(0, -1), ...line];
  const rest = next.segments.slice(1);
  const rows = {
    previous: kept.length === 0 ? null : { ...previous, segments: kept },
    next: rest.length === 0 ? null : { ...next, segments: rest },
  };
  changeJoins.set(next, { previous, rows });
  return rows;
}

/**
 * A documents or a skills line and the next one of its kind, the same local
 * day, as one line: a copy of `line` at its time, which the list compares, so
 * it is drawn again with what it now says. Empty when the two leave nothing to
 * show, and `null` when they do not join.
 */
function joinedChangesLine(
  line: MessageSegment,
  following: MessageSegment,
): ReadonlyArray<MessageSegment> | null {
  const lineAt = courierSegmentTime(line);
  const followingAt = courierSegmentTime(following);
  if (
    lineAt === null ||
    followingAt === null ||
    !sameLocalDay(lineAt, followingAt)
  ) {
    return null;
  }
  const documents = courierDocumentsOf(line);
  const moreDocuments = courierDocumentsOf(following);
  if (documents !== null && moreDocuments !== null) {
    const joined = joinedDocumentChanges(
      documents.documents,
      moreDocuments.documents,
    );
    return joined.length === 0
      ? []
      : [
          timed(
            markCourierDocuments(
              { ...line, ...segmentSources(line, [following]) },
              { documents: joined },
            ),
            lineAt,
          ),
        ];
  }
  const changes = courierSkillChangesOf(line);
  const moreChanges = courierSkillChangesOf(following);
  if (changes === null || moreChanges === null) return null;
  const joined = joinedSkillChanges(changes, moreChanges);
  if (joined === null) return null;
  return joined.length === 0
    ? []
    : [
        timed(
          markCourierSkillChanges(
            { ...line, ...segmentSources(line, [following]) },
            joined,
          ),
          lineAt,
        ),
      ];
}

/** The lines that took in a row standing between runs. */
const runOpeningLines = new WeakSet<MessageSegment>();

/**
 * Whether a turn's first line took in a row that stood between runs: a
 * message another chat sent, or a turn of nothing but sends. The run before
 * the turn ends there, as it ended at that row.
 */
export function courierLineOpensRun(segment: MessageSegment): boolean {
  return runOpeningLines.has(segment);
}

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
        (segment.connectorMark !== undefined ||
          isUncheckedCommandNotice(segment.id))),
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

/**
 * Whether the Focused index leaves out the row at `ordinal`, loaded or not.
 * While the index is replaced, the old one says it for a place the new one has
 * not come to yet.
 */
export function isLeftOutAt(
  window: TranscriptWindow,
  ordinal: number,
  exchangePeers: CourierExchangePeers,
): boolean {
  const entry = window.skeleton[ordinal] ?? window.carriedSkeleton[ordinal];
  return (
    window.focused !== null &&
    entry !== undefined &&
    focusedIndexLeavesOut(entry, exchangePeers)
  );
}

/**
 * `rows` without the ones that left the Focused view while this window held
 * them, loaded or live. A window keeps the body a row had when it left, also
 * while its index is replaced: the old index then says it for a row the new
 * one has not come to yet.
 */
export function withoutRowsLeftOut(
  rows: ReadonlyArray<ChatMessage>,
  window: TranscriptWindow | null,
): ReadonlyArray<ChatMessage> {
  if (window === null || window.focused === null) return rows;
  const ordinals = skeletonOrdinalByRowId(window.skeleton);
  const carriedOrdinals = skeletonOrdinalByRowId(window.carriedSkeleton);
  const leftOut = (row: ChatMessage): boolean => {
    const ordinal = ordinals.get(row.id);
    if (ordinal !== undefined) return isRowLeftOut(window, ordinal);
    const carried = carriedOrdinals.get(row.id);
    return (
      carried !== undefined &&
      window.carriedSkeleton[carried]?.focusedClass === "none"
    );
  };
  return rows.some(leftOut) ? rows.filter((row) => !leftOut(row)) : rows;
}

/** What a row's projection reads beyond the row itself. */
interface RowDecision {
  readonly boundary: TurnBoundary;
  readonly judging: ReadonlySet<string>;
  readonly exchangePeers: CourierExchangePeers;
  readonly unpostedTexts: ReadonlySet<TextSegment>;
}

/**
 * Rendered rows are immutable and an unchanged row keeps its identity across
 * renders. A row's projection reads that row, which of its approvals the
 * judge holds, which of its texts an outside message was left with, and the
 * chats its sends' lines name, so it is decided once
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
  unpostedTexts: ReadonlySet<TextSegment>,
): string {
  if (judging.size + unpostedTexts.size === 0 || row.role !== "assistant") {
    return "";
  }
  const held = row.segments
    .filter(
      (part) =>
        (part.kind === "approval" && judging.has(part.id)) ||
        (part.kind === "text" && unpostedTexts.has(part)),
    )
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
  if (send === null || isSendToPerson(send)) return null;
  return segment.agentMessageReceipt?.receiverAgentId ?? send.receiverAgentId;
}

/**
 * The chats a row was exchanged with: the sender of a message another agent
 * sent, the receivers of the row's own sends. The row's lines are drawn for
 * the ones in {@link CourierExchangePeers}.
 */
export function exchangeChatIdsOf(row: ChatMessage): readonly string[] {
  if (row.role === "user") {
    return row.agentSenderInfo === null ? [] : [row.agentSenderInfo.agentId];
  }
  return row.segments.flatMap((segment) => {
    const receiver = segment.kind === "tool" ? agentReceiverOf(segment) : null;
    return receiver === null ? [] : [receiver];
  });
}

/**
 * What a send to another agent is known to have done: `"reached"` when it
 * completed and its delivery to another computer did not fail or expire,
 * `"failed"` only on evidence that it did not arrive (the call errored or was
 * refused, or its delivery failed or expired), and `null` when nothing says:
 * still going out, or cut off by a Stop or a steer before its result. A
 * completion that carries a receipt reached the agent even if an earlier
 * error on the same block is still set. A delivery still queued, even to a
 * computer seen offline, is not a failure.
 */
function sendOutcome(segment: ToolSegment): "reached" | "failed" | null {
  const delivery = segment.agentMessageDelivery?.state;
  if (delivery === "failed" || delivery === "expired") return "failed";
  if (segment.status === "completed") {
    return segment.error === null || segment.agentMessageReceipt !== null
      ? "reached"
      : "failed";
  }
  return segment.status === "errored" && !segment.stopped ? "failed" : null;
}

function projectedStop(
  row: ChatMessage,
  boundary: TurnBoundary,
  segments: readonly MessageSegment[],
): ChatMessage["stopped"] {
  if (boundary !== "none") return row.stopped;
  // A steer before the first reply can leave the stop and the connector
  // warning together on the turn's only assistant row.
  if (
    row.stopped?.turnHadOutput === false &&
    row.splitTurnRowIds !== undefined &&
    segments.some(isConnectorCard)
  )
    return row.stopped;
  return null;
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
          {
            direction: "received",
            peers: [peer],
            messages: 1,
            failed: 0,
            failedPeers: [],
            messageId: row.id,
            receiptPeer: {
              agentId: row.agentSenderInfo.agentId,
              direction: "received",
            },
          },
        );
  }
  if (row.role === "system") return isUnsettledSetupLine(row) ? row : null;
  const segments = triggerLinesUnderMessages(
    joinedExchangeLines(
      skillLines(
        documentLines(
          row.segments.flatMap((segment) =>
            projectSegment(segment, row, decision),
          ),
        ),
      ),
    ),
  );
  const stopped = projectedStop(row, decision.boundary, segments);
  if (segments.length === 0 && stopped === null) return null;
  const runState = row.segments.some((segment) =>
    waitsOnPerson(segment, decision.judging),
  )
    ? null
    : row.runState;
  const unchanged =
    stopped === row.stopped &&
    runState === row.runState &&
    segments.length === row.segments.length &&
    segments.every((segment, index) => segment === row.segments[index]);
  return unchanged ? row : { ...row, segments, runState, stopped };
}

/**
 * The live worktree setup line with a repository whose setup failed and has
 * not settled since: the reason and Retry are the person's to act on, and the
 * retry they started is theirs to follow. A closed window keeps its last
 * state, so a failure there is history. A change here is a change in the
 * protocol's `focused-classes.ts`.
 */
function isUnsettledSetupLine(row: ChatMessage): boolean {
  const segment = singleSpecialSegment(row.segments);
  return (
    segment?.kind === "setup-card" &&
    segment.model.isActive &&
    segment.model.workspaces.some((workspace) => workspace.failureUnsettled)
  );
}

/**
 * A question or an approval waiting on the person's answer. While one is
 * open the bot is waiting, not typing, so its turn is drawn as not running.
 * An approval the judge still holds is the bot's own wait.
 */
export function waitsOnPerson(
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
 * as one line: the first send's, naming each chat once, in order, and
 * counting the sends.
 */
function joinedExchangeLines(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  if (segments.length < 2) return segments;
  const joined: MessageSegment[] = [];
  let line: {
    readonly segment: MessageSegment;
    exchange: CourierExchange;
  } | null = null;
  for (const segment of segments) {
    const exchange = courierExchangeOf(segment);
    const next =
      line === null || exchange === null
        ? null
        : joinedExchange(line.exchange, exchange);
    if (line !== null && next !== null) {
      // A line is a copy this projection made, so it can be marked again.
      line.exchange = next;
      Object.assign(line.segment, segmentSources(line.segment, [segment]));
      markCourierExchange(line.segment, next);
      continue;
    }
    line = exchange === null ? null : { segment, exchange };
    joined.push(segment);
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
    const first = { ...run[0], ...segmentSources(run[0], run.slice(1)) };
    const documents = withDocumentChanges([], run);
    run = [];
    if (documents.length === 0) return;
    lines.push(
      timed(markCourierDocuments(first, { documents }), first.changedAt),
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

/** Skill changes one after another, with nothing kept between them, as one line ({@link joinedChangesLine}). */
function skillLines(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  if (!segments.some((segment) => courierSkillChangesOf(segment) !== null)) {
    return segments;
  }
  const lines: MessageSegment[] = [];
  for (const segment of segments) {
    const last = lines.at(-1);
    const joined = last === undefined ? null : joinedChangesLine(last, segment);
    if (joined === null) lines.push(segment);
    else lines.splice(-1, 1, ...joined);
  }
  return lines;
}

function projectCard(
  segment: InterviewSegment | ApprovalSegment,
  decision: RowDecision,
): ReadonlyArray<MessageSegment> {
  if (
    decision.boundary === "outside" &&
    waitsOnPerson(segment, decision.judging)
  )
    return [segment];
  const settled =
    segment.kind === "interview"
      ? isSettledQuestion(segment)
      : isDecidedApproval(segment);
  return settled ? [segment] : [];
}

function projectSegment(
  segment: MessageSegment,
  row: ChatMessage,
  decision: RowDecision,
): ReadonlyArray<MessageSegment> {
  switch (segment.kind) {
    case "tool":
      return projectToolSegment(segment, decision.exchangePeers);
    case "artifact_operation":
      return [segment];
    case "subagent":
      return nestedKeptCalls(segment.children, segment.id);
    case "text":
      return projectText(segment, decision.unpostedTexts);
    case "interview":
    case "approval":
      return projectCard(segment, decision);
    case "file_change":
      return segment.request === undefined ? [] : [segment];
    case "error":
      return isSettledCardPart(row, segmentKey(segment)) ||
        isShownError(row, segmentKey(segment))
        ? [segment]
        : [];
    case "provider_notice":
      return isShownNotice(row, segment) ? [segment] : [];
    default:
      return [];
  }
}

/**
 * A line about what the bot listens to stands under the message that tells of
 * it, the next one the turn sends the person: the bot sets a trigger first and
 * writes after it. With no such message it stays where its call is. A line
 * saved on a message is under it already.
 */
function triggerLinesUnderMessages(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  const lastMessage = segments.findLastIndex(isReplyBubble);
  if (!segments.slice(0, Math.max(lastMessage, 0)).some(waitsForMessage)) {
    return segments;
  }
  const placed: MessageSegment[] = [];
  let waiting: MessageSegment[] = [];
  segments.forEach((segment, index) => {
    if (index < lastMessage && waitsForMessage(segment)) {
      waiting.push(segment);
      return;
    }
    placed.push(segment);
    if (isReplyBubble(segment)) {
      placed.push(...waiting);
      waiting = [];
    }
  });
  return placed;
}

/** A line about a trigger that is not saved on a message. */
function waitsForMessage(segment: MessageSegment): boolean {
  if (linesOnMessages.has(segment)) return false;
  const kind = courierConnectorLineOf(segment)?.kind;
  return kind === "watching" || kind === "receiver";
}

/**
 * The host's shell-gate warning that a command ran unchecked
 * (`shellGateUncheckedNotice`, block id `shell-gate-unchecked:<callId>`). A
 * safety warning, so it stays in the bot layout like a request card.
 */
function isShownNotice(row: ChatMessage, segment: MessageSegment): boolean {
  return (
    isSettledCardPart(row, segmentKey(segment)) ||
    (segment.kind === "provider_notice" &&
      segment.connectorMark !== undefined) ||
    isUncheckedCommandNotice(segment.id)
  );
}

/** Decided, and not a repeat that only waits on another card's request. */
function isDecidedApproval(segment: ApprovalSegment): boolean {
  return segment.decision !== null && !isRepeatWaitingOnRequest(segment);
}

/**
 * The agent's own prose stays out of Courier, but for a recovery stamp and the
 * words an outside message was left with. Each stands at the block's own time,
 * so a later status does not move the bubble.
 */
function projectText(
  segment: TextSegment,
  unpostedTexts: ReadonlySet<TextSegment>,
): ReadonlyArray<MessageSegment> {
  // A browser shortcut stays at first use, with no reply time of its own.
  if (segment.browserSession !== undefined) return [segment];
  if (!isRecoveryReply(segment) && !unpostedTexts.has(segment)) {
    return [];
  }
  return segment.sentAt === undefined
    ? [segment]
    : [timed(segment, segment.sentAt)];
}

function projectToolSegment(
  segment: ToolSegment,
  exchangePeers: CourierExchangePeers,
): ReadonlyArray<MessageSegment> {
  // A question the agent raised for the person, open or settled: its own card.
  if (segment.request !== undefined) {
    // A setup stamp would win in AssistantSegment, even though the reduced
    // transcript keeps only the request. Leave the original full row intact.
    if (segment.sandboxSetupProposal === undefined) return [segment];
    const request = { ...segment };
    delete request.sandboxSetupProposal;
    return [request];
  }
  const receiver = agentReceiverOf(segment);
  if (receiver !== null) {
    // A message to a bot or a thread that went out or is known not to have
    // arrived: a line naming it, counting the second as failed. One to a
    // worker, or one whose outcome is unknown, is not drawn. It keeps its
    // send's time, for the day it is drawn in, and shows none.
    const peer = exchangePeers.get(receiver);
    const outcome = sendOutcome(segment);
    const failed = outcome === "failed";
    return peer !== undefined && outcome !== null
      ? [
          timed(
            markCourierExchange(
              { ...segment },
              {
                direction: "sent",
                peers: [peer],
                messages: 1,
                failed: failed ? 1 : 0,
                failedPeers: failed ? [peer] : [],
                messageId: segment.agentMessageReceipt?.messageId ?? null,
                ...(segment.agentMessageReceipt === null
                  ? {}
                  : {
                      receiptPeer: {
                        agentId: segment.agentMessageReceipt.receiverAgentId,
                        direction: "sent" as const,
                      },
                    }),
              },
            ),
            segment.startedAt,
          ),
        ]
      : [];
  }
  const message = personMessageOf(segment);
  if (message !== null) return projectPersonSend(segment, message);
  const line = stampedLine(segment);
  if (line !== null) return [line];
  return outsideCall(segment) ?? projectToolCard(segment, false);
}

/**
 * A message to the person that reached them, as its bubble, with the line the
 * call carries itself under it.
 */
function projectPersonSend(
  segment: ToolSegment,
  message: PersonMessage,
): ReadonlyArray<MessageSegment> {
  if (!isReplySend(message, false)) return [];
  const sent = answering(
    quoting(
      timed(
        {
          id: segment.id,
          kind: "text",
          markdown: message.text,
          ...(segment.assistantImageContext === undefined
            ? {}
            : { assistantImageContext: segment.assistantImageContext }),
          ...(segment.reading === undefined
            ? {}
            : { reading: segment.reading }),
          isStreaming: false,
          ...(message.externalReply === undefined
            ? {}
            : { externalReply: message.externalReply }),
          ...(message.nextSteps === undefined
            ? {}
            : { nextSteps: message.nextSteps }),
        },
        segment.startedAt,
      ),
      message.quote,
    ),
    segment,
  );
  personSends.add(sent);
  const line = drawnConnectorLine(segment.connectorLine);
  return line === null ? [sent] : [sent, lineOnMessage(segment, line)];
}

/** What a call that posted into a service, or gave a place there away, draws; `null` for any other. */
function outsideCall(
  segment: ToolSegment,
): ReadonlyArray<MessageSegment> | null {
  if (segment.connectorPost !== undefined) {
    return [postedText(segment, segment.connectorPost)];
  }
  const place = drawnPlaceLine(segment.connectorLine);
  return place === null
    ? null
    : [timed(markCourierPlace({ ...segment }, place), segment.startedAt)];
}

/** A message the bot posted, as the text a person reads there, at its call's start. */
function postedText(
  segment: ToolSegment,
  connectorPost: ConnectorPostStamp,
): TextSegment {
  return answering(
    timed(
      {
        id: segment.id,
        kind: "text",
        markdown: connectorPost.text ?? "",
        isStreaming: false,
        connectorPost,
      },
      segment.startedAt,
    ),
    segment,
  );
}

function projectToolCard(
  segment: ToolSegment,
  nested: boolean,
): ReadonlyArray<ToolSegment> {
  const unclaimed =
    segment.request === undefined && segment.agentMessageSend === null;
  if (
    unclaimed &&
    (segment.deferredTriggerProposal !== undefined ||
      segment.webhook !== undefined ||
      segment.triggerProposal !== undefined ||
      segment.connectorProposal !== undefined ||
      pastEventsOf(segment) !== null ||
      dashboardPreviewCall(segment) !== null)
  ) {
    return [timed(segment, segment.startedAt)];
  }
  if (
    segment.artifact === null &&
    (!unclaimed || focusedSandboxCard(segment) === null)
  )
    return [];
  return [nested ? segment : timed(segment, segment.startedAt)];
}

/** The line a call draws for what the host stamped it changed, or `null`. */
function stampedLine(segment: ToolSegment): ToolSegment | null {
  if (segment.skillChange !== undefined) {
    return skillLine(segment, segment.skillChange);
  }
  const line = drawnConnectorLine(segment.connectorLine);
  return line === null ? null : connectorLine(segment, line);
}

/**
 * A copy of a skill card's segment, marked to draw as a line, at its call's
 * start. The line does not say which worker made a change, so neither does it.
 */
function skillLine(
  segment: ToolSegment,
  change: ToolCallSkillChange,
): ToolSegment {
  return timed(
    markCourierSkillChanges({ ...segment, skillChangeBy: undefined }, [
      { ...agentSkillChange(segment, change, null), blockId: segment.id },
    ]),
    segment.startedAt,
  );
}

/** A copy of a call's segment, marked to draw as its line, at its start. */
function connectorLine(
  segment: ToolSegment,
  line: DrawnConnectorLine,
): ToolSegment {
  return timed(
    markCourierConnectorLine({ ...segment }, line),
    segment.startedAt,
  );
}

/** The lines a message to the person carries itself. */
const linesOnMessages = new WeakSet<MessageSegment>();

/**
 * The line saved on a message to the person, as a segment of its own under
 * that message. What the message shows or answers is the message's alone.
 */
function lineOnMessage(
  segment: ToolSegment,
  line: DrawnConnectorLine,
): ToolSegment {
  // Only the bubble represents the stored send. Its caption has no block.
  const { blockAddresses: _addresses, ...caption } = segment;
  const onMessage = connectorLine(
    {
      ...caption,
      id: `${segment.id}:line`,
      agentMessageSend: null,
      externalReply: undefined,
      answersEvent: undefined,
    },
    line,
  );
  linesOnMessages.add(onMessage);
  return onMessage;
}

/**
 * When each projected segment was sent or decided, for those whose data says:
 * sends, artifacts, proposals, dashboard previews and sandbox cards by the
 * call's start, a documents or a skills line by its first change, and the
 * person's file-edit decision by its event. A segment without a time is
 * absent, and its turn's other times stand around it.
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

/** When a row was sent, else when it was made. */
export function courierRowTime(message: ChatMessage): number {
  return message.sentAt ?? message.createdAt;
}

/** The later of two times, either of which may be missing. */
export function laterTime(a: number, b: number): number {
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  return Math.max(a, b);
}

/**
 * When a segment of a bot turn was sent or decided, never earlier than what
 * the transcript shows before it (`floor`): a segment the data gives no time
 * takes the time before it.
 */
export function courierItemTime(
  segment: MessageSegment,
  floor: number,
): number {
  return laterTime(courierSegmentTime(segment) ?? floor, floor);
}

/** The local midnight of the day `at` falls on. */
export function courierLocalDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/**
 * Where a bot's conversation is as it is read down: the latest time shown so
 * far, which an item with no time of its own takes, and the local day of the
 * last day line drawn.
 */
export interface CourierDayWalk {
  floor: number;
  day: number | null;
}

/**
 * The time of `message`'s first item when a day line is drawn above it, the
 * first row of a local day the rows before it did not reach, else `null`;
 * `walk` moves past `message`. Both the joins and the marks read the days
 * here, so a join never takes a row across a day line the list draws.
 */
export function courierDayOpened(
  walk: CourierDayWalk,
  message: ChatMessage,
): number | null {
  const first = firstItemTime(message, walk.floor);
  walk.floor = floorAfter(message, walk.floor);
  if (!Number.isFinite(first)) return null;
  const day = courierLocalDay(first);
  if (day === walk.day) return null;
  walk.day = day;
  return first;
}

/**
 * When a row's first item appears, for the day it opens: a turn's first item
 * that is not a line (the chats it messaged, the documents it changed), which
 * is drawn under that item's day, else its first line.
 */
function firstItemTime(message: ChatMessage, floor: number): number {
  if (message.role !== "assistant") return courierRowTime(message);
  const start = laterTime(courierRowTime(message), floor);
  const first =
    message.segments.find((segment) => !isCourierLine(segment)) ??
    message.segments.at(0);
  return first === undefined ? start : courierItemTime(first, start);
}

/**
 * The latest time shown once `message` is read: a turn's items that are not
 * lines, in order; a person's message or a system row by its own time; a
 * line naming chats that wrote to the bot has no time of its own.
 */
function floorAfter(message: ChatMessage, floor: number): number {
  if (message.role === "assistant") {
    let at = laterTime(courierRowTime(message), floor);
    if (isLinesOnly(message.segments)) return at;
    for (const segment of message.segments) {
      if (!isCourierLine(segment)) at = courierItemTime(segment, at);
    }
    return at;
  }
  if (courierExchangeOf(message) !== null) return floor;
  return laterTime(courierRowTime(message), floor);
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

/** The outside message the call of each projected text answers, where it names one. */
const answeredEvents = new WeakMap<MessageSegment, string>();

/** The id of the outside message a segment answers, or `null` when it names none. */
export function courierAnsweredEvent(segment: MessageSegment): string | null {
  return answeredEvents.get(segment) ?? stampedEvent(segment);
}

function answering<T extends MessageSegment>(segment: T, call: ToolSegment): T {
  Object.assign(segment, segmentSources(call, []));
  const event = stampedEvent(call);
  if (event !== null) answeredEvents.set(segment, event);
  return segment;
}

/** The projected texts the bot sent to the person, in Traycer. */
const personSends = new WeakSet<MessageSegment>();

/**
 * Whether the bot sent this text to the person, unlike a post into a service
 * and its own words nobody outside got.
 */
export function isCourierPersonSend(segment: MessageSegment): boolean {
  return personSends.has(segment);
}

/**
 * A reply to the person uses its send time even when the displayed clock
 * has moved on. Posts and unsent words are visible but carry no unread mark.
 */
export function courierReplyTime(
  segment: MessageSegment,
  row: ChatMessage,
): number | null {
  // Worker activity keeps the original tool call in Detailed, including
  // while the conversation is closed and only its header is drawn.
  if (segment.kind === "tool" && segment.reading === "skippable")
    return isReplySend(personMessageOf(segment), segment.request !== undefined)
      ? segment.startedAt
      : null;
  if (segment.kind !== "text" || !isReplyBubble(segment)) return null;
  if (!isCourierPersonSend(segment) && !isRecoveryReply(segment)) return null;
  return courierSegmentTime(segment) ?? courierRowTime(row);
}

function sameData<T>(a: T, b: T): boolean {
  return a === b || replaceEqualDeep(a, b) === a;
}

/** What the projection keeps beside a segment and its own fields do not show. */
const KEPT_BESIDE_SEGMENT: ReadonlyArray<(segment: MessageSegment) => unknown> =
  [
    courierSegmentTime,
    courierSegmentQuote,
    courierAnsweredEvent,
    isCourierPersonSend,
    courierLiftedSendCard,
    courierLineOpensRun,
    courierExchangeOf,
    courierDocumentsOf,
    courierSkillChangesOf,
    courierConnectorLineOf,
    courierPlaceOf,
  ];

/**
 * Whether two projections of a segment draw the same. A message to the person
 * and a line are made again on every change to their turn, so a segment is
 * compared by what it holds and what is kept beside it.
 */
export function sameProjectedSegment(
  a: MessageSegment,
  b: MessageSegment,
): boolean {
  return (
    a === b ||
    (sameData(a, b) &&
      KEPT_BESIDE_SEGMENT.every((keptOf) => sameData(keptOf(a), keptOf(b))))
  );
}

/**
 * For each send to the person or post outside a subagent made, the id of the turn's own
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
 * A subagent's artifact calls, proposals, dashboard previews, sandbox cards,
 * skill cards, lines about a service, clean sends to the person and posts into
 * a service, at any depth, in block order, each message as the text the person
 * reads.
 * The subagent's card is dropped; these are the only part of it the person
 * sees. `cardId` is the turn's own subagent card they all sit under.
 */
function nestedKeptCalls(
  children: ReadonlyArray<SubagentChildSegment>,
  cardId: string,
): ReadonlyArray<MessageSegment> {
  return children.flatMap<MessageSegment>((child) => {
    if (child.kind === "subagent") {
      return nestedKeptCalls(child.children, cardId);
    }
    if (child.kind !== "tool") return [];
    if (personMessageOf(child) !== null) {
      const sends = projectToolSegment(child, NO_EXCHANGE_PEERS);
      for (const send of sends) liftedSendCards.set(send, cardId);
      return sends;
    }
    const line = stampedLine(child);
    if (line !== null) return [line];
    if (child.request === undefined) {
      const outside = outsideCall(child);
      if (outside !== null) {
        for (const post of outside) liftedSendCards.set(post, cardId);
        return outside;
      }
    }
    return projectToolCard(child, true);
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
