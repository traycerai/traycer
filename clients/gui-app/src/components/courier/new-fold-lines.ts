import { queryMountedChatRowRoot } from "@/components/chat/chat-find-highlighter";
import type { LegendListRef } from "@legendapp/list/react";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

/** Marks the element that holds a fold's divider and the space under it. */
export const FOLD_LINE_ATTRIBUTE = "data-outside-fold-line";

type Rows = ReadonlyArray<TranscriptListRow>;

/** The rows of `before` over which `rows` draws the line of an open fold. */
export function newlyLinedRows(before: Rows, rows: Rows): ReadonlySet<string> {
  if (before === rows) return new Set();
  const plain = new Set(
    before.filter((row) => foldHead(row) === null).map(({ key }) => key),
  );
  return new Set(
    rows
      .filter((row) => foldHead(row)?.open === true && plain.has(row.key))
      .map(({ key }) => key),
  );
}

/**
 * The height of the lines over the `lined` rows from the one `anchorKey` names
 * down: what the reader had on the screen there now lies this much lower.
 */
export function linesHeightFrom(input: {
  readonly anchorKey: string;
  readonly lined: ReadonlySet<string>;
  readonly rows: Rows;
  readonly list: LegendListRef | null;
}): number {
  const { anchorKey, lined, rows } = input;
  const scroller = input.list?.getScrollableNode();
  if (scroller === undefined || lined.size === 0) return 0;
  return rows
    .slice(
      Math.max(
        rows.findIndex(({ key }) => key === anchorKey),
        0,
      ),
    )
    .filter(({ key }) => lined.has(key))
    .map(
      ({ key }) =>
        queryMountedChatRowRoot(scroller, key)
          ?.querySelector(`[${FOLD_LINE_ATTRIBUTE}]`)
          ?.getBoundingClientRect().height ?? 0,
    )
    .reduce((sum, height) => sum + height, 0);
}

function foldHead(row: TranscriptListRow) {
  return row.kind === "hydrated" ? (row.outsideFold?.head ?? null) : null;
}
