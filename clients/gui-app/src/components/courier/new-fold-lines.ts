import { queryMountedChatRowRoot } from "@/components/chat/chat-find-highlighter";
import type { LegendListRef } from "@legendapp/list/react";
import type {
  OutsideFoldEdges,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

/** The rule that closes an open fold, with the space over it. */
export const OUTSIDE_FOLD_END_PX = 9;

/** Marks the element that holds a fold's divider and the space under it. */
export const FOLD_LINE_ATTRIBUTE = "data-outside-fold-line";

type Rows = ReadonlyArray<TranscriptListRow>;

/** The rows, by key, whose place an open fold's new line changes. */
export interface NewFoldLines {
  /** The line stands over them now. */
  readonly lined: ReadonlySet<string>;
  /** The line under them took the place of the rule they ended with. */
  readonly unruled: ReadonlySet<string>;
}

/** The lines of open folds that `rows` draws over or under rows of `before`. */
export function newFoldLines(before: Rows, rows: Rows): NewFoldLines {
  const keysWhere = (
    all: Rows,
    holds: (row: TranscriptListRow) => boolean,
  ): ReadonlySet<string> => new Set(all.filter(holds).map(({ key }) => key));
  const plain = keysWhere(
    before,
    (row) => (foldEdges(row)?.head ?? null) === null,
  );
  const ruled = keysWhere(before, (row) => foldEdges(row)?.end === true);
  return {
    lined: keysWhere(
      rows,
      (row) => foldEdges(row)?.head?.open === true && plain.has(row.key),
    ),
    unruled: keysWhere(
      rows,
      (row) => foldEdges(row)?.endsAtLine === true && ruled.has(row.key),
    ),
  };
}

/**
 * How much lower the new lines put what the reader had on the screen from the
 * row `anchorKey` names down.
 */
export function linesHeightFrom(input: {
  readonly anchorKey: string;
  /** Whether the line over that row itself counts. */
  readonly withAnchorLine: boolean;
  readonly lines: NewFoldLines;
  readonly rows: Rows;
  readonly list: LegendListRef | null;
}): number {
  const { anchorKey, withAnchorLine, rows } = input;
  const { lined, unruled } = input.lines;
  const scroller = input.list?.getScrollableNode();
  if (scroller === undefined || lined.size === 0) return 0;
  const lineOver = (key: string): number =>
    lined.has(key) && (withAnchorLine || key !== anchorKey)
      ? (queryMountedChatRowRoot(scroller, key)
          ?.querySelector(`[${FOLD_LINE_ATTRIBUTE}]`)
          ?.getBoundingClientRect().height ?? 0)
      : 0;
  return rows
    .slice(
      Math.max(
        rows.findIndex(({ key }) => key === anchorKey),
        0,
      ),
    )
    .map(
      ({ key }) => lineOver(key) - (unruled.has(key) ? OUTSIDE_FOLD_END_PX : 0),
    )
    .reduce((sum, height) => sum + height, 0);
}

function foldEdges(row: TranscriptListRow): OutsideFoldEdges | null {
  return row.kind === "hydrated" ? (row.outsideFold ?? null) : null;
}
