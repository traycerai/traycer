import type { LegendListRef, LegendListState } from "@legendapp/list/react";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  renderedImagesHaveSize,
  renderedRowStamp,
} from "./chat-rendered-tail-proof";

export interface ClosedLayout {
  inset: number;
  adjustment: number;
  items: readonly TranscriptListRow[];
}

// A page can rebuild the projection while the ledger still owns the same
// messages. Keep only weak references to the records that actually drew.
export interface ReadingRow {
  key: string;
  ordinal: number;
  top: number;
  height: number;
  record: WeakRef<object>;
  context: WeakRef<object> | null;
}

function readingRow(
  window: TranscriptWindow,
  item: TranscriptListRow,
  top: number,
  height: number,
): ReadingRow | null {
  if (
    item.kind !== "hydrated" ||
    item.ordinal === null ||
    item.activity ||
    item.heldStart ||
    item.part
  )
    return null;
  const { model, ordinal, key } = item;
  const id = model.persistentMessageId;
  if (
    !id ||
    model.turnMessageIds ||
    model.splitTurnRowIds ||
    model.role === "system"
  )
    return null;
  const owner = rowOwner(window, key, ordinal, id);
  return owner && { key, ordinal, top, height, ...owner };
}

function rowOwner(
  window: TranscriptWindow,
  key: string,
  ordinal: number,
  id: string,
) {
  const record = window.records.messages.get(id)?.record;
  if (!record || window.skeleton[ordinal]?.rowId !== key) return null;
  // Only single-message rows. As in hydratedRowContext, the last fresh
  // span that has context for this key wins. Carried spans are excluded.
  const owners = window.spans.filter(
    (s) => s.rowIds[ordinal - s.fromOrdinal] === key,
  );
  if (
    owners.length !== 1 ||
    owners[0].eventIds.length ||
    !owners[0].messageIds.includes(id)
  )
    return null;
  const context = window.spans.findLast((s) => Object.hasOwn(s.rowContext, key))
    ?.rowContext[key];
  return {
    record: new WeakRef(record),
    context: context ? new WeakRef(context) : null,
  };
}

function visibleRows(state: LegendListState, origin: number, height: number) {
  const rows: { index: number; top: number; height: number }[] = [];
  // Bound work on very large buffered lists. Never truncate a proof.
  if (state.endBuffered - state.startBuffered >= 128) return null;
  for (let i = state.startBuffered; i <= state.endBuffered; i++) {
    const position = state.positionAtIndex(i);
    if (position === undefined || !Number.isFinite(position)) return null;
    const top = position - origin;
    if (top >= height) break;
    // Newly buffered items above the viewport may not yet have a size.
    if (top < 0 && (state.positionAtIndex(i + 1) ?? Infinity) <= origin)
      continue;
    const size = state.sizeAtIndex(i);
    if (size === undefined || !Number.isFinite(size) || size <= 0) return null;
    rows.push({ index: i, top, height: size });
  }
  const first = rows.at(0);
  const last = rows.at(-1);
  if (!first || !last || first.top > 0 || last.top + last.height < height)
    return null;
  return rows;
}

// LegendList can still own an earlier wrapper for the very same model.
function currentRow(
  state: LegendListState,
  index: number,
  item: TranscriptListRow,
) {
  const current: unknown = state.data[index];
  return (
    item.kind === "hydrated" &&
    state.keyAtIndex(index) === item.key &&
    state.indexByKey(item.key) === index &&
    typeof current === "object" &&
    current !== null &&
    "model" in current &&
    current.model === item.model
  );
}

function drawnAt(
  element: unknown,
  viewport: DOMRect,
  row: ReadingRow,
  item: TranscriptListRow,
) {
  if (!(element instanceof HTMLElement) || item.kind !== "hydrated")
    return false;
  const drawn = element.querySelector("[data-row-key]");
  if (
    drawn?.getAttribute("data-row-key") !== row.key ||
    drawn.getAttribute("data-follow-stamp") !== renderedRowStamp(item.model)
  )
    return false;
  const box = element.getBoundingClientRect();
  return (
    Math.abs(box.top - viewport.top - row.top) <= 1 &&
    Math.abs(box.height - row.height) <= 1 &&
    renderedImagesHaveSize(element)
  );
}

function showsPlaceholder(node: Element, viewport: DOMRect) {
  for (const placeholder of node.querySelectorAll(
    '[data-testid="chat-transcript-placeholder-row"]',
  )) {
    const box = placeholder.getBoundingClientRect();
    if (box.bottom > viewport.top && box.top < viewport.bottom) return true;
  }
  return false;
}

// Only at a final close and a fresh reopen. A page can move the scroller
// before React moves its children. At close read the list's coordinates.
// At reopen require the same coordinates AND the rows actually drawn there.
export function closedReadingRows(
  window: TranscriptWindow,
  list: LegendListRef,
  { items, adjustment }: ClosedLayout,
  reopening: boolean,
) {
  if (
    !window.focused ||
    window.liveMessages.length ||
    window.liveEvents.length ||
    window.staleSpans.length
  )
    return null;
  const node = list.getScrollableNode();
  if (!node) return null;
  const viewport = node.getBoundingClientRect();
  if (reopening && showsPlaceholder(node, viewport)) return null;
  const state = list.getState();
  if (state.startBuffered < 0) return null;
  const rows = visibleRows(state, node.scrollTop - adjustment, viewport.height);
  if (!rows) return null;
  const result: ReadingRow[] = [];
  for (const { index, top, height } of rows) {
    const item = items.at(index);
    if (!item || !currentRow(state, index, item)) return null;
    const row = readingRow(window, item, top, height);
    if (!row) return null;
    if (reopening && !drawnAt(state.elementAtIndex(index), viewport, row, item))
      return null;
    result.push(row);
  }
  return result;
}

export function sameReadingRows(
  before: readonly ReadingRow[],
  now: readonly ReadingRow[],
) {
  return (
    before.length === now.length &&
    before.every((a, i) => {
      const b = now[i];
      const record = a.record.deref();
      return (
        record !== undefined &&
        record === b.record.deref() &&
        (a.context === null
          ? b.context === null
          : a.context.deref() !== undefined &&
            a.context.deref() === b.context?.deref()) &&
        a.key === b.key &&
        a.ordinal === b.ordinal &&
        Math.abs(a.top - b.top) <= 1 &&
        a.height === b.height
      );
    })
  );
}
