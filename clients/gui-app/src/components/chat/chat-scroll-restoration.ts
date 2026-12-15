import { createContext } from "react";
import type { OpenViewPage } from "@traycer/protocol/host/open-view";
import type { AppLogFields } from "@/lib/logger";
import {
  saveChatTabState,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export interface OpeningChatPosition {
  readonly ordinal: number;
  readonly offset: number;
  readonly follow: boolean;
  readonly preserveSaved?: boolean;
  readonly onPaintWhen?:
    | ((target: () => HTMLElement | null) => () => void)
    | undefined;
  readonly registerPaintDiagnostic?:
    | ((diagnose: () => AppLogFields) => () => void)
    | undefined;
}

export const OpeningChatPositionContext =
  createContext<OpeningChatPosition | null>(null);

type PreviewRow = Extract<
  OpenViewPage["content"],
  { kind: "chat" }
>["rows"][number];

function openingLocatorOf(
  locator: PreviewRow["locator"],
): SavedChatTabScrollState["openingLocator"] {
  switch (locator?.kind) {
    case "block":
      return { kind: "block", blockId: locator.id };
    case "event":
      return { kind: "event", eventId: locator.id };
    case "message":
      return { kind: "message", messageId: locator.id };
    default:
      return undefined;
  }
}

/** Keep the exact row for this peer and a portable locator for a new peer. */
export function saveOpeningChatPosition(
  identity: ChatTabPersistenceIdentity,
  row: PreviewRow,
  position: {
    readonly follow: boolean;
    readonly offset: number;
    readonly hostId: string | null;
    readonly generation: string;
  },
): void {
  const { follow, offset, hostId, generation } = position;
  const openingLocator = follow ? undefined : openingLocatorOf(row.locator);
  saveChatTabState({
    identity,
    mode: follow ? "following-end" : "free-scrolling",
    anchorMessageId: follow ? null : row.rowId,
    anchorRowKey: follow ? null : row.rowId,
    anchorIndex: null,
    offset: follow ? 0 : offset,
    ...(openingLocator === undefined ? {} : { openingLocator }),
    ...(follow
      ? {}
      : {
          openingOccurrence: {
            hostId,
            target: {
              kind: "occurrence",
              generation,
              orderKey: row.orderKey,
              rowId: row.rowId,
            },
          },
        }),
  });
}

/** A saved split and its paragraph location are richer than a source
 * ordinal. Retain them only when that same ordinal still owns the row. */
export function savedOpeningRow(
  position: OpeningChatPosition,
  rows: readonly TranscriptListRow[],
  saved: SavedChatTabScrollState | null,
): boolean {
  if (!position.preserveSaved || saved?.mode !== "free-scrolling") return false;
  return rows.some(
    (row) =>
      row.kind === "hydrated" &&
      row.ordinal === position.ordinal &&
      (row.key === saved.anchorMessageId ||
        row.model.id === saved.anchorRowKey),
  );
}

/** The source resolved an occurrence against the installed skeleton. Resolve
 * that ordinal in the projected list, which may split or fold rows. */
export function openingChatPosition(
  position: OpeningChatPosition,
  rows: readonly TranscriptListRow[],
): SavedChatTabScrollState | null {
  if (position.follow)
    return {
      mode: "following-end",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    };
  const anchorIndex = rows.findIndex(
    (row) => row.ordinal === position.ordinal && row.kind === "hydrated",
  );
  if (anchorIndex < 0) return null;
  const row = rows[anchorIndex];
  return {
    mode: "free-scrolling",
    anchorIndex,
    anchorMessageId: row.key,
    anchorRowKey: row.key,
    offset: position.offset,
  };
}

/**
 * True when the settled transcript window covers `ordinal` in a hydrated span
 * yet the active row projection (such as Courier or a closed old-history fold)
 * omitted that ordinal from `rows`. Waiting for `row.ordinal === ordinal` can
 * never succeed in that state.
 */
export function isOpeningOrdinalProjectedOut(
  ordinal: number,
  rows: readonly TranscriptListRow[],
  window: TranscriptWindow | null,
): boolean {
  if (
    window === null ||
    !window.skeletonComplete ||
    window.invalidated ||
    window.carriedSkeleton.length > 0 ||
    ordinal < 0 ||
    ordinal >= window.rowCount ||
    window.unavailableRowOrdinals.includes(ordinal)
  ) {
    return false;
  }
  const covered = window.spans.some(
    (span) =>
      ordinal >= span.fromOrdinal &&
      ordinal < span.fromOrdinal + span.rowIds.length,
  );
  if (!covered) return false;
  return !rows.some((row) => row.ordinal === ordinal);
}

/**
 * Restoration-only scroll math for the chat timeline. Bottom-follow itself is
 * owned entirely by `@legendapp/list`'s strict `isAtEnd` (1px library
 * epsilon); the app has no scroll-mode machinery of its own. This module
 * covers only what restoring an exact saved reading position still needs:
 * reading the library's strict edge signal, and capturing the exact
 * row-plus-pixel-offset coordinate to persist.
 */

export interface ChatTimelineEndState {
  readonly isAtEnd?: boolean;
  readonly isNearEnd?: boolean;
}

/**
 * Only the strict live edge grants follow ownership. `isNearEnd` remains
 * available to callers as presentation/proximity data, but it must never
 * re-attach a reader who deliberately stopped short of the tail.
 */
export function resolveChatTimelineIsAtEnd(
  state: ChatTimelineEndState | undefined,
): boolean | undefined {
  return state?.isAtEnd;
}

/**
 * How many px below (or, negative, above) the viewport top `index`'s row
 * currently sits - the exact `viewOffset` that would restore this same pixel
 * position via LegendList's `initialScrollIndex` / `scrollToIndex` with
 * `viewPosition: 0`. `undefined`/`null` (no list, no resolvable index, or an
 * unmeasured row) falls back to `0` (the row's own top), matching
 * `restoreChatTabState`'s stale-anchor fallback.
 *
 * LegendList's restore math is `scroll = positionAtIndex - viewOffset +
 * topOffsetAdjustment` (`getTopOffsetAdjustment`: header + style padding +
 * align-at-end pad). `positionAtIndex` is content-relative (excludes that
 * top pad), while DOM `scroll` includes it - so the viewOffset that
 * round-trips exact pixels is `(position + topOffsetAdjustment) - scroll`,
 * not bare `position - scroll`.
 */
export interface ChatFreeScrollingMeasurementSource {
  readonly getState: () => {
    readonly positionAtIndex: (index: number) => number | undefined;
    readonly scroll: number;
    /**
     * LegendList top pad before row 0 (`headerSize` + `stylePaddingTop` +
     * `alignItemsAtEndPadding`). Same value restore adds via
     * `getTopOffsetAdjustment`. Omit or `0` when unknown; production save
     * passes the live measured value.
     */
    readonly topOffsetAdjustment?: number;
  };
}

export function captureChatFreeScrollingOffset(
  list: ChatFreeScrollingMeasurementSource | null,
  index: number | undefined,
): number {
  if (list === null || index === undefined) return 0;
  const state = list.getState();
  const position = state.positionAtIndex(index);
  if (typeof position !== "number" || !Number.isFinite(position)) return 0;
  const topOffset =
    typeof state.topOffsetAdjustment === "number" &&
    Number.isFinite(state.topOffsetAdjustment)
      ? state.topOffsetAdjustment
      : 0;
  return position + topOffset - state.scroll;
}
