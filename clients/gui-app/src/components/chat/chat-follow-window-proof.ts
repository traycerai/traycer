import {
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";

import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

type IndexedRowOmission = (entry: RowSkeletonEntry) => boolean;

interface FollowWindowRow {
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

/** Whether the host's live copy of the row is current, not carried over a snapshot. */
export function currentLiveRow(
  window: TranscriptWindow,
  rowId: string,
): boolean {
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

function indexedTailIsAccountedFor(
  window: TranscriptWindow,
  hidesIndexedRow: IndexedRowOmission | undefined,
): boolean {
  if (window.rowCount === 0) return true;
  const ordinal = window.rowCount - 1;
  const entry = window.skeleton[ordinal];
  return (
    entry !== undefined &&
    !window.untrackedRetainedSiblingRows.has(entry.rowId) &&
    (hidesIndexedRow?.(entry) === true ||
      freshSpanNamesRow(window, ordinal, entry.rowId) ||
      hasCurrentUnavailableDeclaration(window, ordinal, entry.rowId))
  );
}

function windowCanProveTail(
  window: TranscriptWindow,
  currentWindow: TranscriptWindow,
  hidesIndexedRow: IndexedRowOmission | undefined,
): boolean {
  return (
    window === currentWindow &&
    !window.invalidated &&
    window.carriedSkeleton.length === 0 &&
    window.skeletonComplete &&
    window.skeletonStreamCoveredThrough >= window.rowCount &&
    indexedTailIsAccountedFor(window, hidesIndexedRow)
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
    readonly hidesIndexedRow?: IndexedRowOmission | undefined;
  },
): boolean {
  return (
    windowCanProveTail(window, currentWindow, row.hidesIndexedRow) &&
    window.skeleton[row.ordinal]?.rowId === row.key &&
    hasCurrentUnavailableDeclaration(window, row.ordinal, row.key)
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
  if (!windowCanProveTail(window, currentWindow, row.hidesIndexedRow))
    return false;
  if (row.ordinal === null) {
    return currentLiveRow(window, row.model.id);
  }
  const ordinal = row.ordinal;
  const entry = window.skeleton[ordinal];
  if (
    !entry ||
    !(row.key === entry.rowId || row.key.startsWith(`${entry.rowId}#`))
  )
    return false;
  return freshSpanNamesRow(window, ordinal, entry.rowId);
}
