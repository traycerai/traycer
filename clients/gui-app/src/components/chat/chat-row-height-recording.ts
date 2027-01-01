import type { LegendListRef } from "@legendapp/list/react";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatTranscriptRowHeightMemory } from "./chat-transcript-row-height-memory";

/**
 * Remembers the height the list measured for one of its items. A placeholder
 * stands at the memory's own guess, so it is never recorded. `rowId` names the
 * row and the part is the list item: the placeholder that later stands in for
 * a long turn stands in for all of its items at once.
 */
export function recordRowHeight(
  memory: ChatTranscriptRowHeightMemory,
  item: TranscriptListRow | undefined,
  height: number,
): void {
  if (item?.kind !== "hydrated") return;
  memory.recordMeasuredHeight({
    rowId: item.model.id,
    partIndex: item.part?.index ?? 0,
    partCount: item.part?.count ?? 1,
    ordinal: item.ordinal,
    height,
  });
}

/**
 * Records the mounted rows again after a layout change cleared the memory.
 * The list may have reported their new heights just before the clear, and then
 * already holds them. Otherwise it reports each row that did change after this,
 * which replaces the height recorded here. An unmounted row's size belongs to
 * the old layout and stays forgotten.
 */
export function recordMountedRowHeights(
  memory: ChatTranscriptRowHeightMemory,
  list: LegendListRef,
  rows: readonly TranscriptListRow[],
): void {
  const state = list.getState();
  for (const row of rows) {
    const index = state.indexByKey(row.key);
    if (index === undefined) continue;
    const height = state.sizeAtIndex(index);
    if (height === undefined || !state.elementAtIndex(index)) continue;
    recordRowHeight(memory, row, height);
  }
}
