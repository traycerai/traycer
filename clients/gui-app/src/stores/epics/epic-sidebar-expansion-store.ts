/**
 * Per-tab, per-panel left-panel tree expansion. Hoisted out of panel body
 * local state so expansion survives panel remount (header tab switches,
 * epic navigation).
 *
 * Scope: state is keyed by `(tabId, panelId)`, NOT `tabId` alone. The chats
 * and artifacts panels render under the same tab but are independent trees;
 * keying by tab alone made "Collapse all" in one panel wipe the other's
 * expansions (it cleared the whole tab's expanded set) and let one panel's
 * overrides seed the other's effective set. Each panel now owns its own
 * scope.
 *
 * Derivation model: the store records only USER overrides - explicit
 * expansions beyond the implicit set, and explicit collapses overriding
 * the implicit set. The implicit set (root ids + ancestors of the
 * focused artifact) is computed at read time by the consumer. This
 * avoids cross-store render-time writes that would otherwise trip
 * React's "setState during render" guard whenever multiple
 * left-panel instances were mounted concurrently.
 *
 * Not persisted: transient UI state. If we ever want expansion to
 * survive app restart, wrap with `persist` middleware.
 */
import { useMemo } from "react";
import { create } from "zustand";
import {
  withMemberAdded,
  withMemberRemoved,
  withMembersAdded,
} from "@/lib/immutable-set";
import type { RootCreatePanelId } from "@/stores/epics/left-panel-store";

const EMPTY_SET: ReadonlySet<string> = new Set<string>();

const EMPTY_ROOT_IDS: readonly string[] = [];
// Node ids are uuid-shaped, so NUL can never appear inside one and cannot split
// a key across two ids.
const ROOT_ID_KEY_SEPARATOR = "\u0000";

const SCOPE_SEPARATOR = "::";

// tabIds are uuids and panelIds are fixed slugs, so this separator never
// collides. `tabScopePrefix` is what `copyTabState` matches to move every
// panel scope belonging to a tab.
function scopeKey(tabId: string, panelId: RootCreatePanelId): string {
  return `${tabId}${SCOPE_SEPARATOR}${panelId}`;
}

function tabScopePrefix(tabId: string): string {
  return `${tabId}${SCOPE_SEPARATOR}`;
}

/**
 * What a panel reopens collapsed nodes for: the active artifact, or the
 * filter. Each is done once per occasion (which artifact, which filter).
 */
type CollapseResetReason = "active" | "filter";

/** Nodes whose collapse a panel drops, for a reason, on an occasion. */
interface CollapseReset {
  readonly reason: CollapseResetReason;
  readonly occasion: string;
  readonly nodeIds: readonly string[];
}

type CollapseResetOccasions = Readonly<
  Partial<Record<CollapseResetReason, string>>
>;

interface EpicSidebarExpansionStore {
  readonly userExpandedByScope: Readonly<Record<string, ReadonlySet<string>>>;
  readonly userCollapsedByScope: Readonly<Record<string, ReadonlySet<string>>>;
  /** The occasion each reason last reset collapses for, per scope. */
  readonly collapseResetOccasionByScope: Readonly<
    Record<string, CollapseResetOccasions>
  >;

  readonly expand: (
    tabId: string,
    panelId: RootCreatePanelId,
    nodeId: string,
  ) => void;
  readonly collapse: (
    tabId: string,
    panelId: RootCreatePanelId,
    nodeId: string,
  ) => void;
  readonly collapseAll: (
    tabId: string,
    panelId: RootCreatePanelId,
    currentlyExpanded: ReadonlySet<string>,
  ) => void;
  /**
   * Drops the person's earlier collapse of these nodes, without expanding
   * them, so the implicit set (the active artifact's ancestors, a filter's
   * matches) decides them again. Once per occasion: the same reason and
   * occasion again, as when the panel remounts, leaves a collapse the person
   * has made since in place.
   */
  readonly forgetCollapsed: (
    tabId: string,
    panelId: RootCreatePanelId,
    reset: CollapseReset,
  ) => void;
  readonly copyTabState: (sourceTabId: string, targetTabId: string) => void;
}

function patchExpanded(
  state: EpicSidebarExpansionStore,
  key: string,
  next: ReadonlySet<string>,
): Partial<EpicSidebarExpansionStore> {
  const current = state.userExpandedByScope[key] ?? EMPTY_SET;
  if (current === next) return {};
  return {
    userExpandedByScope: { ...state.userExpandedByScope, [key]: next },
  };
}

function patchCollapsed(
  state: EpicSidebarExpansionStore,
  key: string,
  next: ReadonlySet<string>,
): Partial<EpicSidebarExpansionStore> {
  const current = state.userCollapsedByScope[key] ?? EMPTY_SET;
  if (current === next) return {};
  return {
    userCollapsedByScope: { ...state.userCollapsedByScope, [key]: next },
  };
}

function copySet(set: ReadonlySet<string>): ReadonlySet<string> {
  return set.size === 0 ? EMPTY_SET : new Set(set);
}

// Remap every `${sourceTabId}::<panel>` scope onto `${targetTabId}::<panel>`,
// leaving unrelated tabs untouched. Returns the same reference when nothing
// for the source tab exists so callers can skip a no-op set.
function remapTabScopes<T>(
  byScope: Readonly<Record<string, T>>,
  sourceTabId: string,
  targetTabId: string,
  copy: (value: T) => T,
): Readonly<Record<string, T>> {
  const prefix = tabScopePrefix(sourceTabId);
  const sourceEntries = Object.entries(byScope).filter(([key]) =>
    key.startsWith(prefix),
  );
  if (sourceEntries.length === 0) return byScope;
  const next = { ...byScope };
  for (const [key, value] of sourceEntries) {
    const panelId = key.slice(prefix.length);
    next[`${targetTabId}${SCOPE_SEPARATOR}${panelId}`] = copy(value);
  }
  return next;
}

export const useEpicSidebarExpansionStore = create<EpicSidebarExpansionStore>(
  (set) => ({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},

    expand: (tabId, panelId, nodeId) => {
      set((state) => {
        const key = scopeKey(tabId, panelId);
        const expanded = state.userExpandedByScope[key] ?? EMPTY_SET;
        const collapsed = state.userCollapsedByScope[key] ?? EMPTY_SET;
        return {
          ...patchExpanded(state, key, withMemberAdded(expanded, nodeId)),
          ...patchCollapsed(state, key, withMemberRemoved(collapsed, nodeId)),
        };
      });
    },

    collapse: (tabId, panelId, nodeId) => {
      set((state) => {
        const key = scopeKey(tabId, panelId);
        const expanded = state.userExpandedByScope[key] ?? EMPTY_SET;
        const collapsed = state.userCollapsedByScope[key] ?? EMPTY_SET;
        return {
          ...patchExpanded(state, key, withMemberRemoved(expanded, nodeId)),
          ...patchCollapsed(state, key, withMemberAdded(collapsed, nodeId)),
        };
      });
    },

    collapseAll: (tabId, panelId, currentlyExpanded) => {
      set((state) => {
        const key = scopeKey(tabId, panelId);
        const collapsed = state.userCollapsedByScope[key] ?? EMPTY_SET;
        return {
          ...patchExpanded(state, key, EMPTY_SET),
          ...patchCollapsed(
            state,
            key,
            withMembersAdded(collapsed, currentlyExpanded),
          ),
        };
      });
    },

    forgetCollapsed: (tabId, panelId, { reason, occasion, nodeIds }) => {
      set((state) => {
        const key = scopeKey(tabId, panelId);
        const occasions = state.collapseResetOccasionByScope[key] ?? {};
        if (occasions[reason] === occasion) return state;
        const collapsed = state.userCollapsedByScope[key] ?? EMPTY_SET;
        const next = new Set(collapsed);
        for (const nodeId of nodeIds) next.delete(nodeId);
        return {
          collapseResetOccasionByScope: {
            ...state.collapseResetOccasionByScope,
            [key]: { ...occasions, [reason]: occasion },
          },
          ...(next.size === collapsed.size
            ? {}
            : patchCollapsed(state, key, next.size === 0 ? EMPTY_SET : next)),
        };
      });
    },

    copyTabState: (sourceTabId, targetTabId) => {
      if (sourceTabId === targetTabId) return;
      set((state) => {
        const userExpandedByScope = remapTabScopes(
          state.userExpandedByScope,
          sourceTabId,
          targetTabId,
          copySet,
        );
        const userCollapsedByScope = remapTabScopes(
          state.userCollapsedByScope,
          sourceTabId,
          targetTabId,
          copySet,
        );
        // Immutable records, shared as they are.
        const collapseResetOccasionByScope = remapTabScopes(
          state.collapseResetOccasionByScope,
          sourceTabId,
          targetTabId,
          (occasions) => occasions,
        );
        if (
          userExpandedByScope === state.userExpandedByScope &&
          userCollapsedByScope === state.userCollapsedByScope &&
          collapseResetOccasionByScope === state.collapseResetOccasionByScope
        ) {
          return state;
        }
        return {
          userExpandedByScope,
          userCollapsedByScope,
          collapseResetOccasionByScope,
        };
      });
    },
  }),
);
function useEpicSidebarUserExpanded(
  tabId: string,
  panelId: RootCreatePanelId,
): ReadonlySet<string> {
  return useEpicSidebarExpansionStore(
    (s) => s.userExpandedByScope[scopeKey(tabId, panelId)] ?? EMPTY_SET,
  );
}
function useEpicSidebarUserCollapsed(
  tabId: string,
  panelId: RootCreatePanelId,
): ReadonlySet<string> {
  return useEpicSidebarExpansionStore(
    (s) => s.userCollapsedByScope[scopeKey(tabId, panelId)] ?? EMPTY_SET,
  );
}

/**
 * Derive the effective expanded-id set: implicit roots + active-artifact
 * ancestors, merged with user-driven explicit expansions, minus user
 * collapses. Pure derivation - no store writes happen during render.
 */
export function useEpicSidebarEffectiveExpanded(
  tabId: string,
  panelId: RootCreatePanelId,
  rootIds: readonly string[],
  ancestorIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const userExpanded = useEpicSidebarUserExpanded(tabId, panelId);
  const userCollapsed = useEpicSidebarUserCollapsed(tabId, panelId);
  // Memoize the derived Set on its inputs. Without this, `deriveEffectiveExpanded`
  // allocates a fresh `Set` on every render, so the expansion controller built
  // from it gets a new identity every render and defeats memoized tree nodes.
  // ...but memoizing on the INPUTS is not enough, because `rootIds` is ORDERED
  // and this result is not.
  //
  // The projector sorts roots by recency (`makeNodeComparator(DEFAULT_SORT_MODE)`),
  // so a body-write burst that stamps `updatedAt` on some artifacts genuinely
  // reorders `rootIds` while leaving its membership alone. That reorder is a
  // real change and the list must re-render in the new order - but this
  // derivation only ever ADDS those ids to a Set, where order carries no
  // meaning. Left keyed on the array, an order-only difference re-mints the
  // set, which re-mints `toggleExpanded` and the `expansion` controller, and
  // every memoized row in the panel re-renders. Rows keyed by id should MOVE on
  // a reorder, not re-render.
  //
  // So depend on the MEMBERSHIP rather than post-filtering the output: a
  // canonical key, and a members array rebuilt only when that key changes.
  // Holding the previous Set behind a ref would work too, but React's rules
  // rightly forbid reading a ref during render, and this states the actual
  // invariant - the result is a function of which roots exist, not their order.
  const rootIdsKey = useMemo(
    () => [...rootIds].sort().join(ROOT_ID_KEY_SEPARATOR),
    [rootIds],
  );
  const rootIdMembers = useMemo(
    () =>
      rootIdsKey === ""
        ? EMPTY_ROOT_IDS
        : rootIdsKey.split(ROOT_ID_KEY_SEPARATOR),
    [rootIdsKey],
  );
  return useMemo(
    () =>
      deriveEffectiveExpanded(
        userExpanded,
        userCollapsed,
        rootIdMembers,
        ancestorIds,
      ),
    [userExpanded, userCollapsed, rootIdMembers, ancestorIds],
  );
}
function deriveEffectiveExpanded(
  userExpanded: ReadonlySet<string>,
  userCollapsed: ReadonlySet<string>,
  rootIds: readonly string[],
  ancestorIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const result = new Set<string>(userExpanded);
  for (const id of rootIds) result.add(id);
  for (const id of ancestorIds) result.add(id);
  for (const id of userCollapsed) result.delete(id);
  return result;
}
