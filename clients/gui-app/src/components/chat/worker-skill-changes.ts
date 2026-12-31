import {
  assistantRowId,
  assistantRowTurnKey,
  assistantSliceRowId,
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  isPersonReactionEntry,
  personReactionOfRow,
} from "@/lib/chat/person-reaction-rows";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import {
  focusedIndexLeavesOut,
  skeletonOrdinalByRowId,
  spanEvents,
  spanMessages,
  type HydratedSpan,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/*
 * Where the skill changes of a bot's workers stand in the bot's own chat.
 *
 * No block of the chat holds one: the app lays each into the turn it was made
 * in, as the segment a skill change of the bot's own is. A row of its own would
 * not do. The list places rows by the host's numbering, and draws a row that
 * numbering does not know after every other.
 *
 * The Focused index names no turn that draws nothing by itself. A change made
 * in one goes by the rows the index does list: into the turn drawn before it,
 * or, past a message the person sent since, into the turn after that message.
 * Where another message stands there, or the person's first message follows, it
 * does get a row of its own, which the list seats after the row before it
 * ({@link rowBeforeRowBetweenTurns}). The app can still hold such a turn, and
 * that alone gives it no place ({@link rowsWithPlace}).
 */

/**
 * The changes each turn holds, by turn key. In a Focused window also those that
 * stand after a row that is no turn, by {@link afterRowKey}.
 */
export type WorkerSkillChangesByTurn = ReadonlyMap<
  string,
  readonly WorkerSkillChange[]
>;

export const NO_WORKER_SKILL_CHANGES: WorkerSkillChangesByTurn = new Map();

interface Turn {
  readonly turnKey: string;
  readonly startedAt: number;
}

/** The turns an index names, by when they started. */
const turnsBySkeleton = new WeakMap<
  TranscriptWindow["skeleton"],
  readonly Turn[]
>();

function indexedTurns(skeleton: TranscriptWindow["skeleton"]): readonly Turn[] {
  const held = turnsBySkeleton.get(skeleton);
  if (held !== undefined) return held;
  const turns: Turn[] = [];
  for (const entry of skeleton) {
    const turnKey =
      entry === undefined ? null : assistantRowTurnKey(entry.rowId);
    if (entry === undefined || turnKey === null) continue;
    // A turn's rows share one start and stand together.
    if (turns.at(-1)?.turnKey === turnKey) continue;
    turns.push({ turnKey, startedAt: entry.createdAt });
  }
  turnsBySkeleton.set(skeleton, turns);
  return turns;
}

/**
 * The turns of the loaded rows, the newest of which the index may not name yet.
 * A row that runs with nothing in it yet is none: "Working…" stands last by a
 * time made for the list, not by when its turn began.
 */
function loadedTurns(rows: readonly ChatMessage[]): readonly Turn[] {
  return rows.flatMap((row) => {
    if (row.runState !== null && row.segments.length === 0) return [];
    const turnKey = assistantRowTurnKey(row.id);
    return turnKey === null ? [] : [{ turnKey, startedAt: row.createdAt }];
  });
}

/** The last of `turns`, sorted, that started at or before `at`. */
function turnAt(turns: readonly Turn[], at: number): Turn | null {
  let low = 0;
  let high = turns.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (turns[middle].startedAt <= at) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? null : turns[low - 1];
}

/** The one that started later, `first` when they started together. */
function laterStarted(first: Turn | null, second: Turn | null): Turn | null {
  if (first === null || second === null) return first ?? second;
  return second.startedAt > first.startedAt ? second : first;
}

/**
 * The changes each turn holds: those made while it ran, and after it until the
 * next one started. The turn need not be loaded. A change from before the first
 * turn is in none. While the index is replaced, the old one still names the
 * turns the new one does not yet: else their changes would stand in an earlier
 * turn until it does.
 */
export function workerSkillChangesByTurn(
  changes: readonly WorkerSkillChange[],
  rows: readonly ChatMessage[],
  window: TranscriptWindow | null,
  courierSkin: boolean,
): WorkerSkillChangesByTurn {
  if (changes.length === 0) return NO_WORKER_SKILL_CHANGES;
  // An older host may have supplied the ordinary index to a Focused tile.
  if (window !== null && courierSkin)
    return focusedChangesByTurn(changes, rows, window);
  const byTurn = new Map<string, WorkerSkillChange[]>();
  const known = [loadedTurns(rows)];
  if (window !== null)
    known.push(
      indexedTurns(window.skeleton),
      indexedTurns(window.carriedSkeleton),
    );
  for (const change of changes) {
    const turn = known
      .map((turns) => turnAt(turns, change.at))
      .reduce(laterStarted);
    if (turn === null) continue;
    const held = byTurn.get(turn.turnKey);
    if (held === undefined) byTurn.set(turn.turnKey, [change]);
    else held.push(change);
  }
  return byTurn;
}

const AFTER_ROW_KEY = "after:";

/** No row: what stands after it stands before every other. */
const NO_ROW = "";

/** Where the changes that stand after the row `rowId`, no turn's, are kept. */
function afterRowKey(rowId: string): string {
  return `${AFTER_ROW_KEY}${rowId}`;
}

/** A row the Focused view draws, and when what it shows began. */
interface FocusedPlace {
  /** `null` for a row that is no turn's. */
  readonly turnKey: string | null;
  readonly rowId: string;
  readonly at: number;
}

/** Whether the Focused view draws no row for `entry`: a person's reaction is a mark. */
function takesNoPlace(
  entry: RowSkeletonEntry,
  exchangePeers: TranscriptWindow["exchangePeers"],
): boolean {
  return (
    focusedIndexLeavesOut(entry, exchangePeers) || isPersonReactionEntry(entry)
  );
}

// Before the replacement snapshot we still draw the carried picture.
// A running turn may have grown past its last assistant, including a steer
// whose trailing Working… piece has no ordinal of its own.
function liveTailNames(
  rows: readonly ChatMessage[],
  window: TranscriptWindow,
): Map<number, string> {
  const names = new Map<number, string>();
  const { carriedSkeleton, rowCount } = window;
  const last = rows.at(-1);
  const previous = carriedSkeleton.at(-1);
  const added = rowCount - carriedSkeleton.length;
  if (!previous || !last?.runState || added <= 0) return names;
  const turn = assistantRowTurnKey(previous.rowId);
  if (turn === null) return names;
  const end = emptySplitPiece(last) ? rows.length - 1 : rows.length;
  const start = end - added;
  if (start <= 0) return names;
  const anchor = rows[start - 1];
  const split =
    previous.rowId === assistantRowId(turn) &&
    anchor.id === assistantSliceRowId(turn, 0, true);
  if (!split && anchor.id !== previous.rowId) return names;
  const active = assistantRowTurnKey(last.id);
  for (let i = start; i < end; i++) {
    const row = rows[i];
    if (row.role === "user") {
      if (
        active !== turn &&
        !window.liveMessages.some((message) => message.messageId === row.id)
      )
        return new Map();
    } else if (assistantRowTurnKey(row.id) !== active) return new Map();
    names.set(carriedSkeleton.length + i - start, row.id);
  }
  return names;
}

function projectedSpan(
  window: TranscriptWindow,
  span: HydratedSpan,
  rows: readonly ChatMessage[],
): readonly TranscriptRowDescriptor[] {
  const { fromOrdinal, rowIds } = span;
  if (!rowIds.includes("")) return [];
  const running = rows.findLast((row) => row.runState !== null);
  const projected = projectTranscriptRows({
    messages: spanMessages(window, span),
    events: spanEvents(window, span),
    activeTurnId: running ? assistantRowTurnKey(running.id) : null,
    chatId: "",
  });
  // A tail starting at a steer includes the whole turn's records. Only
  // the suffix ending at the last ordinal belongs to this tail.
  const covered =
    fromOrdinal + rowIds.length === window.rowCount
      ? projected.slice(-rowIds.length)
      : projected;
  if (
    covered.length !== rowIds.length ||
    rowIds.some((id, i) => id && id !== covered[i].rowId)
  )
    return [];
  return covered;
}

// A legacy tail supplies records and positions before it names them.
// Project only the current serve: the tile can also hold old pages and edits.
function positionalNames(
  window: TranscriptWindow,
  rows: readonly ChatMessage[],
): Map<number, string> {
  if (window.focused || window.skeletonComplete) return new Map();
  if (window.invalidated) return liveTailNames(rows, window);
  const names = new Map<number, string>();
  const served = window.retainedBodyRestream?.served;
  for (const span of window.spans) {
    const { rowIds, fromOrdinal, positionalServesByOrdinal: seats } = span;
    if (!seats) continue;
    const covered = projectedSpan(window, span, rows);
    for (const [i, row] of covered.entries()) {
      const ordinal = fromOrdinal + i;
      const seat = seats.get(ordinal);
      if (
        rowIds[i] ||
        !seat ||
        seat.retained ||
        seat.unavailable.size ||
        window.positionalIndexUpdates?.has(ordinal)
      )
        continue;
      if (
        served &&
        !served.some(
          (range) => range.fromOrdinal <= ordinal && ordinal < range.toOrdinal,
        )
      )
        continue;
      names.set(ordinal, row.rowId);
    }
  }
  return names;
}

/**
 * A tail or range can name a row before the index reaches it. Even the
 * skeleton itself can still hold the old order on a same-epoch restream.
 * Only blocks served on this pass can contradict that order.
 */
function focusedEntryAt(
  window: TranscriptWindow,
  loaded: ReadonlyMap<string, ChatMessage>,
  rows: readonly ChatMessage[],
): (ordinal: number) => RowSkeletonEntry | ChatMessage | undefined {
  const {
    skeleton,
    carriedSkeleton,
    skeletonStreamCoveredThrough: through,
  } = window;
  if (window.skeletonComplete) return (ordinal) => skeleton[ordinal];
  const names = positionalNames(window, rows);
  const served = window.retainedBodyRestream?.served;
  let range = 0;
  for (const { fromOrdinal, rowIds } of window.spans) {
    for (const [offset, id] of rowIds.entries()) {
      const ordinal = fromOrdinal + offset;
      if (!id || (ordinal < through && skeleton[ordinal])) continue;
      if (served) {
        while (range < served.length && served[range].toOrdinal <= ordinal)
          range++;
        if (range === served.length || served[range].fromOrdinal > ordinal)
          continue;
      }
      names.set(ordinal, id);
    }
  }
  const named = new Set(names.values());
  return (ordinal) => {
    const current = skeleton[ordinal];
    if (ordinal < through && current) return current;
    const carried = carriedSkeleton[ordinal];
    const id = names.get(ordinal);
    if (id === undefined) {
      const held = current ?? carried;
      return held && !named.has(held.rowId) ? held : undefined;
    }
    if (current?.rowId === id) return current;
    if (carried?.rowId === id) return carried;
    const row = loaded.get(id);
    if (!row || row.runState === null || row.segments.length > 0) return row;
    return emptySplitPiece(row) ? row : undefined;
  };
}

// A steer can create a trailing Working… piece before any work for
// it arrives. Its synthetic time is not the start of a new reply.
function emptySplitPiece(body: ChatMessage | undefined): boolean {
  if (!body || body.runState === null || body.segments.length > 0) return false;
  const turn = assistantRowTurnKey(body.id);
  return turn !== null && body.id !== assistantRowId(turn);
}

/** A known hidden entry is different from a missing one. */
function placeOf(
  entry: RowSkeletonEntry | ChatMessage | undefined,
  window: TranscriptWindow,
  indexed: Set<string> | null,
  loaded: ReadonlyMap<string, ChatMessage>,
) {
  if (!entry) return null;
  const rowId = "rowId" in entry ? entry.rowId : entry.id;
  // A moved row's old slot no longer tells us who is there.
  if (indexed?.has(rowId)) return null;
  indexed?.add(rowId);
  const hidden =
    "rowId" in entry
      ? takesNoPlace(entry, window.exchangePeers)
      : personReactionOfRow(entry) !== null;
  const body = loaded.get(rowId);
  // A live row still draws its own changes after its stored body leaves.
  const gone = rowId === window.emptyPendingTail && !body;
  return {
    rowId,
    body,
    hidden: hidden || gone,
    createdAt: entry.createdAt,
    sentAt: body?.sentAt ?? entry.createdAt,
  };
}

function focusedRowLookup(window: TranscriptWindow) {
  // Reuse the complete index's row lookup while the reply streams.
  // Only a mixed or incomplete index can name a moved row twice.
  const positions = window.skeletonComplete
    ? skeletonOrdinalByRowId(window.skeleton)
    : null;
  const indexed =
    positions?.size === window.rowCount ? null : new Set<string>();
  return { indexed, known: indexed ?? positions };
}

/**
 * Keep a break (null) for each unknown run. Two places across a break need
 * not be neighbours. A carried index can still supply them during a rebuild.
 * A steer shares its turn's start in the index. Its loaded row says when it
 * was sent, and the pieces after it began no earlier.
 */
function focusedPlaces(rows: readonly ChatMessage[], window: TranscriptWindow) {
  const loaded = new Map(rows.map((row) => [row.id, row]));
  const entryAt = focusedEntryAt(window, loaded, rows);
  const { indexed, known } = focusedRowLookup(window);
  const places: (FocusedPlace | null)[] = [];
  let start = Number.NEGATIVE_INFINITY;
  let at = start;
  let began: number | null = null;
  let lastPlaced = -1;
  for (let ordinal = 0; ordinal < window.rowCount; ordinal += 1) {
    const entry = placeOf(entryAt(ordinal), window, indexed, loaded);
    if (entry === null) {
      if (places.at(-1) !== null) places.push(null);
      continue;
    }
    const { rowId, createdAt, hidden, body } = entry;
    // Leave the change after the steer until its next piece has content.
    if (hidden || (emptySplitPiece(body) && places.at(-1)?.turnKey === null)) {
      if (ordinal === 0) began = createdAt;
      continue;
    }
    if (createdAt !== start) at = createdAt;
    start = createdAt;
    const turnKey = assistantRowTurnKey(rowId);
    if (turnKey === null) at = Math.max(at, entry.sentAt);
    lastPlaced = ordinal;
    places.push({ turnKey, rowId, at });
  }
  const running = rows.filter(
    ({ id, runState }) => runState !== null && !known?.has(id),
  );
  for (const { turnKey, startedAt } of loadedTurns(running)) {
    at = Math.max(at, startedAt);
    places.push({ turnKey, rowId: "", at });
  }
  // A change in a silent opening before a person's message comes with it.
  const first = places.at(0);
  if (first?.turnKey === null && !loaded.has(first.rowId)) began = null;
  return { places, began, lastPlaced };
}

// While the old picture is the only one, preserve its last assistant's
// changes through a one-row wake-up. Once the prompt arrives in a legacy
// positional tail its timestamp bounds that ownership, even before the
// index names it. A gap of several rows gives no such proof.
function carriedEndBefore(
  lastPlaced: number,
  places: readonly (FocusedPlace | null)[],
  rows: readonly ChatMessage[],
  window: TranscriptWindow,
): number {
  const { carriedSkeleton, rowCount } = window;
  const previous = places.at(-2);
  if (
    window.focused ||
    places.at(-1) !== null ||
    !previous?.turnKey ||
    lastPlaced !== rowCount - 2 ||
    rowCount !== carriedSkeleton.length + 1 ||
    previous.rowId !== carriedSkeleton.at(-1)?.rowId
  )
    return -Infinity;
  return promptAfterTurn(previous.rowId, rows, window);
}

function promptAfterTurn(
  rowId: string,
  rows: readonly ChatMessage[],
  window: TranscriptWindow,
): number {
  const last = rows.at(-1);
  if (window.invalidated && last?.id === rowId) return Infinity;
  const tail = window.spans.at(-1);
  if (
    tail?.fromOrdinal !== window.rowCount - 1 ||
    tail.rowIds[0] !== "" ||
    last?.role !== "user" ||
    rows.at(-2)?.id !== rowId
  )
    return -Infinity;
  return last.sentAt ?? last.createdAt;
}

/** The rows the loaded blocks of the index name, which it may not itself yet. */
function rowsInBlocks(
  window: TranscriptWindow,
  rows: readonly ChatMessage[],
): ReadonlySet<string> {
  const ids = new Set(window.spans.flatMap(({ rowIds }) => rowIds));
  for (const id of positionalNames(window, rows).values()) ids.add(id);
  return ids;
}

/**
 * `rows` without those that take no place in the Focused view. Loaded or not,
 * they cut no turn there, and a change put in one would not be drawn, or would
 * be drawn after every other row: the list has no place for a turn that ended
 * and that neither the index nor a loaded block of it names. The index names a
 * turn by one row until it knows of the message that cut it.
 */
function rowsWithPlace(
  rows: readonly ChatMessage[],
  window: TranscriptWindow,
): readonly ChatMessage[] {
  const { skeleton, carriedSkeleton, exchangePeers } = window;
  const ordinals = skeletonOrdinalByRowId(skeleton);
  const carriedOrdinals = skeletonOrdinalByRowId(carriedSkeleton);
  const entryOf = (rowId: string): RowSkeletonEntry | undefined =>
    skeleton[ordinals.get(rowId) ?? -1] ??
    carriedSkeleton[carriedOrdinals.get(rowId) ?? -1];
  const inBlocks = rowsInBlocks(window, rows);
  return rows.filter(({ id, runState }) => {
    const turnKey = assistantRowTurnKey(id);
    const entry =
      entryOf(id) ??
      (turnKey === null ? undefined : entryOf(assistantRowId(turnKey)));
    return entry === undefined
      ? turnKey === null || runState !== null || inBlocks.has(id)
      : !takesNoPlace(entry, exchangePeers);
  });
}

/** {@link workerSkillChangesByTurn} by the rows a Focused window lists. */
function focusedChangesByTurn(
  changes: readonly WorkerSkillChange[],
  rows: readonly ChatMessage[],
  window: TranscriptWindow,
): WorkerSkillChangesByTurn {
  const { places, began, lastPlaced } = focusedPlaces(rows, window);
  const endBefore = carriedEndBefore(lastPlaced, places, rows, window);
  const byTurn = new Map<string, WorkerSkillChange[]>();
  for (const change of changes) {
    const before = places.findLastIndex(
      (place) => place !== null && place.at <= change.at,
    );
    const next = places.at(before + 1);
    // A missing row may own this change, or separate it from either neighbour.
    if (
      next === null &&
      (before !== places.length - 2 || change.at >= endBefore)
    )
      continue;
    if (before === -1 && (began === null || change.at < began)) continue;
    const place = before === -1 ? null : places[before];
    const key =
      place?.turnKey ?? next?.turnKey ?? afterRowKey(place?.rowId ?? NO_ROW);
    const held = byTurn.get(key);
    if (held === undefined) byTurn.set(key, [change]);
    else held.push(change);
  }
  return byTurn;
}

/** A row of a turn, and when the message that steered the turn into it was sent. */
interface TurnSlice {
  readonly row: ChatMessage;
  readonly steeredAt: number;
  /** Whether that message is loaded, between this row and the turn's row before it. */
  readonly steerLoaded: boolean;
}

/** Each turn's rows, in order. A steer stands between two of them, and all share one start. */
function slicesByTurn(
  rows: readonly ChatMessage[],
): ReadonlyMap<string, readonly TurnSlice[]> {
  const byTurn = new Map<string, TurnSlice[]>();
  let steeredAt = Number.NEGATIVE_INFINITY;
  let sinceSlice = false;
  for (const row of rows) {
    if (row.role === "user") {
      // Of several with nothing between them, the first ends the row before.
      if (!sinceSlice) steeredAt = row.sentAt ?? row.createdAt;
      sinceSlice = true;
      continue;
    }
    const turnKey = assistantRowTurnKey(row.id);
    if (turnKey === null) continue;
    const slices = byTurn.get(turnKey);
    if (slices === undefined)
      byTurn.set(turnKey, [
        { row, steeredAt: Number.NEGATIVE_INFINITY, steerLoaded: false },
      ]);
    else slices.push({ row, steeredAt, steerLoaded: sinceSlice });
    sinceSlice = false;
  }
  return byTurn;
}

/**
 * The row of a turn a change at `at` was made in: the one after the last steer
 * sent by then. A turn that ends on a steer closes with an empty row, which
 * stands for the reply above it and so is left empty.
 */
function rowAt(slices: readonly TurnSlice[], at: number): ChatMessage {
  const reached = slices.filter(({ steeredAt }) => steeredAt <= at);
  return (reached.findLast(({ row }) => row.segments.length > 0) ?? slices[0])
    .row;
}

/**
 * {@link rowAt} in the Focused view, which does not load every steer. One that
 * is not loaded does not say where it cut the turn, but what the rows on both
 * sides of it hold does: the change is not past the first with something begun
 * later.
 */
function focusedRowAt(slices: readonly TurnSlice[], at: number): ChatMessage {
  const reached = slices.filter(({ steeredAt }) => steeredAt <= at);
  const lastSteer = reached.findLastIndex(({ steerLoaded }) => steerLoaded);
  const beganLater = (segment: MessageSegment): boolean =>
    (beganAt(segment) ?? at) > at;
  return (
    reached
      .slice(Math.max(lastSteer, 0))
      .find(({ row }) => row.segments.some(beganLater))?.row ??
    rowAt(slices, at)
  );
}

/**
 * `rows` with each change of `byTurn` in its turn. One whose turn is not loaded
 * is left out, and comes with the turn. Every other row stays the object it
 * was, and a row that holds changes does while neither it nor they change: the
 * list compares both on every streamed token.
 */
export function withWorkerSkillChanges(
  rows: readonly ChatMessage[],
  byTurn: WorkerSkillChangesByTurn,
  window: TranscriptWindow | null,
  courierSkin: boolean,
): readonly ChatMessage[] {
  if (byTurn.size === 0) return rows;
  const focused = window !== null && courierSkin;
  const slices = slicesByTurn(focused ? rowsWithPlace(rows, window) : rows);
  const byRow = new Map<ChatMessage, WorkerSkillChange[]>();
  for (const [turnKey, ofTurn] of byTurn) {
    const ofRow = slices.get(turnKey);
    if (ofRow === undefined) continue;
    for (const change of ofTurn) {
      const row = (focused ? focusedRowAt : rowAt)(ofRow, change.at);
      const held = byRow.get(row);
      if (held === undefined) byRow.set(row, [change]);
      else held.push(change);
    }
  }
  const isAfterRow = (row: ChatMessage): boolean =>
    byTurn.has(afterRowKey(row.id));
  const opening = byTurn.get(afterRowKey(NO_ROW));
  if (byRow.size === 0 && opening === undefined && !rows.some(isAfterRow))
    return rows;
  const laidRows = rows.flatMap((row) => {
    const held = byRow.get(row);
    const after = byTurn.get(afterRowKey(row.id));
    // In Focused a change can stand in a turn that started after it was made.
    const opensAt = focused ? row.createdAt : Number.NEGATIVE_INFINITY;
    const laid = held === undefined ? row : rowWithChanges(row, held, opensAt);
    return after === undefined
      ? [laid]
      : [
          laid,
          rowWithChanges(rowBetweenTurns(row.id, after[0]), after, opensAt),
        ];
  });
  if (opening === undefined) return laidRows;
  const first = rowBetweenTurns(NO_ROW, opening[0]);
  return [rowWithChanges(first, opening, first.createdAt), ...laidRows];
}

const BETWEEN_TURNS_ROW = "worker-skills:";

/**
 * The id of the row that a row of nothing but workers' changes stands right
 * after, empty for one that stands before every other, or `null` when `rowId`
 * is no such row. The index names none of them.
 */
export function rowBeforeRowBetweenTurns(rowId: string): string | null {
  return rowId.startsWith(BETWEEN_TURNS_ROW)
    ? rowId.slice(BETWEEN_TURNS_ROW.length)
    : null;
}

const rowsBetweenTurns = new WeakMap<WorkerSkillChange, ChatMessage>();

/** The empty row after the row `rowId`, if any, for changes of which `first` is the first. */
function rowBetweenTurns(rowId: string, first: WorkerSkillChange): ChatMessage {
  const id = `${BETWEEN_TURNS_ROW}${rowId}`;
  const held = rowsBetweenTurns.get(first);
  if (held?.id === id) return held;
  const row: ChatMessage = {
    id,
    role: "assistant",
    content: "",
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: first.at,
    completedAt: first.at,
    showCompletionFooter: false,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
  rowsBetweenTurns.set(first, row);
  return row;
}

const rowsWithChanges = new WeakMap<
  ChatMessage,
  {
    readonly changes: readonly WorkerSkillChange[];
    readonly opensAt: number;
    readonly row: ChatMessage;
  }
>();

/** `row` with `changes` in it, those from before `opensAt` first. */
function rowWithChanges(
  row: ChatMessage,
  changes: readonly WorkerSkillChange[],
  opensAt: number,
): ChatMessage {
  const held = rowsWithChanges.get(row);
  if (
    held !== undefined &&
    held.opensAt === opensAt &&
    held.changes.length === changes.length &&
    held.changes.every((change, index) => change === changes[index])
  )
    return held.row;
  const laid = {
    ...row,
    segments: laidBetween(row.segments, changes, opensAt),
  };
  rowsWithChanges.set(row, { changes, opensAt, row: laid });
  return laid;
}

/**
 * `segments` with each change before the first that says it began later, and
 * those from before `opensAt` before them all.
 */
function laidBetween(
  segments: readonly MessageSegment[],
  changes: readonly WorkerSkillChange[],
  opensAt: number,
): readonly MessageSegment[] {
  const laid: MessageSegment[] = [];
  let next = 0;
  while (next < changes.length && changes[next].at < opensAt) {
    laid.push(segmentOf(changes[next]));
    next += 1;
  }
  for (const segment of segments) {
    const began = beganAt(segment);
    while (
      began !== null &&
      next < changes.length &&
      changes[next].at < began
    ) {
      laid.push(segmentOf(changes[next]));
      next += 1;
    }
    laid.push(segment);
  }
  return [...laid, ...changes.slice(next).map(segmentOf)];
}

/** When a segment began, for those whose data says. */
function beganAt(segment: MessageSegment): number | null {
  switch (segment.kind) {
    case "tool":
    case "command":
    case "subagent":
      return segment.startedAt;
    case "artifact_operation":
      return segment.changedAt;
    case "text":
      return segment.sentAt ?? null;
    case "error":
      return segment.hostTimestamp;
    default:
      return null;
  }
}

const segments = new WeakMap<WorkerSkillChange, ToolSegment>();

function segmentOf(change: WorkerSkillChange): ToolSegment {
  const held = segments.get(change);
  if (held !== undefined) return held;
  const segment: ToolSegment = {
    id: `worker-skill:${change.change.version}`,
    kind: "tool",
    toolName: "",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: null,
    startedAt: change.at,
    durationMs: null,
    parentId: null,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    skillChange: change.change,
    skillChangeBy: change.worker,
    skillChangeSettles: change.settles,
  };
  segments.set(change, segment);
  return segment;
}

/** Which changes the turn of an indexed row holds, equal while they are the same. */
export function turnChangesKey(
  byTurn: WorkerSkillChangesByTurn,
  entry: RowSkeletonEntry,
): string {
  if (byTurn.size === 0) return "";
  const turnKey = assistantRowTurnKey(entry.rowId);
  const held = turnKey === null ? undefined : byTurn.get(turnKey);
  return held === undefined
    ? ""
    : held.map(({ change }) => change.version).join(",");
}
