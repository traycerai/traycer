import {
  activityLineForRow,
  activitySourceId,
} from "@/components/courier/outside-fold-open";
import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import type {
  ActivityItem,
  ActivitySource,
} from "@/components/courier/outside-activity";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import {
  indexedActivity,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";

import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

type IndexedRowOmission = (entry: RowSkeletonEntry) => boolean;

export type FollowActivity = Pick<
  FoldedOutsideRows,
  "targets" | "lines" | "pieces"
>;

interface FollowWindowRow {
  readonly activity?: ActivityItem;
  readonly activityPieceOf?: string;
  readonly folded?: FollowActivity | undefined;
  readonly key: string;
  readonly ordinal: number | null;
  readonly model: { readonly id: string };
  readonly hidesIndexedRow?: IndexedRowOmission | undefined;
}

function liveMessageOwnsRow(message: OpenMessage, rowId: string): boolean {
  return message.role === "assistant"
    ? assistantRowId(assistantTurnKey(message)) === rowId
    : message.messageId === rowId;
}

function currentLiveRow(window: TranscriptWindow, rowId: string): boolean {
  let found = false;
  for (const message of window.liveMessages) {
    if (!liveMessageOwnsRow(message, rowId)) continue;
    if (window.snapshotProvisionalMessageIds.includes(message.messageId))
      return false;
    found = true;
  }
  return found;
}

export function freshSpanNamesRow(
  window: TranscriptWindow,
  ordinal: number,
  rowId: string,
): boolean {
  if (
    window.passiveFollowBodyFences.get(ordinal) === rowId ||
    window.untrackedRetainedSiblingRows.has(rowId)
  )
    return false;
  let low = 0;
  let high = window.spans.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const span = window.spans[middle];
    if (ordinal < span.fromOrdinal) high = middle - 1;
    else if (ordinal >= span.fromOrdinal + span.rowIds.length) low = middle + 1;
    else {
      return (
        span.rowIds[ordinal - span.fromOrdinal] === rowId &&
        (!rowId.startsWith("setup-card:") ||
          span.setupEventIdsByRow?.has(rowId) === true)
      );
    }
  }
  return false;
}

export function hasCurrentUnavailableDeclaration(
  window: TranscriptWindow,
  ordinal: number,
  rowId: string,
): boolean {
  return (
    !window.untrackedRetainedSiblingRows.has(rowId) &&
    window.unavailableRowProofWithheld.get(ordinal) !== rowId &&
    window.unavailableRowOrdinals.some(
      (unavailable, index) =>
        unavailable === ordinal && window.unavailableRowIds[index] === rowId,
    )
  );
}

function currentActivitySource(
  window: TranscriptWindow,
  source: ActivitySource,
): boolean {
  const id = activitySourceId(source);
  if (source.ordinal === null) return currentLiveRow(window, id);
  const entry = window.skeleton[source.ordinal];
  if (entry?.rowId !== id) return false;
  if (source.kind === "hydrated")
    return freshSpanNamesRow(window, source.ordinal, id);
  return (
    source.provenance === "index" &&
    source.entry === entry &&
    currentIndexedActivity(window, source.ordinal, entry)
  );
}

function currentIndexedActivity(
  window: TranscriptWindow,
  ordinal: number,
  entry: RowSkeletonEntry,
): boolean {
  return (
    indexedActivity(entry) &&
    !window.untrackedRetainedSiblingRows.has(entry.rowId) &&
    window.passiveFollowBodyFences.get(ordinal) !== entry.rowId
  );
}

// Closed arrivals and work can be drawn from the index. Mixed rows and
// records from an older host still require their freshly served bodies.
export function currentFoldedOrdinal(
  window: TranscriptWindow,
  ordinal: number,
  folded: FollowActivity | undefined,
): boolean {
  const entry = window.skeleton[ordinal];
  if (
    !entry ||
    !folded?.targets.size ||
    window.invalidated ||
    !window.skeletonComplete ||
    window.skeletonStreamCoveredThrough < window.rowCount ||
    window.carriedSkeleton.length
  )
    return false;
  const line = activityLineForRow(folded.targets, entry.rowId, undefined);
  return (
    line !== undefined &&
    folded.lines.has(line) &&
    (currentIndexedActivity(window, ordinal, entry) ||
      freshSpanNamesRow(window, ordinal, entry.rowId))
  );
}

function indexedTailIsAccountedFor(
  window: TranscriptWindow,
  hidesIndexedRow: IndexedRowOmission | undefined,
  folded: FollowActivity | undefined,
): boolean {
  if (window.rowCount === 0) return true;
  const ordinal = window.rowCount - 1;
  const entry = window.skeleton[ordinal];
  return (
    entry !== undefined &&
    !window.untrackedRetainedSiblingRows.has(entry.rowId) &&
    (hidesIndexedRow?.(entry) === true ||
      currentFoldedOrdinal(window, ordinal, folded) ||
      freshSpanNamesRow(window, ordinal, entry.rowId) ||
      hasCurrentUnavailableDeclaration(window, ordinal, entry.rowId))
  );
}

function windowCanProveTail(
  window: TranscriptWindow,
  currentWindow: TranscriptWindow,
  hidesIndexedRow: IndexedRowOmission | undefined,
  folded: FollowActivity | undefined,
): boolean {
  return (
    window === currentWindow &&
    !window.invalidated &&
    window.carriedSkeleton.length === 0 &&
    window.skeletonComplete &&
    window.skeletonStreamCoveredThrough >= window.rowCount &&
    indexedTailIsAccountedFor(window, hidesIndexedRow, folded)
  );
}

/** A view's decision to omit a row is authoritative only for its fresh body. */
export function currentFollowOmittedOrdinals(
  window: TranscriptWindow | null,
  withheldRowIds: ReadonlySet<string> | undefined,
): ReadonlySet<number> | undefined {
  if (window === null || !withheldRowIds?.size) return undefined;
  const indexed = skeletonOrdinalByRowId(window.skeleton);
  const omitted = new Set<number>();
  for (const rowId of withheldRowIds) {
    const ordinal = indexed.get(rowId);
    if (ordinal !== undefined && freshSpanNamesRow(window, ordinal, rowId))
      omitted.add(ordinal);
  }
  return omitted.size > 0 ? omitted : undefined;
}

/** Missing rendered ordinals need proof from the view or an indexed body. */
export function currentFollowIndexGapCanBeOmitted(
  window: TranscriptWindow,
  ordinal: number,
  hidesIndexedRow: IndexedRowOmission | undefined,
  requestBody: (ordinal: number) => void,
): boolean {
  if (window.invalidated || !window.skeletonComplete) return false;
  const entry = window.skeleton[ordinal];
  if (
    entry === undefined ||
    window.untrackedRetainedSiblingRows.has(entry.rowId)
  )
    return false;
  if (hidesIndexedRow?.(entry) === true) return true;
  requestBody(ordinal);
  return false;
}

/** A host-declared absence belongs to its current indexed ordinal and row. */
export function currentWindowCanProveUnavailable(
  window: TranscriptWindow,
  currentWindow: TranscriptWindow,
  row: {
    readonly key: string;
    readonly ordinal: number;
    readonly folded?: FollowActivity | undefined;
    readonly hidesIndexedRow?: IndexedRowOmission | undefined;
  },
): boolean {
  return (
    windowCanProveTail(
      window,
      currentWindow,
      row.hidesIndexedRow,
      row.folded,
    ) &&
    window.skeleton[row.ordinal]?.rowId === row.key &&
    hasCurrentUnavailableDeclaration(window, row.ordinal, row.key)
  );
}

function isProjectedPiece(row: FollowWindowRow, sourceKey: string): boolean {
  return (
    row.folded?.pieces
      .get(sourceKey)
      ?.some(
        (piece) =>
          piece.key === row.key &&
          piece.ordinal === row.ordinal &&
          activitySourceId(piece) === row.model.id,
      ) === true
  );
}

/** A retained body or an old stream cannot prove the current tail. */
export function currentWindowCanProveRow(
  window: TranscriptWindow,
  currentWindow: TranscriptWindow,
  row: FollowWindowRow,
): boolean {
  // Final contiguous coverage proves the skeleton. The revision counter can
  // still be waiting for its first concrete value after a bootstrap.
  if (
    !windowCanProveTail(window, currentWindow, row.hidesIndexedRow, row.folded)
  )
    return false;
  if (row.activity && row.activity.content.kind !== "thread") {
    const { line } = row.activity;
    return (
      row.folded?.lines.get(line.id) === line &&
      line.conversations.every((group) =>
        group.parts.every((part) => currentActivitySource(window, part.row)),
      )
    );
  }
  if (
    row.activityPieceOf !== undefined &&
    !isProjectedPiece(row, row.activityPieceOf)
  )
    return false;
  if (row.ordinal === null) {
    return currentLiveRow(window, row.model.id);
  }
  const ordinal = row.ordinal;
  const entry = window.skeleton[ordinal];
  if (
    !entry ||
    (row.activityPieceOf !== undefined
      ? row.model.id !== entry.rowId
      : row.key !== entry.rowId && !row.key.startsWith(`${entry.rowId}#`))
  )
    return false;
  return freshSpanNamesRow(window, ordinal, entry.rowId);
}

/**
 * The last row the view does not hide, or `-1`. A hidden row after it may have
 * no body to load, so no read can prove it. A row the index has yet to name
 * counts as drawn.
 */
export function restoreDestinationOrdinal(
  window: TranscriptWindow,
  hidesIndexedRow: ((entry: RowSkeletonEntry) => boolean) | undefined,
): number {
  for (let ordinal = window.rowCount - 1; ordinal >= 0; ordinal -= 1) {
    const entry = window.skeleton[ordinal];
    if (entry === undefined || hidesIndexedRow?.(entry) !== true)
      return ordinal;
  }
  return -1;
}

/** A destination body or an exact current absence must account for the tail. */
export function currentRestoreDestination(
  window: TranscriptWindow,
  rows: readonly TranscriptListRow[],
  folded: FollowActivity,
  hidesIndexedRow: ((entry: RowSkeletonEntry) => boolean) | undefined,
): boolean {
  const ordinal = restoreDestinationOrdinal(window, hidesIndexedRow);
  const entry = window.skeleton[ordinal];
  if (entry === undefined) return false;
  const row = {
    key: entry.rowId,
    ordinal,
    model: { id: entry.rowId },
    folded,
    hidesIndexedRow,
  };
  if (
    !currentFoldedOrdinal(window, ordinal, folded) &&
    !currentWindowCanProveRow(window, window, row) &&
    !currentWindowCanProveUnavailable(window, window, row)
  )
    return false;
  const displayed = rows.at(-1);
  if (displayed === undefined) return false;
  if (displayed.kind === "hydrated")
    return currentWindowCanProveRow(window, window, {
      ...displayed,
      folded,
      hidesIndexedRow,
    });
  if (displayed.kind === "placeholder" && displayed.provenance === "index")
    return currentWindowCanProveUnavailable(window, window, {
      ...displayed,
      folded,
      hidesIndexedRow,
    });
  return false;
}
