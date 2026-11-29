/**
 * Tree-wide filter plumbing shared by the chat and artifact sidebar panels.
 *
 * A filter is applied as a precomputed *visible-id set* rather than threaded as
 * a prop through the recursive node components. The panel body computes the set
 * once (matches plus their ancestors, so a deep match stays reachable) and
 * publishes it through {@link SidebarFilterVisibilityContext}. Both the
 * root-id and child-id hooks intersect against it, so every tree level filters
 * consistently with zero changes to the node render path.
 *
 * A `null` value means "no active filter" - render everything.
 */
import { createContext, use, useCallback, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useChildIds } from "@/lib/epic-selectors";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { localChatLastActiveAtById } from "@/lib/chats/unified-chat-list";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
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
 * Active sort comparator for the panel, or `null` for the projector's
 * default order. The panel body computes it once from the panel's sort
 * mode and publishes it here so root and child levels reorder identically -
 * the sort analogue of {@link SidebarFilterVisibilityContext}.
 */
export const SidebarSortContext = createContext<NodeComparator | null>(null);

function useSidebarComparator(): NodeComparator | null {
  return use(SidebarSortContext);
}

/**
 * The per-node content clock the panel's sort reads in place of a node's
 * `updatedAt` (see `NodeSortClock`), or `null` when the panel has none - the
 * artifact panel, whose nodes carry no replicated stamp. Published by the
 * panel body beside {@link SidebarSortContext} so a nested child list sorts by
 * the same clock the root list and the row's idle-time chip do.
 */
export const SidebarSortClockContext = createContext<NodeSortClock | null>(
  null,
);

function useSidebarSortClock(): NodeSortClock | null {
  return use(SidebarSortClockContext);
}

/**
 * The own-cloud fold a surface OUTSIDE a chat panel cannot supply. Frozen at
 * module scope so the derived clock below keeps a stable input.
 */
const NO_OWN_CLOUD_CHATS: ReadonlyMap<string, CloudChatSummary> = new Map();

/** No session, so no entry differs from any node's own stamp. */
const EMPTY_SORT_CLOCK: NodeSortClock = new Map();

function getEmptySortClock(): NodeSortClock {
  return EMPTY_SORT_CLOCK;
}

function noStoreUnsubscribe(): void {}

/**
 * The chat content clock for ANY surface that orders chats, panel or not.
 *
 * The chat panel builds this clock once for the whole projection and publishes
 * it through {@link SidebarSortClockContext}; a surface rendered inside that
 * panel takes it verbatim, so the two can never disagree about an order. A
 * surface with no panel above it - the send-to-chat picker, reached from a
 * terminal quote, an artifact quote or a browser annotation - derives the same
 * clock from the same store inputs instead of sorting on the projection's raw
 * `updatedAt`, which for a foreign row is a metadata stamp that a publication
 * does not move.
 *
 * ## What the derived clock does not have, and why it does not matter
 *
 * The panel additionally folds its own CLOUD LIST in
 * (`ownCloudChatByLocalId`), which needs two host queries this surface does
 * not issue. Nothing is lost for the case this exists for: `chatRowLastActiveAt`
 * consults the record head FIRST and falls back to the cloud row only when
 * there is no head, so a published foreign chat sorts identically here. A
 * foreign chat that has never published still sorts on its metadata stamp -
 * exactly what this surface did for every row before.
 *
 * ## Re-render hygiene
 *
 * Derived INSIDE the store selector, under `useShallow`. The projector re-mints
 * `chats.byId` on every record change, so a raw subscription would re-render
 * every consumer on activity none of them display - the churn class
 * `sidebar-chat-row-node-churn.test.tsx` pins. The clock holds only the entries
 * that DIFFER from a node's own stamp, so a shallow compare hands back the
 * previous map whenever no chat's content time moved.
 */
export function useEpicChatSortClock(): NodeSortClock | null {
  const provided = useSidebarSortClock();
  const sessionHostId = useEpicSessionHostId();
  const handle = useMaybeOpenEpicHandle();
  const select = useShallow((state: OpenEpicState): NodeSortClock =>
    localChatLastActiveAtById({
      chatsById: state.chats.byId,
      recordHeads: state.chatRecordHeads,
      sessionHostId,
      ownCloudChatByLocalId: NO_OWN_CLOUD_CHATS,
    }),
  );
  // Read through `useSyncExternalStore` rather than `useEpicStore`, which
  // resolves the handle with `useOpenEpicHandle` and THROWS without a session.
  // Three surfaces call the picker order outside one - a terminal quote, an
  // artifact quote, a browser annotation - so this hook has to answer for them,
  // and the file's other answer to "no session" is already a neutral value
  // (`useMaybeEpicTreeIndex`, and `useEpicChats` in `use-annotation-route`).
  //
  // An EMPTY clock is that neutral value here, not a degraded one: the clock
  // carries only the entries that DIFFER from a node's own stamp, so having
  // none means every node sorts on its own stamp - exactly what this surface
  // did before the clock existed.
  //
  // Deliberately the same machinery the in-session path had, so that path is
  // unchanged: zustand's `useStore` IS `useSyncExternalStore(api.subscribe,
  // useCallback(() => selector(api.getState()), [api, selector]))`. Hence the
  // memoised `subscribe` - an inline one would re-subscribe on every render of
  // a panel that re-renders constantly, where `api.subscribe` was a stable
  // reference - and hence `useShallow` still wrapping the selector, which keeps
  // the previous map whenever no chat's content time moved.
  const subscribe = useCallback(
    (listener: () => void) =>
      handle === null ? noStoreUnsubscribe : handle.store.subscribe(listener),
    [handle],
  );
  const getSnapshot = useCallback(
    (): NodeSortClock =>
      handle === null ? EMPTY_SORT_CLOCK : select(handle.store.getState()),
    [handle, select],
  );
  const derived = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getEmptySortClock,
  );
  return provided ?? derived;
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

/**
 * Child ids of `parentId` that survive both the panel's structural
 * `treeFilter` (chat vs artifact node kinds) and the active visibility filter.
 * Shared by both panel trees so the filtering rule lives in one place.
 *
 * ## Subscribed to the ANSWER, not to the tree
 *
 * This runs once per ROW in both panels, so what it subscribes to is what every
 * row subscribes to. It used to read `useEpicTreeIndex()` - the whole `tree`
 * slice - and derive from it in a `useMemo`. That re-rendered every row
 * whenever the slice's identity moved, and the slice moves on any record
 * change: `TreeNode` carries `updatedAt`, and the host stamps it on every body
 * write batch, so a burst of typing in one artifact re-rendered all forty rows
 * at ~4 Hz.
 *
 * `memo` on the row could never have stopped that. It guards against a
 * re-render propagated from a parent with equal props; a store subscription
 * inside the component is an independent trigger. The fix has to be here, at
 * what the row subscribes to.
 *
 * So the derivation moved INSIDE the selector and the result is compared
 * shallowly: a row re-renders only when its own answer changes. The identity
 * pass-through for a childless parent is kept and matters more than before -
 * it is what makes a leaf row, which is most of them, compare equal for free.
 *
 * The cost is that the filter and sort now run per notification rather than per
 * change, which the file next door names as the trade
 * (`epic-selectors.ts`: "`useShallow` bails the subscriber's re-render but not
 * the recompute"). That is the right side of it here: the work is a filter over
 * one row's children, and what it buys is not re-rendering a whole subtree.
 *
 * ## `useShallow` is load-bearing for CORRECTNESS, not only for cost
 *
 * Do not remove it to "simplify" this. A deriving selector mints a fresh array
 * every call and `useSyncExternalStore` compares snapshots with `Object.is`, so
 * without an equality wrapper every notification looks like a change: the
 * subscriber re-renders, derives another new array, and React stops it with
 * "Maximum update depth exceeded". Dropping it does not degrade this hook back
 * to the whole-slice behaviour it replaced - it breaks the panel outright. The
 * same holds for every `useShallow` selector added alongside this one in
 * `epic-sidebar-artifact-tree.tsx` and `epic-sidebar-chat-tree.tsx`.
 */
export function useFilteredPanelChildIds(
  parentId: string,
  treeFilter: PanelTreeFilter,
): readonly string[] {
  const childIds = useChildIds(parentId);
  const visibleIds = useSidebarVisibleIds();
  const comparator = useSidebarComparator();
  const clock = useSidebarSortClock();
  return useEpicStore(
    useShallow((state: OpenEpicState): readonly string[] =>
      filterPanelChildIds(childIds, state.tree.nodeById, {
        treeFilter,
        visibleIds,
        comparator,
        clock,
      }),
    ),
  );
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
