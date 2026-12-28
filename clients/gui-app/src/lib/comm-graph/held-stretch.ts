/**
 * One feed's rows around a play position, with no gap between its edges.
 * Live rows arrive in ingest order and are held in capture order. Once an
 * edge drops a row, only a later page can bring it back.
 */
import { shallow } from "zustand/shallow";
import type { CommGraphHeldEnd, StretchChat } from "@/lib/comm-graph/held-feed";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

/**
 * The most rows held, and the most live rows set aside at once. A view may need
 * at most this many, its position's own row included.
 */
const STRETCH_ROWS = 3_000;
/** The most one page of the feed goes through. */
export const STRETCH_PAGE_ROWS = 500;
/** How far beyond its need the side the view moves toward is read. */
const SPARE_ROWS = 250;

/** A place in the order people see. `eventId` compares as a plain string. */
export interface StretchPlace {
  readonly capturedAt: number;
  readonly eventId: string;
}

/** `CommGraphEvent.timestamp` is the message's `capturedAt`. */
export type StretchRow = CommGraphEvent & {
  readonly eventId: string;
  readonly ingestVersion: number;
  readonly environmentId: string | null;
  /**
   * Which end is in the other task. `undefined` on a row from the live feed,
   * which does not say, and on no row from a page.
   */
  readonly peerEnd: "sender" | "receiver" | null | undefined;
};

export interface StretchPage {
  /** The answer's `taskId`: the task of every end that is not the `peerEnd`. */
  readonly taskId: string;
  /** Oldest first. */
  readonly rows: ReadonlyArray<StretchRow>;
  /** How far the page got. `null`: the first message, or the newest one, was reached. */
  readonly next: StretchPlace | null;
  /** The answer's `resumeCursor.ingestVersion`: the version the page was read at. */
  readonly readAt: number;
  readonly chats: ReadonlyArray<StretchChat>;
}

export type StretchEdge =
  /** Older end: the task's first message. Newer end: the newest one, so live messages extend it. */
  | { readonly kind: "end" }
  /** Read up to and including `from`. `null` where nothing has been read yet. */
  | { readonly kind: "more"; readonly from: StretchPlace | null };

export type StretchSide = "older" | "newer";

type StretchPurpose = StretchSide | "chats";
type ReadSlot = StretchRead | "failed" | null;

export interface StretchRead {
  /** `chats` fetches entries for messages already held and moves no edge. */
  readonly purpose: StretchPurpose;
  readonly direction: "before" | "after";
  readonly cursor: StretchPlace | null;
  readonly includeCursor: boolean;
  readonly maxRows: number;
}

/** What the caller is looking at. It is passed in, never remembered. */
export interface StretchView {
  /** `null` is live: the newest message held. */
  readonly position: StretchPlace | null;
  /** Which way play or the reader is moving, or `null` when still. */
  readonly toward: StretchSide | null;
  /** Messages the picture needs before and after the position. */
  readonly behind: number;
  readonly ahead: number;
  /** Whether the caller already knows this chat of the task from elsewhere. */
  readonly isKnownChat: (chatId: string) => boolean;
  readonly cards: HeldCardDemand;
}

/** Keys what only this module reads, so no caller can depend on it. */
const inner: unique symbol = Symbol("held-stretch");

export interface HeldStretch {
  /** In place order, each event once. */
  readonly rows: ReadonlyArray<StretchRow>;
  readonly older: StretchEdge;
  readonly newer: StretchEdge;
  /**
   * True once more live messages had to wait than a stretch can hold. It is
   * final: only a new stretch on a new live feed is without a gap again.
   */
  readonly restart: boolean;
  readonly [inner]: StretchInner;
}

interface StretchInner {
  /** The task's id as its pages spell it. `null` until the first page is in. */
  readonly taskId: string | null;
  /** The place the stretch was opened around has not been read itself. */
  readonly placeUnread: boolean;
  readonly reads: Readonly<Record<StretchPurpose, ReadSlot>>;
  /**
   * Live rows set aside, in place order: before the first page every one, then
   * those beyond an edge whose next page is on its way.
   */
  readonly waiting: ReadonlyArray<StretchRow>;
  /**
   * The highest `ingestVersion` dropped or let go on each side. A page read
   * at a lower version can lack that row.
   */
  readonly droppedVersion: Readonly<Record<StretchSide, number>>;
  readonly deletedBelow: number;
  /** Held live rows a `chats` read covered without bringing the page's copy. */
  readonly asked: ReadonlySet<string>;
  readonly chats: ReadonlyMap<string, HeldChat>;
}

interface HeldChat {
  readonly entry: StretchChat;
  readonly readAt: number;
}

export type StretchTarget =
  | { readonly kind: "head" }
  | { readonly kind: "first" }
  | { readonly kind: "around"; readonly place: StretchPlace };

const END: StretchEdge = { kind: "end" };

const SIDES: ReadonlyArray<StretchSide> = ["older", "newer"];

/** Net row membership changes, without comparing two held arrays. */
type RowChanges = Map<StretchRow, 1 | -1>;

function noteRowChange(
  changes: RowChanges | null,
  row: StretchRow,
  step: 1 | -1,
): void {
  if (changes === null) return;
  if (changes.get(row) === -step) changes.delete(row);
  else changes.set(row, step);
}

export function openStretch(target: StretchTarget): HeldStretch {
  const unread: StretchEdge = {
    kind: "more",
    from: target.kind === "around" ? target.place : null,
  };
  return {
    rows: [],
    older: target.kind === "first" ? END : unread,
    newer: target.kind === "head" ? END : unread,
    restart: false,
    [inner]: {
      taskId: null,
      placeUnread: target.kind === "around",
      reads: { older: null, newer: null, chats: null },
      waiting: [],
      droppedVersion: {
        older: Number.NEGATIVE_INFINITY,
        newer: Number.NEGATIVE_INFINITY,
      },
      deletedBelow: Number.NEGATIVE_INFINITY,
      asked: new Set(),
      chats: new Map(),
    },
  };
}

/** The reads to start now, at most one for each purpose. */
export function stretchReads(
  stretch: HeldStretch,
  view: StretchView,
): ReadonlyArray<StretchRead> {
  if (stretch.restart) return [];
  const { reads } = stretch[inner];
  // Reading ahead stops at what fits, or letting go would undo it each time.
  const room = STRETCH_ROWS - view.behind - view.ahead - 1;
  const spare = Math.min(SPARE_ROWS, room);
  const wanted = shortSides(stretch, view, spare).map((side) =>
    sideRead(stretch, side),
  );
  return [
    ...wanted,
    chatsRead(view.cards.forStretch(stretch, view.isKnownChat)),
  ]
    .filter((read) => read !== null)
    .filter((read) => reads[read.purpose] === null);
}

export function withReadStarted(
  stretch: HeldStretch,
  read: StretchRead,
): HeldStretch {
  if (stretch.restart || stretch[inner].reads[read.purpose] !== null)
    return stretch;
  return withReadSlot(stretch, read.purpose, read);
}

export function withPage(
  stretch: HeldStretch,
  read: StretchRead,
  page: StretchPage,
  view: StretchView,
): HeldStretch {
  const started = stretch[inner].reads[read.purpose];
  if (stretch.restart || !isSameRead(started, read)) {
    return stretch;
  }
  return read.purpose === "chats"
    ? withChatsPage(stretch, started, page, view)
    : withSidePage(stretch, read.purpose, page, view);
}

/** A late or invalid answer leaves the edge it was asked for unchanged. */
export function tookStretchPage(
  before: HeldStretch,
  after: HeldStretch,
  read: StretchRead,
): boolean {
  if (read.purpose !== "chats") {
    return before[read.purpose] !== after[read.purpose];
  }
  return (
    before.rows !== after.rows ||
    before[inner].asked !== after[inner].asked ||
    before[inner].chats !== after[inner].chats
  );
}

/** The read's purpose stays failed, and is not offered, until a retry. */
export function withReadFailed(
  stretch: HeldStretch,
  read: StretchRead,
): HeldStretch {
  if (stretch.restart || !isInFlight(stretch, read)) return stretch;
  return withWaitingSettled(
    withReadSlot(stretch, read.purpose, "failed"),
    null,
  );
}

export function withReadCancelled(
  stretch: HeldStretch,
  read: StretchRead,
): HeldStretch {
  if (!isInFlight(stretch, read)) return stretch;
  return withWaitingSettled(withReadSlot(stretch, read.purpose, null), null);
}

export function withRetry(stretch: HeldStretch): HeldStretch {
  const { reads } = stretch[inner];
  if (stretch.restart || !Object.values(reads).includes("failed"))
    return stretch;
  return withInner(stretch, {
    reads: {
      older: clearFailure(reads.older),
      newer: clearFailure(reads.newer),
      chats: clearFailure(reads.chats),
    },
  });
}

function clearFailure(slot: ReadSlot): StretchRead | null {
  return slot === "failed" ? null : slot;
}

export function withChatsRetry(stretch: HeldStretch): HeldStretch {
  return !stretch.restart && stretch[inner].reads.chats === "failed"
    ? withReadSlot(stretch, "chats", null)
    : stretch;
}

/** Dropped live rows advance the version floor without changing the picture. */
export function withLiveRows(
  stretch: HeldStretch,
  rows: ReadonlyArray<StretchRow>,
  view: StretchView,
): HeldStretch {
  if (stretch.restart) return stretch;
  const changes: RowChanges = new Map();
  const taken = withRowsReceived(stretch, rows, changes);
  if (taken[inner].waiting.length > STRETCH_ROWS) {
    return { ...withInner(stretch, { waiting: [] }), restart: true };
  }
  return finishRows(stretch, taken, { changes, page: null, view });
}

/** Permanently raises the ingest-version floor and removes rows below it. */
export function withDeletedBelow(
  stretch: HeldStretch,
  version: number,
): HeldStretch {
  const { deletedBelow, waiting } = stretch[inner];
  if (stretch.restart || version <= deletedBelow) return stretch;
  const rows = rowsFrom(stretch.rows, version);
  const pruned = withInner(
    { ...stretch, rows },
    { waiting: rowsFrom(waiting, version), deletedBelow: version },
  );
  if (rows === stretch.rows) return pruned;
  const { chats, asked, taskId } = pruned[inner];
  const kept = reachableCards(rows, chats, taskId);
  return withInner(pruned, {
    chats: kept.size === chats.size ? chats : kept,
    asked: new Set(
      rows.flatMap(({ eventId }) => (asked.has(eventId) ? [eventId] : [])),
    ),
  });
}

/**
 * The index of the last row at or before `place`, or -1, so a position stays
 * usable after its own row was deleted.
 */
export function stretchIndexAt(
  stretch: HeldStretch,
  place: StretchPlace,
): number {
  return lastIndexAt(stretch.rows, place);
}

/** Do not publish a new window for private cursor, demand or dropped-row changes. */
export function sameStretchPicture(a: HeldStretch, b: HeldStretch): boolean {
  return (
    a.rows === b.rows &&
    sameStretchEdge(a.older, b.older) &&
    sameStretchEdge(a.newer, b.newer) &&
    a[inner].taskId === b[inner].taskId &&
    sameCardPicture(a[inner].chats, b[inner].chats)
  );
}

function sameCardPicture(
  a: ReadonlyMap<string, HeldChat>,
  b: ReadonlyMap<string, HeldChat>,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, card] of a) {
    if (b.get(key)?.entry !== card.entry) return false;
  }
  return true;
}

export function sameStretchEdge(a: StretchEdge, b: StretchEdge): boolean {
  if (a === b) return true;
  return a.kind === "more" && b.kind === "more" && isSamePlace(a.from, b.from);
}

export type StretchState = "ready" | "outside" | "failed" | "loading";

/** `outside` wins over `ready`: beyond an edge, the position's own row is not held. */
export function stretchState(
  stretch: HeldStretch,
  view: StretchView,
): StretchState {
  if (view.position !== null && sideBeyond(stretch, view.position) !== null) {
    return "outside";
  }
  const short = shortSides(stretch, view, 0);
  if (short.length === 0) return "ready";
  return short.some((side) => stretch[inner].reads[side] === "failed")
    ? "failed"
    : "loading";
}

/** The held entry. `taskId` is `null` for one whose task its row did not settle. */
export function stretchChat(
  stretch: HeldStretch,
  taskId: string | null,
  chatId: string,
): StretchChat | null {
  return stretch[inner].chats.get(chatKey(taskId, chatId))?.entry ?? null;
}

export function stretchEnd(
  stretch: HeldStretch,
  row: StretchRow,
  end: "sender" | "receiver",
): CommGraphHeldEnd {
  const { peerEnd, peerEpicId, senderAgentId, receiverAgentId } = row;
  const chatId = end === "sender" ? senderAgentId : receiverAgentId;
  const hasPeerEnd = peerEnd !== null && peerEnd !== undefined;
  let isInOtherTask: boolean | null = false;
  if (peerEpicId !== null) isInOtherTask = hasPeerEnd ? peerEnd === end : null;
  let taskId: string | null = null;
  if (isInOtherTask !== null) {
    taskId = isInOtherTask ? peerEpicId : stretch[inner].taskId;
  }
  return {
    isInOtherTask,
    chat: chatId === null ? null : stretchChat(stretch, taskId, chatId),
  };
}

function withInner(
  stretch: HeldStretch,
  change: Partial<StretchInner>,
): HeldStretch {
  return { ...stretch, [inner]: { ...stretch[inner], ...change } };
}

function withEdge(
  stretch: HeldStretch,
  side: StretchSide,
  edge: StretchEdge,
): HeldStretch {
  return side === "older"
    ? withInner({ ...stretch, older: edge }, { placeUnread: false })
    : { ...stretch, newer: edge };
}

export function placeOfStretchRow(row: StretchRow): StretchPlace {
  return { capturedAt: row.timestamp, eventId: row.eventId };
}

export function compareStretchPlaces(a: StretchPlace, b: StretchPlace): number {
  if (a.capturedAt !== b.capturedAt) return a.capturedAt - b.capturedAt;
  if (a.eventId === b.eventId) return 0;
  return a.eventId < b.eventId ? -1 : 1;
}

function lastIndexAt(
  rows: ReadonlyArray<StretchRow>,
  place: StretchPlace,
): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareStretchPlaces(placeOfStretchRow(rows[middle]), place) <= 0)
      low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Joins overlapping page and live rows without duplicating the event. */
function withRowsSlotted(
  rows: ReadonlyArray<StretchRow>,
  added: ReadonlyArray<StretchRow>,
  changes: RowChanges | null,
): ReadonlyArray<StretchRow> {
  let slotted: StretchRow[] | null = null;
  for (const row of added) {
    const current = slotted ?? rows;
    const at = lastIndexAt(current, placeOfStretchRow(row));
    const isHeld = at >= 0 && current[at].eventId === row.eventId;
    if (isHeld) {
      const held = current[at];
      const joined = joinPageAndLive(held, row);
      if (joined === held) continue;
      slotted ??= [...rows];
      slotted[at] = joined;
      noteRowChange(changes, held, -1);
      noteRowChange(changes, joined, 1);
    } else {
      slotted ??= [...rows];
      slotted.splice(at + 1, 0, row);
      noteRowChange(changes, row, 1);
    }
  }
  return slotted ?? rows;
}

function joinPageAndLive(held: StretchRow, added: StretchRow): StretchRow {
  const incomingLive = isLiveOnly(added);
  if (isLiveOnly(held) === incomingLive) return held;
  if (incomingLive && !held.detailsMissing) return held;
  const page = incomingLive ? held : added;
  const { messageText, originKind, originChatId, originRefId } = incomingLive
    ? added
    : held;
  return {
    ...page,
    messageText,
    originKind,
    originChatId,
    originRefId,
    detailsMissing: false,
  };
}

function rowsFrom(
  rows: ReadonlyArray<StretchRow>,
  version: number,
): ReadonlyArray<StretchRow> {
  const kept = rows.filter((row) => row.ingestVersion >= version);
  return kept.length === rows.length ? rows : kept;
}

function isLiveOnly(row: StretchRow): boolean {
  return row.peerEnd === undefined;
}

/**
 * The side on which a place lies beyond an edge that is `more`, or `null`. An
 * edge's own place is inside, and nothing is beyond an edge not read from yet.
 */
function sideBeyond(
  stretch: HeldStretch,
  place: StretchPlace,
): StretchSide | null {
  const { older, newer } = stretch;
  if (
    older.kind === "more" &&
    older.from !== null &&
    compareStretchPlaces(place, older.from) < 0
  ) {
    return "older";
  }
  if (
    newer.kind === "more" &&
    newer.from !== null &&
    compareStretchPlaces(place, newer.from) > 0
  ) {
    return "newer";
  }
  return null;
}

/** Counts either side without including the position's row. */
function heldAround(
  stretch: HeldStretch,
  position: StretchPlace | null,
): Readonly<Record<StretchSide, number>> {
  const { rows } = stretch;
  const last = rows.length - 1;
  if (position === null) return { older: Math.max(last, 0), newer: 0 };
  const at = lastIndexAt(rows, position);
  const isHeld = at >= 0 && isSamePlace(placeOfStretchRow(rows[at]), position);
  return { older: isHeld ? at : at + 1, newer: last - at };
}

function shortSides(
  stretch: HeldStretch,
  view: StretchView,
  spare: number,
): ReadonlyArray<StretchSide> {
  const { position, toward, behind, ahead } = view;
  const held = heldAround(stretch, position);
  const needsPlace =
    stretch[inner].placeUnread ||
    (position === null && stretch.rows.length === 0);
  return SIDES.filter((side) => {
    const edge = stretch[side];
    if (edge.kind === "end") return false;
    const need = side === "older" ? behind : ahead;
    return (
      edge.from === null ||
      (side === "older" && needsPlace) ||
      held[side] < need + (toward === side ? spare : 0)
    );
  });
}

/** The read that goes on from a side's edge, or `null` at the end. */
function sideRead(stretch: HeldStretch, side: StretchSide): StretchRead | null {
  const edge = stretch[side];
  if (edge.kind === "end") return null;
  return {
    purpose: side,
    direction: side === "older" ? "before" : "after",
    cursor: edge.from,
    includeCursor: side === "older" && stretch[inner].placeUnread,
    maxRows: STRETCH_PAGE_ROWS,
  };
}

/** Card demand follows one reader holding, independently of published pictures. */
export class HeldCardDemand {
  rows: ReadonlyArray<StretchRow> | null = null;
  taskId: string | null = null;
  asked: ReadonlySet<string> = new Set();
  chats: ReadonlyMap<string, HeldChat> = new Map();
  isKnownChat: StretchView["isKnownChat"] = () => false;
  readonly direct = new Map<string, number>();
  /** Roots that name each key through a row or a parent, including missing cards. */
  readonly owners = new Map<string, Set<string>>();
  readonly liveChats = new Map<
    string,
    { rows: Set<StretchRow>; known: boolean }
  >();
  readonly pending: StretchRow[] = [];

  forStretch(
    stretch: HeldStretch,
    isKnownChat: StretchView["isKnownChat"],
  ): HeldCardDemand {
    const { taskId, asked, chats } = stretch[inner];
    if (
      this.rows === stretch.rows &&
      this.isKnownChat === isKnownChat &&
      this.taskId === taskId &&
      this.asked === asked &&
      this.chats === chats
    ) {
      return this;
    }
    this.rows = stretch.rows;
    this.taskId = taskId;
    this.asked = asked;
    this.chats = chats;
    this.isKnownChat = isKnownChat;
    this.direct.clear();
    this.owners.clear();
    this.liveChats.clear();
    this.pending.length = 0;
    const unnamed = new Set<string>();
    for (const row of stretch.rows) updateCardMembership(this, row, 1, unnamed);
    return this;
  }
}

function chatsRead(index: HeldCardDemand): StretchRead | null {
  const oldest = index.pending.at(0);
  return oldest === undefined
    ? null
    : {
        purpose: "chats",
        direction: "after",
        cursor: placeOfStretchRow(oldest),
        includeCursor: true,
        maxRows: 1,
      };
}

function rowWantsCard(index: HeldCardDemand, row: StretchRow): boolean {
  if (index.asked.has(row.eventId)) return false;
  const isMissing = (chatId: string | null): boolean =>
    chatId !== null &&
    !index.chats.has(chatKey(index.taskId, chatId)) &&
    index.liveChats.get(chatId)?.known !== true;
  return (
    row.peerEpicId !== null ||
    isMissing(row.senderAgentId) ||
    isMissing(row.receiverAgentId)
  );
}

function updatePendingCard(
  index: HeldCardDemand,
  row: StretchRow,
  wanted: boolean,
): void {
  const at = lastIndexAt(index.pending, placeOfStretchRow(row));
  const present = at >= 0 && index.pending[at].eventId === row.eventId;
  if (wanted && !present) index.pending.splice(at + 1, 0, row);
  else if (!wanted && present) index.pending.splice(at, 1);
}

function updateCardMembership(
  index: HeldCardDemand,
  row: StretchRow,
  step: 1 | -1,
  unnamed: Set<string>,
): void {
  visitRowChats(row, index.taskId, (key) => {
    const before = index.direct.get(key) ?? 0;
    const count = before + step;
    if (count === 0) index.direct.delete(key);
    else index.direct.set(key, count);
    if (before === 0 || count === 0)
      updateCardOwners(index, key, step, unnamed);
  });
  if (!isLiveOnly(row)) return;
  for (const id of [row.senderAgentId, row.receiverAgentId]) {
    if (id !== null) updateLiveChatIndex(index, id, row, step);
  }
  updatePendingCard(index, row, step === 1 && rowWantsCard(index, row));
}

function visitRowChats(
  row: StretchRow,
  taskId: string | null,
  visit: (key: string) => void,
): void {
  for (const end of ["sender", "receiver"] as const) {
    const id = end === "sender" ? row.senderAgentId : row.receiverAgentId;
    if (id !== null)
      for (const task of tasksOfEnd(row, end, taskId)) visit(chatKey(task, id));
  }
}

function updateLiveChatIndex(
  index: HeldCardDemand,
  chatId: string,
  row: StretchRow,
  step: 1 | -1,
): void {
  const { liveChats } = index;
  const chat = liveChats.get(chatId);
  if (step === 1) {
    if (chat === undefined)
      liveChats.set(chatId, {
        rows: new Set([row]),
        known: index.isKnownChat(chatId),
      });
    else chat.rows.add(row);
  } else if (chat?.rows.delete(row) && chat.rows.size === 0)
    liveChats.delete(chatId);
}

function reachableCards(
  rows: ReadonlyArray<StretchRow>,
  chats: ReadonlyMap<string, HeldChat>,
  taskId: string | null,
): ReadonlyMap<string, HeldChat> {
  if (chats.size === 0) return chats;
  const kept = new Map<string, HeldChat>();
  for (const row of rows) {
    visitRowChats(row, taskId, (root) => {
      walkParents(chats, root, (key, card) => {
        if (card === undefined || kept.has(key)) return false;
        kept.set(key, card);
        return true;
      });
    });
  }
  return kept;
}

function walkParents(
  chats: ReadonlyMap<string, HeldChat>,
  root: string,
  visit: (key: string, card: HeldChat | undefined) => boolean,
): void {
  const seen = new Set<string>();
  let key = root;
  while (!seen.has(key)) {
    const card = chats.get(key);
    if (!visit(key, card)) break;
    seen.add(key);
    const entry = card?.entry;
    if (entry?.result !== "card" || entry.parentChatId === null) break;
    key = chatKey(entry.taskId, entry.parentChatId);
  }
}

function updateCardOwners(
  index: HeldCardDemand,
  root: string,
  step: 1 | -1,
  unnamed: Set<string>,
): void {
  walkParents(index.chats, root, (key) => {
    const owners = index.owners.get(key);
    if (step === 1) {
      if (owners === undefined) index.owners.set(key, new Set([root]));
      else owners.add(root);
      unnamed.delete(key);
    } else if (owners?.delete(root) && owners.size === 0) {
      index.owners.delete(key);
      unnamed.add(key);
    }
    return true;
  });
}

interface CardChanges {
  readonly changes: RowChanges;
  readonly page: StretchPage | null;
  readonly view: StretchView;
}

function withCardChanges(
  before: HeldStretch,
  after: HeldStretch,
  input: CardChanges,
): HeldStretch {
  const { changes, page, view } = input;
  const taskId = after[inner].taskId;
  const basis =
    before[inner].taskId === taskId ? before : withInner(before, { taskId });
  const index = view.cards.forStretch(basis, view.isKnownChat);
  const unnamed = new Set<string>();
  let asked: Set<string> | null = null;
  for (const [row, step] of changes) {
    updateCardMembership(index, row, step, unnamed);
    if (step === -1 && index.asked.has(row.eventId)) {
      asked ??= new Set(index.asked);
      asked.delete(row.eventId);
    }
  }
  if (asked !== null) index.asked = asked;
  if (page !== null) applyCardEntries(index, page, unnamed);
  if ([...unnamed].some((key) => index.chats.has(key))) {
    const kept = new Map(index.chats);
    for (const key of unnamed) kept.delete(key);
    index.chats = kept;
  }
  index.rows = after.rows;
  return withInner(after, { asked: index.asked, chats: index.chats });
}

function changedPageCards(
  index: HeldCardDemand,
  page: StretchPage,
): ReadonlyMap<string, HeldChat> {
  const updated = new Map<string, HeldChat>();
  for (const entry of page.chats) {
    const key = chatKey(entry.taskId, entry.chatId);
    const held = index.chats.get(key);
    if (held !== undefined && held.readAt > page.readAt) continue;
    const value =
      held !== undefined && shallow(held.entry, entry) ? held.entry : entry;
    if (held?.entry === value && held.readAt === page.readAt) continue;
    updated.set(key, { entry: value, readAt: page.readAt });
  }
  return updated;
}

function applyCardEntries(
  index: HeldCardDemand,
  page: StretchPage,
  unnamed: Set<string>,
): void {
  const updated = changedPageCards(index, page);
  const roots = new Set<string>();
  const demandChanged = new Set<string>();
  for (const [key, { entry }] of updated) {
    const held = index.chats.get(key);
    if (!index.owners.has(key)) unnamed.add(key);
    if (held === undefined && fillsLiveDemand(index, entry))
      demandChanged.add(entry.chatId);
    if (cardParent(held?.entry) !== cardParent(entry)) {
      for (const root of index.owners.get(key) ?? []) roots.add(root);
    }
  }
  if (updated.size === 0) return;
  for (const root of roots) updateCardOwners(index, root, -1, unnamed);
  index.chats = new Map([...index.chats, ...updated]);
  for (const root of roots) updateCardOwners(index, root, 1, unnamed);
  for (const chatId of demandChanged) {
    for (const row of index.liveChats.get(chatId)?.rows ?? []) {
      updatePendingCard(index, row, rowWantsCard(index, row));
    }
  }
}

function fillsLiveDemand(index: HeldCardDemand, entry: StretchChat): boolean {
  const live = index.liveChats.get(entry.chatId);
  return entry.taskId === index.taskId && live?.known === false;
}

function cardParent(entry: StretchChat | undefined): string | null {
  return entry?.result === "card" ? entry.parentChatId : null;
}

export function withChatKnowledgeChanged(
  stretch: HeldStretch,
  view: StretchView,
  mayHaveChanged: ((chatId: string) => boolean) | null,
): HeldStretch {
  const { isKnownChat } = view;
  const index = view.cards.forStretch(stretch, isKnownChat);
  const rows = new Set<StretchRow>();
  for (const [chatId, chat] of index.liveChats) {
    if (mayHaveChanged !== null && !mayHaveChanged(chatId)) continue;
    const known = isKnownChat(chatId);
    if (known === chat.known) continue;
    chat.known = known;
    for (const row of chat.rows) rows.add(row);
  }
  if (rows.size === 0) return stretch;
  let asked: Set<string> | null = null;
  for (const row of rows) {
    if (!index.asked.has(row.eventId)) continue;
    asked ??= new Set(index.asked);
    asked.delete(row.eventId);
  }
  if (asked !== null) index.asked = asked;
  for (const row of rows)
    updatePendingCard(index, row, rowWantsCard(index, row));
  return withChatsRetry(withInner(stretch, { asked: index.asked }));
}

function isSamePlace(a: StretchPlace | null, b: StretchPlace | null): boolean {
  if (a === null || b === null) return a === b;
  return compareStretchPlaces(a, b) === 0;
}

function isReading(slot: ReadSlot): slot is StretchRead {
  return slot !== null && slot !== "failed";
}

function isSameRead(
  started: ReadSlot,
  read: StretchRead,
): started is StretchRead {
  return (
    isReading(started) &&
    started.purpose === read.purpose &&
    started.includeCursor === read.includeCursor &&
    isSamePlace(started.cursor, read.cursor)
  );
}

function isInFlight(stretch: HeldStretch, read: StretchRead): boolean {
  return isSameRead(stretch[inner].reads[read.purpose], read);
}

function withReadSlot(
  stretch: HeldStretch,
  purpose: StretchPurpose,
  slot: ReadSlot,
): HeldStretch {
  return withInner(stretch, {
    reads: { ...stretch[inner].reads, [purpose]: slot },
  });
}

/** A read that includes its cursor makes progress by reaching that row. */
function isFurther(read: StretchRead, next: StretchPlace | null): boolean {
  if (next === null || read.cursor === null) return true;
  const step =
    read.direction === "after"
      ? compareStretchPlaces(next, read.cursor)
      : compareStretchPlaces(read.cursor, next);
  return read.includeCursor ? step >= 0 : step > 0;
}

/** Takes in a side's page, unless the edge its read went on from has moved. */
function withSidePage(
  stretch: HeldStretch,
  side: StretchSide,
  page: StretchPage,
  view: StretchView,
): HeldStretch {
  const read = sideRead(stretch, side);
  if (read === null || !isInFlight(stretch, read)) {
    return withWaitingSettled(withReadSlot(stretch, side, null), null);
  }
  if (
    !isFurther(read, page.next) ||
    page.readAt < stretch[inner].droppedVersion[side]
  ) {
    return withReadFailed(stretch, read);
  }
  const edged = withEdge(
    withReadSlot(stretch, side, null),
    side,
    page.next === null ? END : { kind: "more", from: page.next },
  );
  const inside = page.rows.filter(
    (row) =>
      row.ingestVersion >= edged[inner].deletedBelow &&
      sideBeyond(edged, placeOfStretchRow(row)) === null,
  );
  const changes: RowChanges = new Map();
  const rows = withRowsSlotted(stretch.rows, inside, changes);
  const taken = withInner({ ...edged, rows }, { taskId: page.taskId });
  return finishRows(stretch, withWaitingSettled(taken, changes), {
    changes,
    page,
    view,
  });
}

function withChatsPage(
  stretch: HeldStretch,
  read: StretchRead,
  page: StretchPage,
  view: StretchView,
): HeldStretch {
  if (!isFurther(read, page.next)) return withReadFailed(stretch, read);
  const { cursor } = read;
  const landed = withReadSlot(stretch, "chats", null);
  if (cursor === null) return landed;
  const index = lastIndexAt(landed.rows, cursor);
  if (index < 0) return landed;
  const held = landed.rows[index];
  if (held.eventId !== cursor.eventId) return landed;
  const enriched = page.rows.find((row) => row.eventId === held.eventId);
  if (enriched !== undefined) {
    const changes: RowChanges = new Map();
    const rows = withRowsSlotted(landed.rows, [enriched], changes);
    return withCardChanges(
      landed,
      { ...landed, rows },
      { changes, page, view },
    );
  }
  const cards = view.cards.forStretch(landed, view.isKnownChat);
  cards.asked = new Set([...cards.asked, held.eventId]);
  updatePendingCard(cards, held, false);
  return withInner(landed, { asked: cards.asked });
}

function finishRows(
  before: HeldStretch,
  taken: HeldStretch,
  input: CardChanges,
): HeldStretch {
  const { changes, page, view } = input;
  const trimmed = withExcessLetGo(taken, view, changes);
  const kept =
    changes.size === 0 && trimmed.rows !== before.rows
      ? { ...trimmed, rows: before.rows }
      : trimmed;
  return changes.size === 0 && page === null
    ? kept
    : withCardChanges(before, kept, input);
}

/** Parks rows beyond an edge only while a read could bring them inside. */
function withRowsReceived(
  stretch: HeldStretch,
  rows: ReadonlyArray<StretchRow>,
  changes: RowChanges | null,
): HeldStretch {
  const { taskId, reads, deletedBelow, waiting } = stretch[inner];
  const inside: StretchRow[] = [];
  const aside: StretchRow[] = [];
  let { droppedVersion } = stretch[inner];
  for (const row of rows) {
    if (row.ingestVersion < deletedBelow) continue;
    const beyond = sideBeyond(stretch, placeOfStretchRow(row));
    if (taskId === null || (beyond !== null && isReading(reads[beyond]))) {
      aside.push(row);
    } else if (beyond === null) {
      inside.push(row);
    } else {
      droppedVersion = raised(droppedVersion, beyond, row.ingestVersion);
    }
  }
  const held = withRowsSlotted(stretch.rows, inside, changes);
  const stillWaiting = withRowsSlotted(waiting, aside, null);
  if (
    held === stretch.rows &&
    stillWaiting === waiting &&
    droppedVersion === stretch[inner].droppedVersion
  ) {
    return stretch;
  }
  return withInner(
    { ...stretch, rows: held },
    { waiting: stillWaiting, droppedVersion },
  );
}

/** Sends the rows set aside on again, after an edge or a read changed. */
function withWaitingSettled(
  stretch: HeldStretch,
  changes: RowChanges | null,
): HeldStretch {
  const { waiting } = stretch[inner];
  return waiting.length === 0
    ? stretch
    : withRowsReceived(withInner(stretch, { waiting: [] }), waiting, changes);
}

function raised(
  versions: Readonly<Record<StretchSide, number>>,
  side: StretchSide,
  version: number,
): Readonly<Record<StretchSide, number>> {
  return version > versions[side] ? { ...versions, [side]: version } : versions;
}

/**
 * Brings the rows down to `STRETCH_ROWS`: from the side the view moves away
 * from, then from the other side. What the view needs is never let go.
 */
function withExcessLetGo(
  stretch: HeldStretch,
  view: StretchView,
  changes: RowChanges,
): HeldStretch {
  const excess = stretch.rows.length - STRETCH_ROWS;
  if (excess <= 0) return stretch;
  const held = heldAround(stretch, view.position);
  const spareOlder = Math.max(held.older - view.behind, 0);
  const spareNewer = Math.max(held.newer - view.ahead, 0);
  const isOlderFirst =
    view.toward === null ? spareOlder >= spareNewer : view.toward === "newer";
  const older = Math.min(
    spareOlder,
    isOlderFirst ? excess : Math.max(excess - spareNewer, 0),
  );
  const newer = Math.min(spareNewer, excess - older);
  if (older === 0 && newer === 0) return stretch;
  const { rows } = stretch;
  const end = rows.length - newer;
  const droppedVersion = { ...stretch[inner].droppedVersion };
  for (let i = 0; i < older; i++) {
    droppedVersion.older = letGo(rows[i], droppedVersion.older, changes);
  }
  for (let i = end; i < rows.length; i++) {
    droppedVersion.newer = letGo(rows[i], droppedVersion.newer, changes);
  }
  return withInner(
    {
      ...stretch,
      rows: rows.slice(older, end),
      older:
        older === 0
          ? stretch.older
          : { kind: "more", from: placeOfStretchRow(rows[older]) },
      newer:
        newer === 0
          ? stretch.newer
          : { kind: "more", from: placeOfStretchRow(rows[end - 1]) },
    },
    { droppedVersion, placeUnread: older === 0 && stretch[inner].placeUnread },
  );
}

function letGo(row: StretchRow, version: number, changes: RowChanges): number {
  noteRowChange(changes, row, -1);
  return Math.max(version, row.ingestVersion);
}

/** One string for the pair. The length keeps two pairs from sharing one. */
function chatKey(taskId: string | null, chatId: string): string {
  return taskId === null ? `:${chatId}` : `${taskId.length}:${taskId}${chatId}`;
}

/** The tasks an end of a row can be in. A row that does not settle it names all. */
function tasksOfEnd(
  row: StretchRow,
  end: "sender" | "receiver",
  taskId: string | null,
): ReadonlyArray<string | null> {
  if (row.peerEpicId === null) return [taskId];
  if (row.peerEnd === null || row.peerEnd === undefined) {
    return [taskId, row.peerEpicId, null];
  }
  return [row.peerEnd === end ? row.peerEpicId : taskId];
}
