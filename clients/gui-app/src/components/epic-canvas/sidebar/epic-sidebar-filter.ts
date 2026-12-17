/**
 * Tree-wide filter plumbing shared by the chat and artifact sidebar panels.
 *
 * A filter is applied as a precomputed *visible-id set*. The panel body
 * computes the set once (matches plus their ancestors, so a deep match stays
 * reachable), draws its roots and every row's children through it
 * (`applyVisibleFilter`, `filterPanelChildIds`), and publishes it through
 * {@link SidebarFilterVisibilityContext} for the rows that read it.
 *
 * A `null` value means "no active filter" - render everything.
 */
import { createContext, use } from "react";
import type { TreeNode } from "@/stores/epics/open-epic/types";
import {
  sortNodeIdsWithClock,
  type NodeComparator,
  type NodeSortClock,
} from "@/lib/epic-sort";

type PanelTreeFilter = (type: string | null | undefined) => boolean;

export const SidebarFilterVisibilityContext =
  createContext<ReadonlySet<string> | null>(null);

export function useSidebarVisibleIds(): ReadonlySet<string> | null {
  return use(SidebarFilterVisibilityContext);
}

/**
 * Restrict a list of ids to the active visible set, or pass it through
 * unchanged when no filter is active (`visibleIds === null`). Identity is
 * preserved in the pass-through case so memoized callers don't churn.
 */
export function applyVisibleFilter(
  ids: readonly string[],
  visibleIds: ReadonlySet<string> | null,
): readonly string[] {
  return visibleIds === null ? ids : ids.filter((id) => visibleIds.has(id));
}

/**
 * Union the always-expanded ancestor set with the filter's visible ids so a
 * filtered subtree opens to reveal its matches. Returns the ancestor set
 * unchanged (same identity) when no filter is active.
 */
export function mergeForcedExpanded(
  ancestorIds: ReadonlySet<string>,
  visibleIds: ReadonlySet<string> | null,
): ReadonlySet<string> {
  if (visibleIds === null) return ancestorIds;
  const merged = new Set(ancestorIds);
  for (const id of visibleIds) merged.add(id);
  return merged;
}

/** What a panel draws its rows' children by. */
interface PanelChildFilter {
  readonly treeFilter: PanelTreeFilter;
  /** The panel's combined visibility; `null` when nothing narrows the tree. */
  readonly visibleIds: ReadonlySet<string> | null;
  readonly comparator: NodeComparator | null;
  readonly clock: NodeSortClock | null;
}

/**
 * The children of one panel row that the panel draws, in its order: those
 * the tree holds whose kind it draws and that its visibility keeps, sorted by
 * its comparator and clock.
 */
export function filterPanelChildIds(
  childIds: readonly string[],
  nodeById: Readonly<Record<string, TreeNode>>,
  { treeFilter, visibleIds, comparator, clock }: PanelChildFilter,
): readonly string[] {
  // Same identity out as in, so a childless row - the common case, and
  // every leaf - is shallow-equal to its previous answer by reference.
  if (childIds.length === 0) return childIds;
  const filtered = childIds.filter((childId) => {
    if (!Object.hasOwn(nodeById, childId)) return false;
    if (!treeFilter(nodeById[childId].type)) return false;
    if (visibleIds !== null && !visibleIds.has(childId)) return false;
    return true;
  });
  // `childIds` arrive in projector (default) order; re-sort only when the
  // panel has a non-default mode (`comparator !== null`) or the clock
  // corrects one of these siblings' stamps.
  //
  // A recency comparator reads `updatedAt`, so under one a stamp CAN
  // legitimately reorder siblings and the rows that moved do re-render.
  // That is the sort doing its job, not churn, and it is why the pin for
  // this asserts under the default order.
  return sortNodeIdsWithClock(filtered, nodeById, comparator, clock);
}

/**
 * Whether the filtered tree should show its "no matches" row: a filter is
 * active (`visibleIds !== null`) yet nothing - no root node and no pending
 * create row - survives to render. Shared so the rule can't drift between the
 * chat and artifact panels.
 */
export function isFilteredTreeEmpty(args: {
  readonly visibleIds: ReadonlySet<string> | null;
  readonly rootIds: readonly string[];
  readonly localRootPending: object | null;
  readonly acknowledgedRootPending: object | null;
  readonly preAckRootCreates: readonly unknown[];
  readonly visiblePendingRootCreates: readonly unknown[];
}): boolean {
  return (
    args.visibleIds !== null &&
    args.rootIds.length === 0 &&
    args.localRootPending === null &&
    args.acknowledgedRootPending === null &&
    args.preAckRootCreates.length === 0 &&
    args.visiblePendingRootCreates.length === 0
  );
}

/**
 * A bare printable character with no modifier - the type-to-filter trigger
 * shared by the artifact and chat panels.
 *
 * Excludes space so it can keep its tree-row activation meaning, and anything
 * carrying a modifier so shortcuts still reach their handlers.
 */
export function isTypeToFilterKey(event: globalThis.KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.length === 1 && event.key !== " ";
}

/**
 * Whether a type-to-filter keystroke originated inside something the user is
 * editing - a rename input, a composer - where the character belongs to that
 * field and must not be stolen to open search.
 */
export function isTypeToFilterEditableTarget(
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest("input, textarea, [contenteditable='true']") !== null;
}

/**
 * Expand a set of matched node ids to also include every ancestor along each
 * match's parent chain, so the matches remain reachable in the rendered tree.
 * The parent walk is guarded against cycles via the running `result` set.
 */
export function collectWithAncestors(
  matchIds: readonly string[],
  nodeById: Readonly<Record<string, TreeNode>>,
): ReadonlySet<string> {
  const result = new Set<string>();
  for (const matchId of matchIds) {
    let current: string | null = matchId;
    while (current !== null && !result.has(current)) {
      result.add(current);
      if (!Object.hasOwn(nodeById, current)) break;
      current = nodeById[current].parentId;
    }
  }
  return result;
}
