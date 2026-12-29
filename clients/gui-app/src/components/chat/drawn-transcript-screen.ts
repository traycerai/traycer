import { drawActivity } from "./held-activity";
import { rowBeforeRowBetweenTurns } from "@/components/chat/worker-skill-changes";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import {
  liveBackingLookup,
  transcriptListRows,
  visibleOrdinalRange,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  EAGER_TAIL_ROW_COUNT,
  replacementOrdinal,
  skeletonOrdinalByRowId,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { screenFor, type DrawnScreen } from "@/stores/chats/drawn-screen";
import type { ChatMessage } from "@/stores/composer/chat-store";

export interface HeldPresentation {
  readonly token: object;
  readonly hasActivity: boolean;
  readonly viewportOnly: boolean;
  readonly rows: readonly TranscriptListRow[];
  readonly demand: OrdinalRange | null;
  readonly atEnd: boolean;
  readonly atStart: boolean;
}

export function closedFoldEnd(rows: readonly TranscriptListRow[]): number {
  const fold = rows.at(0);
  return fold?.kind === "fold" && !fold.open ? fold.ordinalEnd : 0;
}

// Project the reader onto the incoming list only. If the anchor is gone,
// prefer a surviving neighbour before falling back to its former place.
function replacementStart(
  rows: readonly TranscriptListRow[],
  screen: DrawnScreen,
  count: number,
): number {
  const lastStart = Math.max(0, rows.length - count);
  if (screen.atEnd) return lastStart;
  const anchor = rows.findIndex((row) => row.key === screen.anchor);
  if (anchor >= 0) return Math.min(lastStart, anchor);
  const neighbour = rows.findIndex((row) =>
    row.kind === "hydrated"
      ? screen.visibleIds.has(row.model.id)
      : screen.visibleIds.has(row.key),
  );
  if (neighbour >= 0) return Math.min(lastStart, neighbour);
  const previous = screen.anchorOrdinal;
  const at = rows.findIndex(
    (row) => row.ordinal !== null && row.ordinal >= previous,
  );
  return at < 0 ? lastStart : Math.min(at, lastStart);
}

// The list has already put indexed messages and unplaced sends in order.
// A named placeholder can locate a neighbour even when that neighbour's
// body is missing. Never use this ordering pass to replace its content.
function inListOrder(screen: DrawnScreen, rows: readonly TranscriptListRow[]) {
  const saved = new Map(screen.rows.map((row) => [row.model.id, row.model]));
  const ordered: ChatMessage[] = [];
  for (const row of rows) {
    const body = row.kind === "hydrated" ? row.model : saved.get(row.key);
    if (body && ordered.at(-1)?.id !== body.id) ordered.push(body);
  }
  return ordered;
}

function isPerson(row: ChatMessage) {
  return row.role === "user" && row.agentSenderInfo === null;
}

// A skill change following a steer can move into the next piece of the
// same turn. That piece shares the turn's start. Find the surviving
// steer, or the last row of the run if the steer itself has left.
function tailBoundary(screen: DrawnScreen, rendered: readonly ChatMessage[]) {
  const end = rendered.findLastIndex((row) => row.id === screen.tailId);
  if (end >= 0 || !screen.tailId) return end;
  const prior = rowBeforeRowBetweenTurns(screen.tailId);
  if (!prior) return end;
  const steer = rendered.findLastIndex((row) => row.id === prior);
  return steer < 0 && screen.atEnd
    ? rendered.findLastIndex((row) => screen.runIds.has(row.id))
    : steer;
}

// Standalone skill lines have no persistent message id either. They
// need a known position after the saved run to join its tail.
function isNewSend(row: ChatMessage, recent: boolean) {
  return (
    rowBeforeRowBetweenTurns(row.id) === null &&
    (recent || row.persistentMessageId === null)
  );
}

// Acknowledgement may rename the temporary assistant after a pending
// send. Walk back from the newest row and insert each steer before its
// surviving neighbour, even when the former last key no longer exists.
function tailChanges(
  screen: DrawnScreen,
  rendered: readonly ChatMessage[],
  window: TranscriptWindow,
  unavailable: ReadonlySet<string>,
) {
  // A steer can move a reply to a new slice before a pending send. Insert
  // it when refreshing the old owner. If its key vanished, the saved
  // screen still shows the original reply until the index catches up.
  function isNewSlice(row: ChatMessage) {
    if (
      window.outsideView !== "focused" ||
      window.skeletonComplete ||
      window.invalidated ||
      window.indexRevisionRebuilding ||
      row.runState === null ||
      !row.turnId
    )
      return false;
    const prior = screen.rows.find(
      ({ model }) => model.turnId === row.turnId && model.runState !== null,
    );
    return prior && rendered.some((model) => model.id === prior.model.id);
  }
  const end = tailBoundary(screen, rendered);
  const first = rendered.findIndex((row) => screen.runIds.has(row.id));
  const live = liveBackingLookup(window, rendered);
  const appended: ChatMessage[] = [];
  const before = new Map<string, ChatMessage[]>();
  let next: string | undefined;
  let budget = EAGER_TAIL_ROW_COUNT;
  for (let i = rendered.length - 1; i >= 0 && budget > 0; i--) {
    const row = rendered[i];
    if (screen.ids.has(row.id)) {
      if (screen.runIds.has(row.id)) next = row.id;
      continue;
    }
    if (screen.retiredIds.has(row.id) || unavailable.has(row.id)) continue;
    const recent = row.createdAt > screen.tailTime;
    if (
      next &&
      (isNewSlice(row) || (isPerson(row) && (i > first || recent || live(row))))
    ) {
      const batch = before.get(next) ?? [];
      batch.push(row);
      before.set(next, batch);
    } else if (end >= 0 ? i > end : isNewSend(row, recent)) {
      appended.push(row);
    } else continue;
    budget--;
  }
  return { before, appended: appended.reverse() };
}

function draw(
  screen: DrawnScreen,
  rendered: readonly ChatMessage[],
  window: TranscriptWindow,
  rows: readonly TranscriptListRow[],
): readonly TranscriptListRow[] {
  if (screen.hasActivity) return drawActivity(screen, rows);
  return drawMessages(screen, rendered, window, rows);
}

function drawMessages(
  screen: DrawnScreen,
  rendered: readonly ChatMessage[],
  window: TranscriptWindow,
  rows: readonly TranscriptListRow[],
): readonly TranscriptListRow[] {
  const current = new Map(rendered.map((row) => [row.id, row]));
  const named =
    window.skeletonComplete && !window.invalidated
      ? skeletonOrdinalByRowId(window.skeleton)
      : null;
  const unavailable = new Set(window.unavailableRowIds);
  const { before, appended } = tailChanges(
    screen,
    named ? inListOrder(screen, rows) : rendered,
    window,
    unavailable,
  );
  const updated: TranscriptListRow[] = [];
  const streamed = new Set<string>();
  for (const row of screen.rows) {
    const { id, persistentMessageId } = row.model;
    const inserted = before.get(id);
    if (inserted) {
      updated.push(...asRows(inserted.reverse()));
      before.delete(id);
    }
    const latest = current.get(id);
    if (unavailable.has(id)) continue;
    if (
      !latest &&
      (persistentMessageId === null ||
        (named && replacementOrdinal(named, id) === undefined))
    )
      continue;
    if (
      latest &&
      (row.model.runState !== null ||
        latest.runState !== null ||
        persistentMessageId === null)
    ) {
      if (!streamed.has(id)) updated.push(...asRows([latest]));
      streamed.add(id);
    } else updated.push(row);
  }
  restoreRowStart(screen, updated);
  return [...updated, ...asRows(appended)];
}

// A live send or running reply gets a fresh model even while the screen
// is held. Its replacement can inherit the edge only under the same key.
function restoreRowStart(screen: DrawnScreen, updated: TranscriptListRow[]) {
  const saved = screen.rows[0];
  const first = updated.at(0);
  if (
    saved.heldStart &&
    first?.kind === "hydrated" &&
    first !== saved &&
    first.key === saved.key
  )
    updated[0] = { ...first, heldStart: saved.heldStart };
}

function asRows(
  rendered: readonly ChatMessage[],
): readonly TranscriptListRow[] {
  return transcriptListRows({
    window: null,
    rendered,
    oldHistory: null,
    splitLongTurns: true,
  });
}

function sameStream(screen: DrawnScreen, window: TranscriptWindow): boolean {
  return (
    screen.stream !== undefined &&
    screen.stream === window.screenStream &&
    screen.epoch === window.epoch &&
    screen.rowCount === window.rowCount &&
    !window.staleSpans.length
  );
}

function replacementRowCount(screen: DrawnScreen, height: number | undefined) {
  return Math.max(
    screen.visibleCount,
    // A single tall reply may now be a line. Allow for compact rows and
    // both partially visible edges before giving the list back to the reader.
    height ? Math.ceil(height / 32) + 3 : 0,
  );
}

function confirmedDemand(
  range: OrdinalRange | null,
  complete: boolean,
  window: TranscriptWindow,
) {
  return complete ||
    (range && range.toOrdinal <= window.skeletonStreamCoveredThrough)
    ? range
    : null;
}

// When the normal projection still draws the same run, leave its surrounding
// geometry and range reports alone. A new gap outside that run may be a
// formerly hidden turn which now contains a send to the reader.
function stillDrawn(
  screen: DrawnScreen,
  rows: readonly TranscriptListRow[],
  invalidated: boolean,
): boolean {
  if (screen.hasActivity) return false;
  let previous = 0;
  for (const row of rows) {
    // A steer can split the running reply after the last saved bubble.
    // Matching the saved rows must not expose a hole inside the live turn.
    if (
      previous > 0 &&
      invalidated &&
      screen.atEnd &&
      row.kind === "placeholder" &&
      !row.unavailable
    )
      return false;
    const held = screen.rows.at(previous);
    if (!held || row.kind !== "hydrated" || row.key !== held.key) continue;
    if (row.model !== held.model && row.model.content !== held.model.content)
      return false;
    previous++;
    if (previous === screen.rows.length && !screen.atEnd) return true;
  }
  return previous === screen.rows.length;
}

function alreadyDrawn(
  screen: DrawnScreen,
  rows: readonly TranscriptListRow[],
  window: TranscriptWindow,
  complete: boolean,
) {
  if (complete && sameStream(screen, window)) return true;
  if (!stillDrawn(screen, rows, window.invalidated)) return false;
  return (
    !complete ||
    screen.seats.every(
      (seat) => window.skeleton[seat.ordinal]?.rowId === seat.id,
    )
  );
}

function canHandBack(
  screen: DrawnScreen,
  reader: DrawnScreen,
  rows: readonly TranscriptListRow[],
) {
  return (
    screen !== reader &&
    screen.hasActivity &&
    rows.some((row) => row.key === reader.anchor && row.kind === "hydrated")
  );
}

/** The held picture never supplies a reader, action or hydration ordinal. */
export function heldPresentation({
  owner,
  identity,
  window,
  rows,
  rendered,
  height,
  movedReader,
}: {
  movedReader?: { token: object; key: string } | null;
  owner: object;
  identity: ChatTabPersistenceIdentity;
  window: TranscriptWindow | null;
  rows: readonly TranscriptListRow[];
  rendered: readonly ChatMessage[];
  height?: number;
}): HeldPresentation | null {
  if (!window?.rowCount) return null;
  const screen = screenFor(owner, identity);
  if (!screen || screen.foldEnd !== closedFoldEnd(rows)) return null;
  const complete = window.skeletonComplete && !window.invalidated;
  if (alreadyDrawn(screen, rows, window, complete)) return null;
  const count = replacementRowCount(screen, height);
  const reader =
    movedReader?.token === screen.token
      ? { ...screen, anchor: movedReader.key, atEnd: false }
      : screen;
  if (canHandBack(screen, reader, rows)) return null;
  const from = replacementStart(rows, reader, count);
  const to = Math.min(rows.length, from + count);
  const missing = rows
    .slice(from, to)
    .some((row) => row.kind === "placeholder" && !row.unavailable);
  if (complete && !missing) return null;
  // During a restream the suffix may still contain inherited positions.
  // Only a position confirmed by this stream is eligible for a read.
  const range = visibleOrdinalRange(rows, from, to);
  const demand = confirmedDemand(range, complete, window);
  const picture = draw(screen, rendered, window, rows);
  if (!picture.length) return null;
  return {
    token: screen.token,
    hasActivity: screen.hasActivity,
    viewportOnly: !screen.hasActivity || picture === screen.rows,
    rows: picture,
    demand,
    atEnd: screen.atEnd,
    atStart: screen.atStart,
  };
}
