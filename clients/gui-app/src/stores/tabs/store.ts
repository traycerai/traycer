import {
  DEFAULT_TAB_CUSTOMIZATION,
  parseTabCustomizations,
  parseTabGroups,
  setLayoutTabGroup,
  type TabCustomization,
} from "./tab-groups";
import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type StateStorage,
} from "zustand/middleware";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  isRegisteredTabKind,
  TAB_KIND_SPLIT_ELIGIBILITY,
} from "@/stores/tabs/tab-kind-policy";
import { SETTINGS_PATHS } from "@/stores/tabs/settings-paths";
import {
  withoutSampleWorkspace,
  createEmptySplit,
  DEFAULT_LEFT_RATIO,
  createLayoutItem,
  emptySystemTabs,
  emptyTabStripLayout,
  findStripItemForRef,
  flattenLayoutRefs,
  focusLayoutRef,
  focusSplitSide,
  pairLayoutRefs,
  removeLayoutRef,
  repairLayout,
  reorderStripItem,
  replaceFillableSide,
  replaceLayoutRef,
  resizeSplit,
  separateSplit,
  swapSplitSides,
  tabRefKey,
  type CreateEmptySplitArgs,
  type PairLayoutArgs,
  type PersistedTabStripLayout,
  type ReorderItemArgs,
  type ReplaceFillableSideArgs,
  type ReplaceRefArgs,
  type ResizeSplitArgs,
  type SplitSide,
  type SplitSideArgs,
  type StripItem,
  type SystemTabs,
} from "@/stores/tabs/layout";
import type { SystemTab, TabRef } from "@/stores/tabs/types";
import type { LandingComposerHandoff } from "./landing-composer-handoff";
import { isHomeTabEnabled } from "@/stores/layout/layout-store";
import { canMutateTabSplits } from "@/stores/tabs/tab-split-compatibility";
import { isTabStructurallyLocked } from "@/stores/tabs/tab-structural-lock";
import {
  withRetiredSplitSidesCollapsed,
  withoutRetiredActiveItem,
} from "@/stores/tabs/retired-tab-refs";

export type PersistedTabsStoreState = PersistedTabStripLayout;

interface CommittedTabsLayout extends PersistedTabsStoreState {
  readonly stripOrder: ReadonlyArray<TabRef>;
}

export interface TabsStoreState extends PersistedTabsStoreState {
  /**
   * Flat compatibility projection for existing header consumers. It is derived
   * from `items`; no reducer treats it as grouping or selection authority.
   */
  readonly stripOrder: ReadonlyArray<TabRef>;
  /** Window-local presentation, owned by the corresponding open Epic view. */
  readonly landingComposerHandoffs: ReadonlyMap<string, LandingComposerHandoff>;
  /**
   * Coordinator-only layout application. The transaction finalizer performs
   * the one repair + flat compatibility projection after all source changes
   * have settled, so this intentionally leaves `stripOrder` untouched.
   */
  replaceLayoutForTransaction: (
    layout: PersistedTabStripLayout,
    composerHandoff: LandingComposerHandoff | null,
  ) => void;
  /** Complete a coordinator transaction with one repair and flat projection. */
  finalizeTransactionLayout: () => void;
  forgetLandingComposerHandoff: (handoff: LandingComposerHandoff) => void;
  ensurePresent: (ref: TabRef) => void;
  dropRef: (ref: TabRef) => void;
  setStripOrder: (refs: ReadonlyArray<TabRef>) => void;
  moveRef: (ref: TabRef, targetIndex: number) => void;
  openSystemTab: (input: {
    readonly kind: "history" | "settings";
    readonly name: string;
    readonly lastPath: string | null;
  }) => void;
  rememberSystemTabPath: (
    kind: "history" | "settings",
    path: string | null,
  ) => void;
  closeSystemTab: (kind: "history" | "settings") => void;
  pair: (args: PairLayoutArgs) => void;
  createEmptySplit: (args: CreateEmptySplitArgs) => void;
  replaceFillableSide: (args: ReplaceFillableSideArgs) => void;
  focusRef: (ref: TabRef) => void;
  focusSplitSide: (args: SplitSideArgs) => void;
  resizeSplit: (args: ResizeSplitArgs) => void;
  swapSplitSides: (splitId: string) => void;
  separateSplit: (splitId: string) => void;
  replaceRef: (args: ReplaceRefArgs) => void;
  reorderItem: (args: ReorderItemArgs) => void;
  /**
   * The only tab customization a client writes. Colour, icon and group
   * membership are the account's and arrive through the organization
   * projection; this is the draft tab's unsent choice of group, which has no
   * task to name yet.
   */
  setTabCustomization: (
    ref: TabRef,
    patch: Pick<TabCustomization, "pendingGroupId">,
  ) => void;
  setTabGroup: (ref: TabRef, groupId: string | null) => void;
  /** Folding a group is this window's display choice, not organization data. */
  setGroupCollapsed: (groupId: string, collapsed: boolean) => void;
  repair: () => void;
}

const TABS_PERSIST_KEY = persistKey(STORE_KEYS.tabs);
let tabsLocalPersistenceEnabled = true;
let pendingLegacySourceActiveSelection = false;

const tabsStorage: StateStorage = {
  getItem: (name) => window.localStorage.getItem(name),
  setItem: (name, value) => {
    if (!tabsLocalPersistenceEnabled) return;
    window.localStorage.setItem(name, value);
  },
  removeItem: (name) => window.localStorage.removeItem(name),
};

/** Desktop enables this only after its capability + acknowledgement handshake. */
export function setTabsLocalPersistenceEnabled(enabled: boolean): void {
  tabsLocalPersistenceEnabled = enabled;
}

/**
 * v1 tab payloads only persisted strip order. Their active surface lived in
 * the canvas / landing-draft stores, so the coordinator consumes this one-shot
 * marker after those stores have hydrated and applies the source-backed focus.
 */
export function consumeLegacyTabsSourceActiveSelection(): boolean {
  const pending = pendingLegacySourceActiveSelection;
  pendingLegacySourceActiveSelection = false;
  return pending;
}

/** Desktop hydration always supersedes browser-local v1 focus selection. */
export function discardLegacyTabsSourceActiveSelection(): void {
  pendingLegacySourceActiveSelection = false;
}

function canSplitRef(ref: TabRef): boolean {
  return (
    canMutateTabSplits() &&
    !isTabStructurallyLocked(ref) &&
    TAB_KIND_SPLIT_ELIGIBILITY[ref.kind] === "eligible"
  );
}

function itemContainsStructurallyLockedRef(item: StripItem): boolean {
  return flattenLayoutRefs({
    version: 2,
    items: [item],
    activeItemId: item.id,
    systemTabs: emptySystemTabs(),
  }).some(isTabStructurallyLocked);
}

function committedLayout(layout: PersistedTabStripLayout): CommittedTabsLayout {
  const repaired = withHomeActivePreserved(
    layout,
    repairLayout(layout, isRegisteredTabKind),
  );
  return {
    ...repaired,
    stripOrder: flattenLayoutRefs(repaired),
  };
}

/**
 * `true` when this layout's `activeItemId: null` means "the Home tab is
 * active", rather than "the strip is empty and nothing is selected".
 *
 * The two states are the same value and are told apart by the flag alone: with
 * Home off, a populated strip always has an active item and `repairLayout`
 * restores that invariant after every commit. Home is what makes null a
 * selection a populated strip can legitimately hold.
 */
export function layoutHomeIsActive(layout: PersistedTabStripLayout): boolean {
  return layout.activeItemId === null && isHomeTabEnabled();
}

/**
 * Re-applies a deliberate Home selection that `repairLayout` resolved away.
 *
 * `repairLayout` is pure and knows nothing about Home, so it reads a null
 * active id as "unset" and falls back to the first item - correct before Home
 * existed, and still correct for a persisted payload that simply never carried
 * one. Only the source layout can say which of the two it meant, so the
 * distinction is drawn here, at the commit boundary, rather than by teaching
 * the reducer a flag.
 */
function withHomeActivePreserved(
  source: PersistedTabStripLayout,
  repaired: PersistedTabStripLayout,
): PersistedTabStripLayout {
  if (repaired.activeItemId === null || !layoutHomeIsActive(source)) {
    return repaired;
  }
  return { ...repaired, activeItemId: null };
}

function layoutFromState(state: TabsStoreState): PersistedTabStripLayout {
  const layout: PersistedTabStripLayout = {
    version: 2,
    items: state.items,
    activeItemId: state.activeItemId,
    systemTabs: state.systemTabs,
    activationHistory: state.activationHistory,
    customizations: state.customizations,
    groups: state.groups,
  };
  // Older consumers and existing tests may still seed Zustand directly with
  // `stripOrder`. Treat such a mismatch as an external v1 compatibility write
  // and immediately rebuild a flat v2 layout at the next reducer boundary.
  return refsMatch(flattenLayoutRefs(layout), state.stripOrder)
    ? layout
    : state.stripOrder.reduce(createLayoutItem, {
        ...emptyTabStripLayout(),
        systemTabs: state.systemTabs,
      });
}

function refsMatch(
  left: ReadonlyArray<TabRef>,
  right: ReadonlyArray<TabRef>,
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (ref, index) =>
        ref.kind === right[index]?.kind && ref.id === right[index]?.id,
    )
  );
}

function reconcileLayoutRefs(
  layout: PersistedTabStripLayout,
  refs: ReadonlyArray<TabRef>,
): PersistedTabStripLayout {
  const seen = new Set<string>();
  const nextRefs = refs.reduce<ReadonlyArray<TabRef>>((deduplicated, ref) => {
    const key = tabRefKey(ref);
    if (ref.id.length === 0 || seen.has(key)) return deduplicated;
    seen.add(key);
    return [...deduplicated, ref];
  }, []);
  const wanted = new Set(nextRefs.map(tabRefKey));
  const withoutMissing = flattenLayoutRefs(layout)
    .filter((ref) => !wanted.has(tabRefKey(ref)))
    .reduce(
      (current, ref) => removeLayoutRef(current, ref, isHomeTabEnabled()),
      layout,
    );
  const withAdditions = nextRefs.reduce(
    (current, ref) =>
      findStripItemForRef(current, ref) === null
        ? createLayoutItem(current, ref)
        : current,
    withoutMissing,
  );
  const positions = new Map(
    nextRefs.map((ref, index) => [tabRefKey(ref), index]),
  );
  const items = [...withAdditions.items].sort((left, right) => {
    const leftIndex = firstRefPosition(left, positions, nextRefs.length);
    const rightIndex = firstRefPosition(right, positions, nextRefs.length);
    return leftIndex - rightIndex;
  });
  return { ...withAdditions, items };
}

function firstRefPosition(
  item: StripItem,
  positions: ReadonlyMap<string, number>,
  fallback: number,
): number {
  return Math.min(
    ...flattenLayoutRefs({
      version: 2,
      items: [item],
      activeItemId: item.id,
      systemTabs: emptySystemTabs(),
    }).map((ref) => positions.get(tabRefKey(ref)) ?? fallback),
  );
}

/**
 * Reads a persisted layout - this store's own, or a desktop window's
 * snapshot - into the current shape. A ref of a kind no surface opens is
 * dropped with every trace of it: a split it was one side of collapses to the
 * other side (`withRetiredSplitSidesCollapsed`), and a layout whose active
 * item held only such refs opens on its most recent task, else Home
 * (`withoutRetiredActiveItem`).
 */
export function migrateTabsPersistedState(
  value: unknown,
): PersistedTabsStoreState {
  if (!isRecord(value)) return committedLayout(emptyTabStripLayout());
  const systemTabs = parseSystemTabs(value.systemTabs);
  const v2Items = Array.isArray(value.items)
    ? value.items.flatMap(parseStripItem)
    : null;
  if (v2Items !== null) {
    return committedLayout(
      withoutRetiredActiveItem(
        withRetiredSplitSidesCollapsed(
          {
            version: 2,
            items: v2Items,
            activeItemId:
              typeof value.activeItemId === "string"
                ? value.activeItemId
                : null,
            systemTabs,
            customizations: parseTabCustomizations(value.customizations),
            groups: parseTabGroups(value.groups),
            activationHistory: Array.isArray(value.activationHistory)
              ? value.activationHistory.flatMap(parseTabRef)
              : undefined,
          },
          value,
        ),
        value,
      ),
    );
  }
  const legacyRefs = Array.isArray(value.stripOrder)
    ? value.stripOrder.flatMap(parseTabRef)
    : [];
  const legacyLayout = legacyRefs.reduce(createLayoutItem, {
    ...emptyTabStripLayout(),
    systemTabs,
  });
  return committedLayout(legacyLayout);
}

function migrateTabsPersistedStorageState(
  value: unknown,
): PersistedTabsStoreState {
  if (isLegacyTabsPersistedPayload(value)) {
    pendingLegacySourceActiveSelection = true;
  }
  return migrateTabsPersistedState(value);
}

function isLegacyTabsPersistedPayload(value: unknown): boolean {
  return (
    isRecord(value) &&
    !Array.isArray(value.items) &&
    Array.isArray(value.stripOrder)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTabRef(value: unknown): ReadonlyArray<TabRef> {
  if (!isRecord(value)) return [];
  if (typeof value.kind !== "string" || typeof value.id !== "string") return [];
  if (value.id.length === 0) return [];
  if (!isRegisteredTabKind(value.kind)) return [];
  if (value.kind === "history" && value.id !== "history") return [];
  if (value.kind === "settings" && value.id !== "settings") return [];
  // Home is never persisted as a strip ref; `repairLayout` would drop one
  // anyway, but refusing it here keeps the parsed layout honest.
  if (value.kind === "home" || value.kind === "sample-workspace") return [];
  return [{ kind: value.kind, id: value.id }];
}

function parseSplitSide(value: unknown): SplitSide {
  if (!isRecord(value) || typeof value.kind !== "string") {
    return { kind: "empty" };
  }
  if (value.kind === "empty") return { kind: "empty" };
  if (value.kind === "tab") {
    const ref = parseTabRef(value.ref);
    const firstRef = firstOrNull(ref);
    return firstRef === null
      ? { kind: "empty" }
      : { kind: "tab", ref: firstRef };
  }
  if (value.kind === "unavailable") {
    const previousRef = parseTabRef(value.previousRef);
    const firstPreviousRef = firstOrNull(previousRef);
    if (firstPreviousRef === null) return { kind: "empty" };
    return {
      kind: "unavailable",
      previousRef: firstPreviousRef,
      label: typeof value.label === "string" ? value.label : "Unavailable tab",
    };
  }
  return { kind: "empty" };
}

function parseStripItem(value: unknown): ReadonlyArray<StripItem> {
  if (!isRecord(value) || typeof value.kind !== "string") {
    return [];
  }
  if (value.kind === "tab" && typeof value.id === "string") {
    const ref = parseTabRef(value.ref);
    const firstRef = firstOrNull(ref);
    return firstRef === null
      ? []
      : [{ kind: "tab", id: value.id, ref: firstRef }];
  }
  if (value.kind !== "split") return [];
  const left = parseSplitSide(value.left);
  const right = parseSplitSide(value.right);
  return [
    {
      kind: "split",
      id: typeof value.id === "string" ? value.id : "split",
      left,
      right,
      focusedSide: value.focusedSide === "right" ? "right" : "left",
      routeBackingSide: value.routeBackingSide === "right" ? "right" : "left",
      leftRatio:
        typeof value.leftRatio === "number"
          ? value.leftRatio
          : DEFAULT_LEFT_RATIO,
    },
  ];
}

function parseSystemTabs(value: unknown): SystemTabs {
  if (!isRecord(value)) return emptySystemTabs();
  return {
    history: parseSystemTab(value.history, "history"),
    settings: parseSystemTab(value.settings, "settings"),
  };
}

function firstOrNull<T>(values: ReadonlyArray<T>): T | null {
  const value = values.at(0);
  return value === undefined ? null : value;
}

function parseSystemTab(
  value: unknown,
  kind: "history" | "settings",
): SystemTab | null {
  if (!isRecord(value)) return null;
  if (
    value.kind !== kind ||
    typeof value.name !== "string" ||
    (typeof value.lastPath !== "string" && value.lastPath !== null) ||
    !isValidSystemTabPath(kind, value.lastPath)
  ) {
    return null;
  }
  return { id: kind, kind, name: value.name, lastPath: value.lastPath };
}

function isValidSystemTabPath(
  kind: "history" | "settings",
  path: string | null,
): boolean {
  if (path === null) return true;
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  const queryIndex = path.search(/[?#]/);
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex);
  if (kind === "history") {
    return pathname === "/epics" || pathname === "/epics/";
  }
  if (pathname === "/settings" || pathname === "/settings/") return true;
  if (!pathname.startsWith("/settings/")) return false;
  return SETTINGS_PATHS.has(pathname.slice("/settings/".length));
}

export const useTabsStore = create<TabsStoreState>()(
  persist(
    (set, get) => ({
      ...committedLayout(emptyTabStripLayout()),
      landingComposerHandoffs: new Map(),

      replaceLayoutForTransaction: (layout, composerHandoff) => {
        set((state) => ({
          version: layout.version,
          items: layout.items,
          activeItemId: layout.activeItemId,
          systemTabs: layout.systemTabs,
          activationHistory: layout.activationHistory,
          customizations: layout.customizations,
          groups: layout.groups,
          landingComposerHandoffs:
            composerHandoff === null
              ? state.landingComposerHandoffs
              : new Map(state.landingComposerHandoffs).set(
                  composerHandoff.destination.viewTabId,
                  composerHandoff,
                ),
        }));
      },

      finalizeTransactionLayout: () => {
        set((state) => {
          const layout = committedLayout({
            version: 2,
            items: state.items,
            activeItemId: state.activeItemId,
            systemTabs: state.systemTabs,
            activationHistory: state.activationHistory,
            customizations: state.customizations,
            groups: state.groups,
          });
          const handoffs = state.landingComposerHandoffs;
          if (handoffs.size === 0) return layout;
          const openEpicTabIds = new Set(
            layout.stripOrder
              .filter((ref) => ref.kind === "epic")
              .map((ref) => ref.id),
          );
          const retained = [...handoffs].filter(([tabId]) =>
            openEpicTabIds.has(tabId),
          );
          return retained.length === handoffs.size
            ? layout
            : { ...layout, landingComposerHandoffs: new Map(retained) };
        });
      },

      forgetLandingComposerHandoff: (handoff) => {
        const current = get().landingComposerHandoffs;
        const { viewTabId } = handoff.destination;
        if (current.get(viewTabId) !== handoff) return;
        const handoffs = new Map(current);
        handoffs.delete(viewTabId);
        set({ landingComposerHandoffs: handoffs });
      },

      ensurePresent: (ref) => {
        set((state) =>
          committedLayout(createLayoutItem(layoutFromState(state), ref)),
        );
      },

      dropRef: (ref) => {
        if (isTabStructurallyLocked(ref)) return;
        set((state) =>
          committedLayout(
            removeLayoutRef(layoutFromState(state), ref, isHomeTabEnabled()),
          ),
        );
      },

      setStripOrder: (refs) => {
        set((state) =>
          committedLayout(reconcileLayoutRefs(layoutFromState(state), refs)),
        );
      },

      moveRef: (ref, targetIndex) => {
        set((state) => {
          const item = findStripItemForRef(layoutFromState(state), ref);
          if (item === null) return state;
          if (itemContainsStructurallyLockedRef(item)) return state;
          return committedLayout(
            reorderStripItem(layoutFromState(state), {
              itemId: item.id,
              targetIndex,
            }),
          );
        });
      },

      openSystemTab: ({ kind, name, lastPath }) => {
        set((state) => {
          const existing = state.systemTabs[kind];
          const resolvedLastPath = lastPath ?? existing?.lastPath ?? null;
          const systemTabs: SystemTabs = {
            ...state.systemTabs,
            [kind]: { id: kind, kind, name, lastPath: resolvedLastPath },
          };
          const layout = createLayoutItem(
            { ...layoutFromState(state), systemTabs },
            { kind, id: kind },
          );
          return committedLayout(layout);
        });
      },

      rememberSystemTabPath: (kind, path) => {
        set((state) => {
          const existing = state.systemTabs[kind];
          if (existing === null || existing.lastPath === path) return state;
          return committedLayout({
            ...layoutFromState(state),
            systemTabs: {
              ...state.systemTabs,
              [kind]: { ...existing, lastPath: path },
            },
          });
        });
      },

      closeSystemTab: (kind) => {
        set((state) =>
          committedLayout({
            ...removeLayoutRef(
              layoutFromState(state),
              { kind, id: kind },
              isHomeTabEnabled(),
            ),
            systemTabs: { ...state.systemTabs, [kind]: null },
          }),
        );
      },

      pair: (args) => {
        set((state) =>
          committedLayout(
            pairLayoutRefs(layoutFromState(state), args, canSplitRef),
          ),
        );
      },

      createEmptySplit: (args) => {
        set((state) =>
          committedLayout(
            createEmptySplit(layoutFromState(state), args, canSplitRef),
          ),
        );
      },

      replaceFillableSide: (args) => {
        set((state) =>
          committedLayout(
            replaceFillableSide(layoutFromState(state), args, canSplitRef),
          ),
        );
      },

      focusRef: (ref) => {
        set((state) =>
          committedLayout(focusLayoutRef(layoutFromState(state), ref)),
        );
      },

      focusSplitSide: (args) => {
        set((state) =>
          committedLayout(focusSplitSide(layoutFromState(state), args)),
        );
      },

      resizeSplit: (args) => {
        set((state) =>
          committedLayout(resizeSplit(layoutFromState(state), args)),
        );
      },

      swapSplitSides: (splitId) => {
        set((state) => {
          const layout = layoutFromState(state);
          const item = layout.items.find(
            (candidate) =>
              candidate.kind === "split" && candidate.id === splitId,
          );
          if (item !== undefined && itemContainsStructurallyLockedRef(item)) {
            return state;
          }
          return committedLayout(swapSplitSides(layout, splitId));
        });
      },

      separateSplit: (splitId) => {
        set((state) => {
          const layout = layoutFromState(state);
          const item = layout.items.find(
            (candidate) =>
              candidate.kind === "split" && candidate.id === splitId,
          );
          if (item !== undefined && itemContainsStructurallyLockedRef(item)) {
            return state;
          }
          return committedLayout(separateSplit(layout, splitId));
        });
      },

      replaceRef: (args) => {
        set((state) =>
          committedLayout(replaceLayoutRef(layoutFromState(state), args)),
        );
      },

      reorderItem: (args) => {
        set((state) => {
          const layout = layoutFromState(state);
          const item = layout.items.find(
            (candidate) => candidate.id === args.itemId,
          );
          if (item !== undefined && itemContainsStructurallyLockedRef(item)) {
            return state;
          }
          return committedLayout(reorderStripItem(layout, args));
        });
      },

      setTabCustomization: (ref, patch) => {
        set((state) => {
          const layout = layoutFromState(state);
          const item = findStripItemForRef(layout, ref);
          if (item === null || itemContainsStructurallyLockedRef(item))
            return state;
          const key = tabRefKey(ref);
          const customizations = {
            ...layout.customizations,
            [key]: {
              ...(layout.customizations?.[key] ?? DEFAULT_TAB_CUSTOMIZATION),
              ...patch,
            },
          };
          return committedLayout({ ...layout, customizations });
        });
      },

      setTabGroup: (ref, groupId) => {
        set((state) => {
          const layout = layoutFromState(state);
          const item = findStripItemForRef(layout, ref);
          if (item === null || itemContainsStructurallyLockedRef(item))
            return state;
          return committedLayout(setLayoutTabGroup(layout, ref, groupId));
        });
      },

      setGroupCollapsed: (groupId, collapsed) => {
        set((state) => {
          const group = state.groups?.[groupId];
          if (group === undefined) return state;
          return committedLayout({
            ...layoutFromState(state),
            groups: { ...state.groups, [groupId]: { ...group, collapsed } },
          });
        });
      },

      repair: () => {
        set((state) => committedLayout(layoutFromState(state)));
      },
    }),
    {
      ...basePersistOptions(TABS_PERSIST_KEY),
      version: 2,
      storage: createJSONStorage(() => tabsStorage),
      partialize: (state): PersistedTabsStoreState =>
        committedLayout(
          withoutSampleWorkspace(layoutFromState(state), isHomeTabEnabled()),
        ),
      migrate: (persisted) => migrateTabsPersistedStorageState(persisted),
      merge: (persisted, current) => ({
        ...current,
        ...migrateTabsPersistedState(persisted),
      }),
    },
  ),
);

/**
 * The store's current state read as a `PersistedTabStripLayout`, for callers
 * that only need to ask the layout helpers a question.
 *
 * One exported reader rather than a literal per call site: these fields ARE
 * the layout contract, so a copy that misses a future field keeps compiling
 * while quietly answering against a shape the store no longer produces.
 *
 * Deliberately the plain projection - `layoutFromState` above additionally
 * rebuilds from a directly-seeded `stripOrder`, and the coordinator's
 * `currentLayout` does the same keyed on transaction depth. Both of those are
 * write-path compatibility concerns; a read-only caller must not inherit them.
 */
export function readTabStripLayout(): PersistedTabStripLayout {
  const state = useTabsStore.getState();
  return {
    version: 2,
    items: state.items,
    activeItemId: state.activeItemId,
    systemTabs: state.systemTabs,
    activationHistory: state.activationHistory,
    customizations: state.customizations,
    groups: state.groups,
  };
}

// Reconciliation install lives in `WindowsBridgeProvider` so the hydration
// gate's ready-promise can be set up before subscriptions fire.
