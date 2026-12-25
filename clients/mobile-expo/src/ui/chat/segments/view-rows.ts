import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  assistantRowId,
  assistantRowTurnKey,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  withholdPersonReactionRows,
  withholdUnpaintedRows,
} from "@/components/chat/chat-special-segment";
import {
  CHAT_MESSAGE_FIELD_UNCHANGED,
  computeStableChatTimelineRows,
  EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
  type StableChatTimelineRowsState,
} from "@/components/chat/chat-stable-rows";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import { createCourierOmittedRowMemory } from "@/components/courier/courier-omitted-row-memory";
import {
  courierReactionsEqual,
  NO_COURIER_REACTIONS,
  pairCourierReactions,
  type CourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import { joinSandboxesAcrossRows } from "@/components/courier/courier-sandbox-lines";
import {
  courierHidesUnloadedRow,
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
  sameProjectedSegment,
} from "@/components/courier/courier-transcript-projection";
import { courierGreetingEndRowId } from "@/lib/bots-in-tasks/bot-greeting-row";
import { isOldHistoryRow } from "@/lib/chat/old-history-cut";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import { foldBackgroundEventRows } from "@/stores/chats/background-event-fold";
import { foldTraycerNoticeRows } from "@/stores/chats/traycer-notice-fold";
import {
  transcriptListRows,
  transcriptRowsForView,
  type OldHistoryFold,
  type TranscriptListRow,
  type TranscriptRowView,
} from "@/stores/chats/transcript-list-rows";
import {
  planTranscriptHydration,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import type { AnswerPlacement } from "./cards/placements";
import { requestIdOfAnswerMessage } from "./request-answer-id";

export interface ViewInput {
  /** `useRenderedMessages` output. */
  readonly rendered: ReadonlyArray<ChatMessage>;
  readonly window: TranscriptWindow | null;
  readonly focused: boolean;
  /** Focused's older rows, drawn as Detailed draws them while it is open. */
  readonly fold: OldHistoryFold | null;
  readonly judgingApprovalIds: ReadonlySet<string>;
  readonly exchangePeers: CourierExchangePeers;
}

export interface View {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly reactions: CourierReactions;
  readonly placements: ReadonlyMap<string, AnswerPlacement>;
}

const NO_WORKER_CHANGES = new Map<string, never>();

/** Rows laid over the index, and everything they were laid from. */
interface Laid {
  readonly focused: boolean;
  readonly fold: OldHistoryFold | null;
  readonly window: TranscriptWindow | null;
  readonly exchangePeers: CourierExchangePeers;
  readonly ids: ReadonlyArray<string>;
  readonly drawn: ReadonlyArray<ChatMessage>;
  readonly rows: ReadonlyArray<TranscriptListRow>;
}

/**
 * Whether two windows place the same rows. Every streamed update stamps a new
 * clock and rewrites the message being written in place, which keeps the
 * ledger's revision.
 */
function sameIndex(
  a: TranscriptWindow | null,
  b: TranscriptWindow | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const fields = Object.keys(b) as (keyof TranscriptWindow)[];
  return (
    a.records.revision === b.records.revision &&
    fields.every(
      (field) =>
        field === "clock" || field === "records" || a[field] === b[field],
    )
  );
}

function sameList<T>(a: ReadonlyArray<T>, b: ReadonlyArray<T>): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * The rows one open chat draws, in the reference app's own order of passes:
 * withhold, fold, project (Focused), join, then lay over the transcript's
 * index so a row not loaded yet keeps its place.
 *
 * Holds what the last build drew, so a row that draws the same keeps its
 * identity through every streamed token. One instance per mounted list.
 */
export class TranscriptView {
  private readonly omitted = createCourierOmittedRowMemory();
  private stable: StableChatTimelineRowsState =
    EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE;
  private reactions = NO_COURIER_REACTIONS;
  private heldTailStart: number | null = null;
  private placements: ReadonlyMap<string, AnswerPlacement> = new Map();
  private laid: Laid | null = null;
  private copies = new Map<string, ChatMessage>();
  private last: { readonly input: ViewInput; readonly view: View } | null =
    null;

  build(input: ViewInput): View {
    const view = this.grown(input) ?? this.whole(input);
    this.last = { input, view };
    return view;
  }

  /**
   * The last view with a turn's newest words in it, or null when more than
   * that changed. Nearly every update of a streaming reply is only that, and
   * the passes below read the whole chat.
   */
  private grown(input: ViewInput): View | null {
    const { last } = this;
    if (
      last === null ||
      last.input.focused !== input.focused ||
      last.input.fold !== input.fold ||
      last.input.judgingApprovalIds !== input.judgingApprovalIds ||
      last.input.exchangePeers !== input.exchangePeers ||
      !sameIndex(last.input.window, input.window)
    )
      return null;
    const at = onlyChange(last.input.rendered, input.rendered);
    if (at === null) return null;
    if (at < 0) return last.view;
    const was = last.input.rendered[at];
    const next = input.rendered[at];
    if (
      next.role !== "assistant" ||
      was.id !== next.id ||
      !sameTurnFields(was, next)
    )
      return null;
    const { rows } = last.view;
    const place = rows.findLastIndex(
      (row) => row.kind === "hydrated" && row.model.id === next.id,
    );
    const row = place < 0 ? null : rows[place];
    const shown = row?.kind === "hydrated" ? row.model.segments : [];
    if (input.focused) {
      // Focused draws none of a turn's prose, and none of a turn of only that.
      const segments = grownSegments(was.segments, next.segments);
      return segments === null ||
        segments.some(
          (segment, index) =>
            segment !== was.segments[index] &&
            shown.some(({ id }) => id === segment.id),
        )
        ? null
        : last.view;
    }
    const segments = grownSegments(shown, next.segments);
    if (row?.kind !== "hydrated" || segments === null) return null;
    if (segments === shown) return last.view;
    const { closeToNext, traycerNotices, foldedBackgroundEvents } = row.model;
    return {
      ...last.view,
      rows: withRow(rows, place, {
        ...row,
        model: {
          ...next,
          segments,
          closeToNext,
          traycerNotices,
          foldedBackgroundEvents,
        },
      }),
    };
  }

  private whole(input: ViewInput): View {
    const { window, focused, fold, exchangePeers, judgingApprovalIds } = input;
    const isOld = (message: ChatMessage) =>
      fold !== null && isOldHistoryRow(fold.cut, message);
    this.stable = computeStableChatTimelineRows(input.rendered, this.stable);
    const messages = this.stable.result;
    const reactions = pairCourierReactions(messages);
    if (!courierReactionsEqual(reactions, this.reactions))
      this.reactions = reactions;
    const painted = this.steady(
      foldTraycerNoticeRows(
        foldBackgroundEventRows(withholdUnpaintedRows(messages), window),
        window,
      ),
      messages,
    );
    const projected = withholdPersonReactionRows(
      focused
        ? [
            ...painted.filter(isOld),
            ...projectCourierTranscript({
              messages:
                fold === null
                  ? painted
                  : painted.filter((message) => !isOld(message)),
              judgingApprovalIds,
              exchangePeers,
            }),
          ]
        : painted,
    );
    const placements = answerPlacements(projected, window);
    if (!samePlacements(placements, this.placements))
      this.placements = placements;
    const shown = withoutShownAnswers(projected, this.placements);
    if (!focused) {
      return {
        rows: this.lay({ ...input, fold: null }, messages, shown, () =>
          transcriptListRows({
            window,
            rendered: shown,
            projected: messages,
            splitLongTurns: false,
            oldHistory: null,
          }),
        ),
        reactions: this.reactions,
        placements: this.placements,
      };
    }
    this.omitted.observe({
      transcript: window,
      messages: painted,
      keptBeforeJoin: projected,
      exchangePeers,
      workerChanges: NO_WORKER_CHANGES,
      cut: fold?.cut ?? null,
    });
    const adjacent = courierRowsAdjacent(painted, window);
    const drawn = joinCourierLinesAcrossRows(
      joinSandboxesAcrossRows(
        shown,
        (earlier, later) => !isOld(earlier) && adjacent(earlier, later),
      ).rows,
      adjacent,
    );
    return {
      rows: this.lay(input, messages, drawn, () =>
        transcriptRowsForView(
          transcriptListRows({
            window,
            rendered: drawn,
            projected: messages,
            splitLongTurns: false,
            oldHistory: fold,
          }),
          this.focusedView(painted, drawn, window, exchangePeers, fold),
        ),
      ),
      reactions: this.reactions,
      placements: this.placements,
    };
  }

  /**
   * `drawn` in its places among the rows not loaded. That reads the whole
   * index, so while nothing but one message changed the last rows are kept
   * with that message in them.
   */
  private lay(
    {
      focused,
      fold,
      window,
      exchangePeers,
    }: Omit<Laid, "ids" | "drawn" | "rows">,
    messages: ReadonlyArray<ChatMessage>,
    drawn: ReadonlyArray<ChatMessage>,
    build: () => ReadonlyArray<TranscriptListRow>,
  ): ReadonlyArray<TranscriptListRow> {
    const ids = messages.map(({ id }) => id);
    const { laid } = this;
    const kept =
      laid !== null &&
      laid.focused === focused &&
      laid.fold === fold &&
      laid.exchangePeers === exchangePeers &&
      sameIndex(laid.window, window) &&
      sameList(laid.ids, ids)
        ? withChange(laid, drawn)
        : null;
    const rows = kept ?? build();
    this.laid = { focused, fold, window, exchangePeers, ids, drawn, rows };
    return rows;
  }

  /**
   * `rows`, with the copies the folds make of some of them the same objects as
   * last time while they say the same.
   */
  private steady(
    rows: ReadonlyArray<ChatMessage>,
    sources: ReadonlyArray<ChatMessage>,
  ): ReadonlyArray<ChatMessage> {
    if (rows === sources) return rows;
    const own = new Set(sources);
    const copies = new Map<string, ChatMessage>();
    const result = rows.map((row) => {
      if (own.has(row)) return row;
      const held = this.copies.get(row.id);
      const copy = held !== undefined && sameCopy(held, row) ? held : row;
      copies.set(row.id, copy);
      return copy;
    });
    this.copies = copies;
    return result;
  }

  /**
   * What Focused knows about rows it does not draw: a dropped row takes no
   * place, and neither does one the index or an earlier read already tells it
   * will drop.
   */
  private focusedView(
    messages: ReadonlyArray<ChatMessage>,
    drawn: ReadonlyArray<ChatMessage>,
    window: TranscriptWindow | null,
    exchangePeers: CourierExchangePeers,
    fold: OldHistoryFold | null,
  ): TranscriptRowView {
    const drawnIds = new Set(drawn.map((message) => message.id));
    const withheldRowIds = new Set<string>();
    const silentLive = new Set<string>();
    for (const message of messages) {
      if (drawnIds.has(message.id)) continue;
      // A turn's live copy can miss a send its stored row holds, so the stored
      // row still has to load.
      const live =
        message.persistentMessageId !== null &&
        isTransientLiveAssistantMessageId(message.persistentMessageId);
      (live ? silentLive : withheldRowIds).add(message.id);
    }
    const greetingEnd = courierGreetingEndRowId(window);
    const { tailStart, fetchStart } = this.tail(window, drawn.length > 0);
    const isSilentLive = (rowId: string) => {
      if (silentLive.has(rowId)) return true;
      const turnKey = assistantRowTurnKey(rowId);
      return turnKey !== null && silentLive.has(assistantRowId(turnKey));
    };
    const canHide = (entry: RowSkeletonEntry | null) =>
      entry === null ||
      (entry.rowId !== greetingEnd &&
        (fold === null || entry.createdAt >= fold.cut.before));
    return {
      withheldRowIds,
      hidesUnloadedRow: (entry, ordinal) => {
        if (!canHide(entry)) return false;
        if (
          ordinal >= tailStart &&
          (entry === null ||
            entry.role === "assistant" ||
            requestIdOfAnswerMessage(entry.rowId) !== null)
        )
          return true;
        if (entry === null) return false;
        if (
          courierHidesUnloadedRow(entry) ||
          this.omitted.isOmitted({
            entry,
            transcript: window,
            exchangePeers,
            workerChanges: NO_WORKER_CHANGES,
          })
        )
          return true;
        return (
          drawn.length > 0 &&
          window !== null &&
          isSilentLive(entry.rowId) &&
          (window.invalidated ||
            ordinal >= fetchStart ||
            ordinal === window.rowCount - 1)
        );
      },
    };
  }

  /**
   * Where the newest rows start that the store loads by itself. They take no
   * placeholder: one would flash under the last message each time a turn
   * ends. The boundary only moves down, so rows never appear above it late.
   */
  private tail(window: TranscriptWindow | null, populated: boolean) {
    const rowCount = window?.rowCount ?? 0;
    const gap =
      window !== null && populated
        ? planTranscriptHydration(window, null, [])
        : null;
    const start = gap?.toOrdinal === rowCount ? gap.fromOrdinal : rowCount;
    const waiting = populated && window?.invalidated === true;
    const held =
      this.heldTailStart ?? (waiting ? window.carriedSkeleton.length : start);
    const tailStart = Math.min(
      rowCount,
      waiting ? held : Math.max(start, held),
    );
    this.heldTailStart = tailStart;
    return { tailStart, fetchStart: start };
  }
}

/** The settled request a segment raised, or `null`. */
function settlementOf(segment: MessageSegment): {
  readonly requestId: string;
  readonly settlement: ChatRequestSettlement | null;
} | null {
  if (segment.kind === "file_change") return segment.request?.stamp ?? null;
  if (segment.kind === "tool" || segment.kind === "approval")
    return segment.request ?? null;
  return null;
}

/**
 * Where each answered request's answer stands: `adjacent` right under the card
 * that already shows it, `hidden` when the host or the agent gave it, `apart`
 * when it is a message of its own.
 */
export function answerPlacements(
  rows: ReadonlyArray<ChatMessage>,
  window: TranscriptWindow | null,
): ReadonlyMap<string, AnswerPlacement> {
  const placements = new Map<string, AnswerPlacement>();
  if (!rows.some((row) => requestIdOfAnswerMessage(row.id) !== null))
    return placements;
  const settledBy = new Map<string, ChatRequestSettlement["by"]>();
  for (const row of rows)
    for (const segment of row.segments) {
      const request = settlementOf(segment);
      if (request?.settlement)
        settledBy.set(request.requestId, request.settlement.by);
    }
  const known =
    window === null ? null : skeletonOrdinalByRowId(window.skeleton);
  rows.forEach((row, index) => {
    const requestId = requestIdOfAnswerMessage(row.id);
    if (row.role !== "user" || requestId === null) return;
    const by = settledBy.get(requestId);
    if (by !== undefined && by !== "owner" && by !== "member") {
      placements.set(requestId, "hidden");
      return;
    }
    const before = index === 0 ? undefined : rows[index - 1];
    const last =
      before?.role === "assistant"
        ? before.segments.findLast(
            (segment) =>
              segment.kind !== "text" || /[^\s\u200b]/.test(segment.markdown),
          )
        : undefined;
    // Two loaded rows can still have an unloaded one between them.
    const from = before === undefined ? undefined : known?.get(before.id);
    const to = known?.get(row.id);
    const follows = from === undefined || to === undefined || to === from + 1;
    const adjacent =
      follows &&
      last !== undefined &&
      settlementOf(last)?.requestId === requestId;
    placements.set(requestId, adjacent ? "adjacent" : "apart");
  });
  return placements;
}

function withoutShownAnswers(
  rows: ReadonlyArray<ChatMessage>,
  placements: ReadonlyMap<string, AnswerPlacement>,
): ReadonlyArray<ChatMessage> {
  if (placements.size === 0) return rows;
  return rows.filter((row) => {
    const requestId = requestIdOfAnswerMessage(row.id);
    if (row.role !== "user" || requestId === null) return true;
    return placements.get(requestId) === "apart";
  });
}

function samePlacements(
  a: ReadonlyMap<string, AnswerPlacement>,
  b: ReadonlyMap<string, AnswerPlacement>,
): boolean {
  return (
    a.size === b.size && [...a].every(([id, placed]) => b.get(id) === placed)
  );
}

const TURN_FIELDS = Object.entries(CHAT_MESSAGE_FIELD_UNCHANGED).filter(
  ([field]) =>
    field !== "segments" && field !== "content" && field !== "assistantMeta",
);

/** Whether everything about two copies of a turn but its text is the same. */
export function sameTurnFields(a: ChatMessage, b: ChatMessage): boolean {
  return (
    // The row builder makes this object anew for every token.
    JSON.stringify(a.assistantMeta) === JSON.stringify(b.assistantMeta) &&
    TURN_FIELDS.every(([, unchanged]) => unchanged(a, b))
  );
}

/** Where the only difference between two lists is, -1 for none, null for more. */
export function onlyChange<T>(
  a: ReadonlyArray<T>,
  b: ReadonlyArray<T>,
): number | null {
  if (a.length !== b.length) return null;
  let end = b.length - 1;
  while (end >= 0 && a[end] === b[end]) end--;
  for (let index = 0; index < end; index++)
    if (a[index] !== b[index]) return null;
  return end;
}

function withRow(
  rows: ReadonlyArray<TranscriptListRow>,
  place: number,
  row: TranscriptListRow,
): ReadonlyArray<TranscriptListRow> {
  const result = rows.slice();
  result[place] = row;
  return result;
}

/** Whether every field of two objects is the same value. Allocates nothing. */
function sameParts<T extends object>(a: T, b: T): boolean {
  let fields = 0;
  for (const key in a) {
    if (a[key] !== b[key]) return false;
    fields++;
  }
  for (const _ in b) fields--;
  return fields === 0;
}

/** The laid rows with the one message that changed, null when more did. */
function withChange(
  laid: Laid,
  drawn: ReadonlyArray<ChatMessage>,
): ReadonlyArray<TranscriptListRow> | null {
  const at = onlyChange(laid.drawn, drawn);
  if (at === null) return null;
  if (at < 0) return laid.rows;
  const was = laid.drawn[at];
  const model = drawn[at];
  if (was.id !== model.id || was.role !== model.role) return null;
  const place = laid.rows.findLastIndex(
    (row) => row.kind === "hydrated" && row.model === was,
  );
  const row = place < 0 ? undefined : laid.rows[place];
  return row?.kind === "hydrated"
    ? withRow(laid.rows, place, { ...row, model })
    : null;
}

/** Whether two folded copies of a message are of the same one, and say the same. */
function sameCopy(a: ChatMessage, b: ChatMessage): boolean {
  const { traycerNotices, foldedBackgroundEvents, ...own } = a;
  const { traycerNotices: notices, foldedBackgroundEvents: events, ...is } = b;
  return (
    sameParts(own, is) &&
    JSON.stringify([traycerNotices, foldedBackgroundEvents]) ===
      JSON.stringify([notices, events])
  );
}

/**
 * `next`, with the object drawn before for each segment that says the same,
 * or null when more than the words of a text or a thought changed. The same
 * list when nothing did.
 */
function grownSegments(
  held: ReadonlyArray<MessageSegment>,
  next: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> | null {
  if (held.length !== next.length) return null;
  const segments: MessageSegment[] = [];
  let same = true;
  for (const [index, is] of next.entries()) {
    const was = held[index];
    if (was.id !== is.id || was.kind !== is.kind) return null;
    if (sameParts(was, is) || sameProjectedSegment(was, is)) {
      segments.push(was);
      continue;
    }
    if (!onlyWords(was, is)) return null;
    segments.push(is);
    same = false;
  }
  return same ? held : segments;
}

/** Whether two copies of a text or a thought differ only in their words. */
function onlyWords(was: MessageSegment, is: MessageSegment): boolean {
  if (was.kind === "reasoning")
    return (
      is.kind === "reasoning" &&
      was.isStreaming === is.isStreaming &&
      was.durationMs === is.durationMs &&
      bothSay(was, is)
    );
  return (
    was.kind === "text" &&
    is.kind === "text" &&
    was.isStreaming === is.isStreaming &&
    bothSay(was, is)
  );
}

function bothSay(
  a: { readonly markdown: string },
  b: { readonly markdown: string },
): boolean {
  return a.markdown.trim() !== "" && b.markdown.trim() !== "";
}

/**
 * `next`, with each segment that draws the same replaced by the object drawn
 * before. The row builder makes every segment of a turn anew for each token;
 * this is what keeps the finished ones from rendering again.
 */
export function heldSegments(
  held: ReadonlyArray<MessageSegment>,
  next: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  if (held === next) return held;
  let byId: ReadonlyMap<string, MessageSegment> | null = null;
  const heldAs = (segment: MessageSegment) => {
    byId ??= new Map(held.map((item) => [item.kind + item.id, item]));
    return byId.get(segment.kind + segment.id);
  };
  let same = held.length === next.length;
  const result = next.map((segment, index) => {
    if (segment === held[index]) return segment;
    const prior = heldAs(segment);
    const kept =
      prior !== undefined && sameProjectedSegment(prior, segment)
        ? prior
        : segment;
    if (kept !== held[index]) same = false;
    return kept;
  });
  return same ? held : result;
}
