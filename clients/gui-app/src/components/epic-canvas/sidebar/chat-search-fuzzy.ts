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
