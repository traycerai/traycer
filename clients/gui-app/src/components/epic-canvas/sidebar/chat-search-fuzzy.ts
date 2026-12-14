/**
 * Fuzzy title matching for the Epic sidebar's agent (chat) panel search, and
 * for the titles the task panel's Bots search matches.
 *
 * Deliberately UNLIKE artifact search, which is a host RPC that greps the
 * on-disk artifact mirror and returns ranked hits with content snippets. An
 * agent's searchable text is its title and nothing else - the sidebar already
 * holds every title it renders - so this is a local Fuse pass with no request,
 * no loading state, and no way to fail.
 *
 * The output is a visible-id SET, not a result list: matches feed the same
 * `SidebarFilterVisibilityContext` the interface/ownership filters use, so the
 * tree itself narrows and every row keeps its live chrome (progress icon,
 * notification indicators, archive/share menus, drag-drop). See
 * `epic-sidebar-filter.ts` for that plumbing.
 *
 * Lives apart from `epic-sidebar-chat-search.tsx` so the component file keeps
 * exporting only components (Fast Refresh).
 */
import Fuse, { type IFuseOptions } from "fuse.js";

import type { TreeNode } from "@/stores/epics/open-epic/types";
import { collectWithAncestors } from "@/components/epic-canvas/sidebar/epic-sidebar-filter";
import { displayTitle } from "@/lib/display-title";
import { isEpicNodeKind } from "@/lib/artifacts/node-display";

/** A row the title search reads: its id and the title it renders. */
export interface ChatSearchRow {
  readonly id: string;
  readonly title: string;
}

/**
 * Tuned for short, human-written agent titles rather than prose:
 * `ignoreLocation` so a match late in a long title scores like an early one,
 * and a threshold loose enough to survive a typo without matching everything.
 */
const CHAT_SEARCH_FUSE_OPTIONS: IFuseOptions<ChatSearchRow> = {
  includeScore: false,
  ignoreLocation: true,
  threshold: 0.4,
  minMatchCharLength: 1,
  keys: [{ name: "title", weight: 1 }],
};

/** The title text a row is searched by - the same string the row renders. */
export function chatSearchTitle(node: {
  readonly title: string;
  readonly type: string;
}): string {
  // A node whose type the display map does not know still has to answer with
  // SOMETHING searchable, and its raw title is the honest answer - falling back
  // to a kind label would invent text the row never renders.
  return isEpicNodeKind(node.type)
    ? displayTitle(node.title, node.type)
    : node.title;
}

/** `rows` whose title matches `query`, best first; all of them for no query. */
export function matchChatSearchRows(
  rows: ReadonlyArray<ChatSearchRow>,
  query: string,
): ReadonlyArray<ChatSearchRow> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return rows;
  return new Fuse(rows, CHAT_SEARCH_FUSE_OPTIONS)
    .search(trimmed)
    .map((result) => result.item);
}

/** The longest pattern Fuse matches in one piece; a longer one is split. */
const FUSE_SINGLE_CHUNK = 32;

/**
 * The most errors a title may hold and still match a pattern of `length`
 * characters: Fuse scores a match by `errors / length` against the threshold.
 */
function allowedErrors(length: number): number {
  const threshold = CHAT_SEARCH_FUSE_OPTIONS.threshold ?? 0;
  let errors = 0;
  while (errors < length && (errors + 1) / length <= threshold) errors += 1;
  return errors;
}

/**
 * Whether every title matching `next` also matches `previous`, both as Fuse
 * reads them. A pattern's prefix fits a title with no more errors than the
 * pattern does, so a title matching `next` matches `previous` while both
 * allow the same number of errors; a longer pattern that allows one more
 * can match a title the shorter one missed.
 */
function narrows(previous: string, next: string): boolean {
  return (
    next.startsWith(previous) &&
    next.length <= FUSE_SINGLE_CHUNK &&
    allowedErrors(previous.length) === allowedErrors(next.length)
  );
}

/**
 * {@link matchChatSearchRows} over fixed `rows`, for a box that is typed in:
 * the rows are indexed once, and a query that extends the last one is
 * searched among the last one's matches where no other row can match it. A
 * title's score does not depend on the other rows, and ties keep row order,
 * so the answer is the one a search of every row gives.
 */
export function chatSearchMatcher(
  rows: ReadonlyArray<ChatSearchRow>,
): (query: string) => ReadonlyArray<ChatSearchRow> {
  let everyRow: Fuse<ChatSearchRow> | null = null;
  /** The last search: its pattern, and the indexes of its matches in row order. */
  let last: {
    readonly pattern: string;
    readonly matched: ReadonlyArray<number>;
  } | null = null;
  return (query) => {
    const trimmed = query.trim();
    if (trimmed.length === 0) return rows;
    // The pattern as Fuse compares it: case-insensitive, diacritics kept.
    const pattern = trimmed.toLowerCase();
    const within =
      last !== null && narrows(last.pattern, pattern) ? last.matched : null;
    const results =
      within === null
        ? (everyRow ??= new Fuse(rows, CHAT_SEARCH_FUSE_OPTIONS)).search(
            trimmed,
          )
        : new Fuse(
            within.map((index) => rows[index]),
            CHAT_SEARCH_FUSE_OPTIONS,
          ).search(trimmed);
    const matched = results.map((result) =>
      within === null ? result.refIndex : within[result.refIndex],
    );
    last = { pattern, matched: matched.toSorted((a, b) => a - b) };
    return matched.map((index) => rows[index]);
  };
}

/**
 * Ancestor-expand a combined match set so a nested match stays reachable under
 * parents that did not themselves match. Call this ONCE, after every narrowing
 * has been intersected.
 */
export function expandMatchesToVisibleIds(
  matchIds: ReadonlySet<string> | null,
  nodeById: Readonly<Record<string, TreeNode>>,
): ReadonlySet<string> | null {
  if (matchIds === null) return null;
  return collectWithAncestors([...matchIds], nodeById);
}
