import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { create } from "zustand";
import {
  CHAT_OWNERSHIP,
  type ChatOwnershipFilter,
  type ChatArchiveVisibility,
  DEFAULT_CHAT_ARCHIVE_VISIBILITY,
  isChatArchiveVisibility,
  type ChatFilter,
  EMPTY_CHAT_FILTER,
  isChatFilterActive,
  normalizeChatFilter,
  LEFT_PANEL_MIGRATION,
  DEFAULT_SIDEBAR_WIDTH_PX,
} from "./left-panel-persisted";
export {
  DEFAULT_SIDEBAR_WIDTH_PX,
  CHAT_OWNERSHIP,
  type ChatOwnershipFilter,
  CHAT_ARCHIVE_VISIBILITY,
  type ChatArchiveVisibility,
  DEFAULT_CHAT_ARCHIVE_VISIBILITY,
  type ChatFilter,
  EMPTY_CHAT_FILTER,
  isChatFilterActive,
  migrateLeftPanelPersistedState,
} from "./left-panel-persisted";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { panelVisibilityOverridesFromValues } from "@/lib/layout/rail";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import { retainLegacyLayoutFields } from "@/lib/layout/legacy-layout-records";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  currentMaxRailNaturalWidthPx,
  useMaxRailNaturalWidthPx,
} from "@/stores/epics/sidebar-rail-width-store";
import {
  isLeftPanelId,
  isRailPanelId,
  type LeftPanelId,
  type RailPanelId,
  type PanelVisibilityOverrideById,
} from "@/lib/left-panel-ids";
import {
  isBotsSort,
  sameBotsOrdering,
  type BotsOrdering,
} from "@/lib/bots-in-tasks/bots-ordering";
import {
  DEFAULT_SORT_MODE,
  isDefaultSort,
  SORT_DIRECTION,
  type SortDirection,
  type SortField,
  type SortMode,
} from "@/lib/epic-sort";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";

// The two panels that own a root-create affordance and a reparent drop target
// (the chat/agent tree and the artifact tree). Kept as a runtime tuple so DnD
// data guards can validate the `panelId` carried on a `sidebar-reparent-*`
// target without re-listing the slugs.
export const ROOT_CREATE_PANEL_IDS = ["chats", "artifacts"] as const;
export type RootCreatePanelId = (typeof ROOT_CREATE_PANEL_IDS)[number];

export function chatFilterCount(filter: ChatFilter): number {
  return filter.ownership === CHAT_OWNERSHIP.All ? 0 : 1;
}

export function matchesChatOwnershipFilter(
  isOwnedByViewer: boolean,
  ownership: ChatOwnershipFilter,
): boolean {
  if (ownership === CHAT_OWNERSHIP.All) return true;
  return ownership === CHAT_OWNERSHIP.Mine ? isOwnedByViewer : !isOwnedByViewer;
}

// Sort is per task and panel. Only non-default modes
// persist; a default ("Last updated", descending) restores as the shared
// DEFAULT_SORT_MODE so a reload shows the projector's canonical order.
export const EMPTY_CHAT_SORT: SortMode = DEFAULT_SORT_MODE;
const NO_ARTIFACT_KINDS: readonly EpicArtifactKind[] = [];
export const EMPTY_ARTIFACT_SORT: SortMode = DEFAULT_SORT_MODE;

export function isSortModeActive(mode: SortMode): boolean {
  return !isDefaultSort(mode);
}

export function flipDirection(direction: SortDirection): SortDirection {
  return direction === SORT_DIRECTION.Asc
    ? SORT_DIRECTION.Desc
    : SORT_DIRECTION.Asc;
}

function getFilterOrEmpty<T>(
  byEpicId: Readonly<Record<string, T>>,
  epicId: string,
  empty: T,
): T {
  return Object.hasOwn(byEpicId, epicId) ? byEpicId[epicId] : empty;
}

/**
 * The panel a tab opens on, and the one a stored panel this build no longer
 * draws (the Workers panel, `chats`) reads as: Bots, which lists the workers.
 */
export const DEFAULT_LEFT_PANEL_ID: RailPanelId = "bots";

// ─── Sidebar width (global) ────────────────────────────────────────────────
// One persisted px width shared by every epic tab: the sidebar is a single
// hoisted app-level surface (see `epic-sidebar-column.tsx`), so its width is a
// user layout preference like the rail's own order, not per-tab view chrome.
// Bounds ported from paseo's panel store; the resize handle additionally caps
// the live drag at half the layout row so the canvas always keeps space.
export const MIN_SIDEBAR_WIDTH_PX = 200;
export const MAX_SIDEBAR_WIDTH_PX = 600;

export function clampSidebarWidthPx(widthPx: number): number {
  if (!Number.isFinite(widthPx)) return DEFAULT_SIDEBAR_WIDTH_PX;
  return Math.min(
    MAX_SIDEBAR_WIDTH_PX,
    Math.max(MIN_SIDEBAR_WIDTH_PX, Math.round(widthPx)),
  );
}

/**
 * `MIN_SIDEBAR_WIDTH_PX` widened by whichever mounted tab's rail currently
 * needs the most room (`sidebar-rail-width-store.ts`), capped at the same
 * ceiling a manual drag already respects - a rail with enough panels to
 * outgrow it scrolls internally rather than pushing the sidebar past the
 * width the rest of the layout was sized for.
 */
export function dynamicMinSidebarWidthPx(): number {
  return Math.min(
    MAX_SIDEBAR_WIDTH_PX,
    Math.max(MIN_SIDEBAR_WIDTH_PX, currentMaxRailNaturalWidthPx()),
  );
}

export interface LeftPanelRootCreatePending {
  readonly name: string;
}

export interface LeftPanelAcknowledgedRootCreatePending {
  readonly id: string;
  readonly name: string;
}

type RootCreatePendingByPanel<T> = Readonly<
  Partial<Record<string, Readonly<Partial<Record<RootCreatePanelId, T>>>>>
>;

type PanelSectionCollapsedByPanelId = Readonly<
  Partial<Record<LeftPanelId, boolean>>
>;
type PanelSectionWeightsByPanelId = Readonly<
  Partial<Record<LeftPanelId, number>>
>;

interface LeftPanelStore {
  readonly commentsActiveByTabId: Readonly<Record<string, boolean>>;
  readonly activePanelIdByTabId: Readonly<Record<string, RailPanelId>>;
  readonly mainCollapsedByTabId: Readonly<Record<string, boolean>>;
  readonly sidebarWidthPx: number;
  /**
   * Per-section collapse, obeyed wherever the desktop column draws the panel,
   * alone or stacked. A collapsed section hands its space to the open ones;
   * with none open the body is empty under the headers, whose chevrons open
   * them again. Collapsing the whole sidebar is separate:
   * {@link LeftPanelStore.mainCollapsedByTabId}.
   */
  readonly panelSectionCollapsedByPanelId: PanelSectionCollapsedByPanelId;
  /**
   * How a stacked pair splits the body, as a weight per panel.
   *
   * Arbitrary-sum numbers rather than a fraction, and keyed by panel rather
   * than by stack, because that is the shape the SHIPPED build wrote and it is
   * still in users' records: keeping it means a dogfooder who dragged the
   * handle to give Artifacts two thirds of the column gets that split back
   * with no migration at all.
   */
  readonly panelSectionWeightsByPanelId: PanelSectionWeightsByPanelId;
  readonly commentsPanelRevealedByTabId: Readonly<Record<string, boolean>>;
  readonly localRootCreatePendingByEpicPanel: RootCreatePendingByPanel<LeftPanelRootCreatePending>;
  readonly acknowledgedRootCreatePendingByEpicPanel: RootCreatePendingByPanel<LeftPanelAcknowledgedRootCreatePending>;
  readonly chatFilterByEpicId: Readonly<Record<string, ChatFilter>>;
  /**
   * Per-epic archive visibility for the Agents panel. Deliberately NOT a field
   * on {@link ChatFilter}: `isChatFilterActive` drives the visible-id set that
   * `mergeForcedExpanded` force-expands, so folding this in would expand the
   * entire tree whenever the archive view changes.
   */
  readonly chatArchiveVisibilityByEpicId: Readonly<
    Record<string, ChatArchiveVisibility>
  >;
  readonly chatSortByEpicId: Readonly<Record<string, SortMode>>;
  // Type narrows the current session's results. Only the tree order persists.
  readonly artifactKindsByEpicId: Readonly<
    Record<string, readonly EpicArtifactKind[]>
  >;
  readonly artifactSortByEpicId: Readonly<Record<string, SortMode>>;
  /** An explicit null keeps the task in Custom even when the default is a sort. */
  readonly botsOrderingByEpicId: Readonly<Record<string, BotsOrdering>>;

  readonly getActivePanelId: (tabId: string) => RailPanelId;
  readonly setActivePanelId: (tabId: string, panelId: RailPanelId) => void;
  readonly setActivePanelIdAndExpand: (
    tabId: string,
    panelId: RailPanelId,
  ) => void;
  readonly copyTabState: (sourceTabId: string, targetTabId: string) => void;

  readonly isMainCollapsed: (tabId: string) => boolean;
  readonly setMainCollapsed: (tabId: string, collapsed: boolean) => void;
  readonly toggleMainCollapsed: (tabId: string) => void;
  readonly setSidebarWidthPx: (widthPx: number) => void;
  readonly togglePanelSectionCollapsed: (panelId: LeftPanelId) => void;
  readonly setPanelSectionWeights: (
    weights: ReadonlyArray<{ panelId: LeftPanelId; weight: number }>,
  ) => void;

  readonly isCommentsPanelRevealed: (tabId: string) => boolean;
  readonly revealCommentsPanel: (tabId: string) => void;

  readonly getLocalRootCreatePending: (
    epicId: string,
    panelId: RootCreatePanelId,
  ) => LeftPanelRootCreatePending | null;
  readonly setLocalRootCreatePending: (
    epicId: string,
    panelId: RootCreatePanelId,
    name: string,
  ) => void;
  readonly clearLocalRootCreatePending: (
    epicId: string,
    panelId: RootCreatePanelId,
  ) => void;
  readonly getAcknowledgedRootCreatePending: (
    epicId: string,
    panelId: RootCreatePanelId,
  ) => LeftPanelAcknowledgedRootCreatePending | null;
  readonly setAcknowledgedRootCreatePending: (
    epicId: string,
    panelId: RootCreatePanelId,
    id: string,
    name: string,
  ) => void;
  readonly clearAcknowledgedRootCreatePending: (
    epicId: string,
    panelId: RootCreatePanelId,
  ) => void;

  readonly setChatOwnership: (
    epicId: string,
    ownership: ChatOwnershipFilter,
  ) => void;
  readonly clearChatFilter: (epicId: string) => void;
  readonly setChatArchiveVisibility: (
    epicId: string,
    visibility: ChatArchiveVisibility,
  ) => void;
  readonly setChatSortField: (epicId: string, field: SortField) => void;
  readonly toggleChatSortDirection: (epicId: string) => void;
  readonly resetChatView: (epicId: string) => void;
  readonly setArtifactSortField: (epicId: string, field: SortField) => void;
  readonly toggleArtifactSortDirection: (epicId: string) => void;
  readonly toggleArtifactKind: (epicId: string, kind: EpicArtifactKind) => void;
  readonly clearArtifactTypeFilter: (epicId: string) => void;
  readonly resetArtifactView: (epicId: string) => void;
  /** Sorts the task's Bots list, or returns it to Custom with `null`. */
  readonly setBotsOrdering: (epicId: string, ordering: BotsOrdering) => void;
}

const PERSIST_KEY = persistKey(STORE_KEYS.leftPanel);

function getPersistedPanelSectionCollapsed(
  collapsedByPanelId: PanelSectionCollapsedByPanelId,
): PanelSectionCollapsedByPanelId {
  return Object.entries(collapsedByPanelId).reduce<
    Partial<Record<LeftPanelId, boolean>>
  >((next, [panelId, collapsed]) => {
    if (isLeftPanelId(panelId) && collapsed) next[panelId] = true;
    return next;
  }, {});
}

// Following a comment temporarily covers the tab's saved panel. A rehydrate
// can replace that saved choice without dismissing the open Comments panel.
function activePanel(state: LeftPanelStore, tabId: string): RailPanelId {
  return state.commentsActiveByTabId[tabId]
    ? "comments"
    : (state.activePanelIdByTabId[tabId] ?? DEFAULT_LEFT_PANEL_ID);
}

function selectPanel(
  state: LeftPanelStore,
  tabId: string,
  panelId: RailPanelId,
) {
  const comments = panelId === "comments";
  return {
    activePanelIdByTabId: comments
      ? state.activePanelIdByTabId
      : { ...state.activePanelIdByTabId, [tabId]: panelId },
    commentsActiveByTabId: {
      ...state.commentsActiveByTabId,
      [tabId]: comments,
    },
  };
}

function mergeLeftPanelPersistedState(
  persistedState: unknown,
  currentState: LeftPanelStore,
): LeftPanelStore {
  if (!isRecord(persistedState)) return currentState;
  const merged: LeftPanelStore = { ...currentState, ...persistedState };
  return {
    ...merged,
    artifactKindsByEpicId: currentState.artifactKindsByEpicId,
    activePanelIdByTabId: storedActivePanelIds(merged.activePanelIdByTabId),
    panelSectionCollapsedByPanelId: retiredThreadsOpen(
      merged.activePanelIdByTabId,
    )
      ? botsSectionExpanded(merged.panelSectionCollapsedByPanelId)
      : merged.panelSectionCollapsedByPanelId,
  };
}

/** Whether a stored tab had the retired Threads panel open. */
function retiredThreadsOpen(stored: unknown): boolean {
  return (
    isRecord(stored) &&
    Object.values(stored).some((panelId) => panelId === "threads")
  );
}

/**
 * The sections' folds with Bots unfolded: a tab that had Threads open now
 * opens on Bots, whose threads it lists, so Bots must show its list even where
 * the person had folded it in a stack. Every other section keeps its fold.
 */
function botsSectionExpanded(
  collapsed: PanelSectionCollapsedByPanelId,
): PanelSectionCollapsedByPanelId {
  if (!isRecord(collapsed) || collapsed.bots !== true) return collapsed;
  const next: Partial<Record<LeftPanelId, boolean>> = { ...collapsed };
  delete next.bots;
  return next;
}

/**
 * A stored tab-to-panel map as this build draws it: a panel it no longer has
 * on the rail (`chats`, the Workers panel, and `threads`, the Threads panel,
 * whose threads Bots lists under each bot) reads as the default, Bots, and an
 * id it does not know, or a map that is not one, is dropped.
 */
function storedActivePanelIds(stored: unknown): Record<string, RailPanelId> {
  const byTabId: Record<string, RailPanelId> = {};
  if (!isRecord(stored)) return byTabId;
  for (const [tabId, panelId] of Object.entries(stored)) {
    if (isRailPanelId(panelId) && panelId !== "comments")
      byTabId[tabId] = panelId;
    else if (panelId === "chats" || panelId === "threads")
      byTabId[tabId] = DEFAULT_LEFT_PANEL_ID;
  }
  return byTabId;
}

/**
 * What a tab with no collapse record of its own reads: the layout's
 * "Collapsed in new tasks" preference (`arrangement.sidebarStartCollapsed`).
 * A tab the user has collapsed or expanded keeps its own entry, whichever way
 * it went - which is why `mainCollapsedByTabId` persists `false` as well as
 * `true`: an expanded tab is a decision only while the fallback can say
 * otherwise.
 */
function defaultMainCollapsed(): boolean {
  return useLayoutStore.getState().arrangement.sidebarStartCollapsed;
}

function mainCollapsedOf(
  mainCollapsedByTabId: Readonly<Record<string, boolean>>,
  tabId: string,
): boolean {
  return mainCollapsedByTabId[tabId] ?? defaultMainCollapsed();
}

/** `byTabId` with `targetTabId`'s record set to `record`, or removed for `null`. */
function copiedActivePanel(
  byTabId: Readonly<Record<string, RailPanelId>>,
  targetTabId: string,
  record: RailPanelId | null,
): Readonly<Record<string, RailPanelId>> {
  if (record !== null) return { ...byTabId, [targetTabId]: record };
  const next = { ...byTabId };
  delete next[targetTabId];
  return next;
}

/** The target holding exactly the source's record: its value, or no entry. */
function copiedMainCollapsed(
  mainCollapsedByTabId: Readonly<Record<string, boolean>>,
  sourceTabId: string,
  targetTabId: string,
): Readonly<Record<string, boolean>> {
  const next = { ...mainCollapsedByTabId };
  if (Object.hasOwn(mainCollapsedByTabId, sourceTabId)) {
    next[targetTabId] = mainCollapsedByTabId[sourceTabId];
  } else {
    delete next[targetTabId];
  }
  return next;
}

// Persist only active filters so localStorage doesn't accumulate empty entries.
function filterActiveByEpic<T>(
  byEpicId: Readonly<Record<string, T>>,
  isActive: (value: T) => boolean,
): Readonly<Record<string, T>> {
  return Object.entries(byEpicId).reduce<Record<string, T>>(
    (acc, [epicId, value]) => {
      if (isActive(value)) acc[epicId] = value;
      return acc;
    },
    {},
  );
}

/**
 * The rail regions' show/hide, for this store's OWN activation guard.
 *
 * A read, deliberately not a write: the rail's shape belongs to the layout
 * store and `lib/layout/rail-view.ts` owns the writers. What this
 * store still needs to know is which panels a user has switched off, because
 * it must not make one of them the active panel.
 */
function currentPanelVisibilityOverrides(): PanelVisibilityOverrideById {
  const state = useLayoutStore.getState();
  return panelVisibilityOverridesFromValues(
    effectiveLayoutValues(state.basePreset, state.overrides),
  );
}

/**
 * Whether the person switched `panelId` off in the layout: it has no rail
 * icon, so a reveal meant for it lands on a panel that does.
 */
export function isLeftPanelSwitchedOff(panelId: RailPanelId): boolean {
  return currentPanelVisibilityOverrides()[panelId] === false;
}

function setPanelRootPending<T>(
  state: RootCreatePendingByPanel<T>,
  epicId: string,
  panelId: RootCreatePanelId,
  pending: T,
): RootCreatePendingByPanel<T> {
  return {
    ...state,
    [epicId]: {
      ...(state[epicId] ?? {}),
      [panelId]: pending,
    },
  };
}

function clearPanelRootPending<T>(
  state: RootCreatePendingByPanel<T>,
  epicId: string,
  panelId: RootCreatePanelId,
): RootCreatePendingByPanel<T> {
  const currentPanels = state[epicId];
  if (currentPanels === undefined) return state;
  if (!Object.hasOwn(currentPanels, panelId)) return state;
  const nextPanels = { ...currentPanels };
  delete nextPanels[panelId];
  if (Object.keys(nextPanels).length === 0) {
    const nextState = { ...state };
    delete nextState[epicId];
    return nextState;
  }
  return { ...state, [epicId]: nextPanels };
}

function getPanelRootPending<T>(
  state: RootCreatePendingByPanel<T>,
  epicId: string,
  panelId: RootCreatePanelId,
): T | null {
  const currentPanels = state[epicId];
  if (currentPanels === undefined) return null;
  return currentPanels[panelId] ?? null;
}

export const useLeftPanelStore = create<LeftPanelStore>()(
  persistRouted(
    (set, get) => ({
      activePanelIdByTabId: {},
      commentsActiveByTabId: {},
      mainCollapsedByTabId: {},
      sidebarWidthPx: DEFAULT_SIDEBAR_WIDTH_PX,
      panelSectionCollapsedByPanelId: {},
      panelSectionWeightsByPanelId: {},
      commentsPanelRevealedByTabId: {},
      localRootCreatePendingByEpicPanel: {},
      acknowledgedRootCreatePendingByEpicPanel: {},
      chatFilterByEpicId: {},
      chatArchiveVisibilityByEpicId: {},
      chatSortByEpicId: {},
      artifactSortByEpicId: {},
      botsOrderingByEpicId: {},
      artifactKindsByEpicId: {},

      getActivePanelId: (tabId) => activePanel(get(), tabId),

      setActivePanelId: (tabId, panelId) => {
        set((state) => {
          // Recorded even when it is the default: the phone's drawer opens a
          // task with no record on the rail's first panel instead.
          if (
            (state.commentsActiveByTabId[tabId]
              ? "comments"
              : state.activePanelIdByTabId[tabId]) === panelId
          )
            return state;
          return selectPanel(state, tabId, panelId);
        });
      },

      setActivePanelIdAndExpand: (tabId, panelId) => {
        // A panel the user explicitly switched off never becomes the active
        // one: it has no rail icon, and the column would fall back to a
        // different panel than the one asked for. Only an explicit `false`
        // blocks: a presence-gated panel that is merely absent is not a user
        // decision, and its own reveal path (`revealCommentsPanel`) makes it
        // visible in the same turn.
        const switchedOff = isLeftPanelSwitchedOff(panelId);
        set((state) => {
          const currentPanelId = activePanel(state, tabId);
          const currentCollapsed = mainCollapsedOf(
            state.mainCollapsedByTabId,
            tabId,
          );
          // Focusing a panel un-collapses its SECTION too, which is what
          // makes clicking either icon of a stacked pair open the stack with
          // that panel showing (L-167) - and the way back out of a section
          // the user collapsed and then navigated to.
          const sectionCollapsed =
            !switchedOff &&
            (state.panelSectionCollapsedByPanelId[panelId] ?? false);
          const panelChanged = !switchedOff && currentPanelId !== panelId;
          if (!panelChanged && !currentCollapsed && !sectionCollapsed)
            return state;
          return {
            ...(panelChanged && selectPanel(state, tabId, panelId)),
            mainCollapsedByTabId: currentCollapsed
              ? { ...state.mainCollapsedByTabId, [tabId]: false }
              : state.mainCollapsedByTabId,
            panelSectionCollapsedByPanelId: sectionCollapsed
              ? { ...state.panelSectionCollapsedByPanelId, [panelId]: false }
              : state.panelSectionCollapsedByPanelId,
          };
        });
      },

      copyTabState: (sourceTabId, targetTabId) => {
        if (sourceTabId === targetTabId) return;
        set((state) => {
          // The active panel's RECORD is copied too: the phone's drawer opens
          // a view with none on the rail's first panel, so a chosen Workers
          // and no choice at all differ.
          const sourceActivePanelId = Object.hasOwn(
            state.activePanelIdByTabId,
            sourceTabId,
          )
            ? state.activePanelIdByTabId[sourceTabId]
            : null;
          const targetActivePanelId = Object.hasOwn(
            state.activePanelIdByTabId,
            targetTabId,
          )
            ? state.activePanelIdByTabId[targetTabId]
            : null;
          // The RECORD is copied, not the resolved boolean: a source whose
          // explicit choice happens to equal today's "Collapsed in new tasks"
          // fallback must still hand the duplicate that choice, or flipping
          // the preference later would move the duplicate and not the
          // original. A source with no record leaves the target with none,
          // so both keep following the fallback.
          const sourceHasMainCollapsed = Object.hasOwn(
            state.mainCollapsedByTabId,
            sourceTabId,
          );
          const targetHasMainCollapsed = Object.hasOwn(
            state.mainCollapsedByTabId,
            targetTabId,
          );
          const sourceMainCollapsed = state.mainCollapsedByTabId[sourceTabId];
          const sourceCommentsPanelRevealed =
            state.commentsPanelRevealedByTabId[sourceTabId] ?? false;
          const targetCommentsPanelRevealed =
            state.commentsPanelRevealedByTabId[targetTabId] ?? false;
          const activePanelChanged =
            sourceActivePanelId !== targetActivePanelId ||
            state.commentsActiveByTabId[sourceTabId] !==
              state.commentsActiveByTabId[targetTabId];
          const mainCollapseChanged =
            sourceHasMainCollapsed !== targetHasMainCollapsed ||
            (sourceHasMainCollapsed &&
              sourceMainCollapsed !== state.mainCollapsedByTabId[targetTabId]);
          const commentsRevealChanged =
            sourceCommentsPanelRevealed !== targetCommentsPanelRevealed;
          if (
            !activePanelChanged &&
            !mainCollapseChanged &&
            !commentsRevealChanged
          ) {
            return state;
          }
          return {
            commentsActiveByTabId: activePanelChanged
              ? {
                  ...state.commentsActiveByTabId,
                  [targetTabId]:
                    state.commentsActiveByTabId[sourceTabId] ?? false,
                }
              : state.commentsActiveByTabId,
            activePanelIdByTabId: activePanelChanged
              ? copiedActivePanel(
                  state.activePanelIdByTabId,
                  targetTabId,
                  sourceActivePanelId,
                )
              : state.activePanelIdByTabId,
            mainCollapsedByTabId: mainCollapseChanged
              ? copiedMainCollapsed(
                  state.mainCollapsedByTabId,
                  sourceTabId,
                  targetTabId,
                )
              : state.mainCollapsedByTabId,
            commentsPanelRevealedByTabId: commentsRevealChanged
              ? {
                  ...state.commentsPanelRevealedByTabId,
                  [targetTabId]: sourceCommentsPanelRevealed,
                }
              : state.commentsPanelRevealedByTabId,
          };
        });
      },

      isMainCollapsed: (tabId) =>
        mainCollapsedOf(get().mainCollapsedByTabId, tabId),

      setMainCollapsed: (tabId, collapsed) => {
        set((state) => {
          const current = mainCollapsedOf(state.mainCollapsedByTabId, tabId);
          if (current === collapsed) return state;
          return {
            mainCollapsedByTabId: {
              ...state.mainCollapsedByTabId,
              [tabId]: collapsed,
            },
          };
        });
      },

      toggleMainCollapsed: (tabId) => {
        set((state) => ({
          mainCollapsedByTabId: {
            ...state.mainCollapsedByTabId,
            [tabId]: !mainCollapsedOf(state.mainCollapsedByTabId, tabId),
          },
        }));
      },

      setSidebarWidthPx: (widthPx) => {
        set((state) => {
          const next = Math.max(
            clampSidebarWidthPx(widthPx),
            dynamicMinSidebarWidthPx(),
          );
          if (next === state.sidebarWidthPx) return state;
          return { sidebarWidthPx: next };
        });
      },

      togglePanelSectionCollapsed: (panelId) => {
        set((state) => ({
          panelSectionCollapsedByPanelId: {
            ...state.panelSectionCollapsedByPanelId,
            [panelId]: !(
              state.panelSectionCollapsedByPanelId[panelId] ?? false
            ),
          },
        }));
      },

      setPanelSectionWeights: (weights) => {
        set((state) => {
          const next = weights.reduce<PanelSectionWeightsByPanelId>(
            (acc, { panelId, weight }) => {
              const rounded = Math.round(weight * 100) / 100;
              if (acc[panelId] === rounded) return acc;
              return { ...acc, [panelId]: rounded };
            },
            state.panelSectionWeightsByPanelId,
          );
          if (next === state.panelSectionWeightsByPanelId) return state;
          return { panelSectionWeightsByPanelId: next };
        });
      },

      isCommentsPanelRevealed: (tabId) =>
        get().commentsPanelRevealedByTabId[tabId] ?? false,

      revealCommentsPanel: (tabId) => {
        set((state) => {
          if (state.commentsPanelRevealedByTabId[tabId]) return state;
          return {
            commentsPanelRevealedByTabId: {
              ...state.commentsPanelRevealedByTabId,
              [tabId]: true,
            },
          };
        });
      },

      getLocalRootCreatePending: (epicId, panelId) =>
        getPanelRootPending(
          get().localRootCreatePendingByEpicPanel,
          epicId,
          panelId,
        ),

      setLocalRootCreatePending: (epicId, panelId, name) => {
        set((state) => {
          const current = getPanelRootPending(
            state.localRootCreatePendingByEpicPanel,
            epicId,
            panelId,
          );
          if (current?.name === name) return state;
          return {
            localRootCreatePendingByEpicPanel: setPanelRootPending(
              state.localRootCreatePendingByEpicPanel,
              epicId,
              panelId,
              { name },
            ),
          };
        });
      },

      clearLocalRootCreatePending: (epicId, panelId) => {
        set((state) => {
          const next = clearPanelRootPending(
            state.localRootCreatePendingByEpicPanel,
            epicId,
            panelId,
          );
          if (next === state.localRootCreatePendingByEpicPanel) return state;
          return { localRootCreatePendingByEpicPanel: next };
        });
      },

      getAcknowledgedRootCreatePending: (epicId, panelId) =>
        getPanelRootPending(
          get().acknowledgedRootCreatePendingByEpicPanel,
          epicId,
          panelId,
        ),

      setAcknowledgedRootCreatePending: (epicId, panelId, id, name) => {
        set((state) => {
          const current = getPanelRootPending(
            state.acknowledgedRootCreatePendingByEpicPanel,
            epicId,
            panelId,
          );
          if (current?.id === id && current.name === name) return state;
          return {
            acknowledgedRootCreatePendingByEpicPanel: setPanelRootPending(
              state.acknowledgedRootCreatePendingByEpicPanel,
              epicId,
              panelId,
              { id, name },
            ),
          };
        });
      },

      clearAcknowledgedRootCreatePending: (epicId, panelId) => {
        set((state) => {
          const next = clearPanelRootPending(
            state.acknowledgedRootCreatePendingByEpicPanel,
            epicId,
            panelId,
          );
          if (next === state.acknowledgedRootCreatePendingByEpicPanel) {
            return state;
          }
          return { acknowledgedRootCreatePendingByEpicPanel: next };
        });
      },

      setChatOwnership: (epicId, ownership) => {
        set((state) => {
          const current = normalizeChatFilter(
            getFilterOrEmpty(
              state.chatFilterByEpicId,
              epicId,
              EMPTY_CHAT_FILTER,
            ),
          );
          if (current.ownership === ownership) return state;
          const nextFilter: ChatFilter = { ownership };
          const next = { ...state.chatFilterByEpicId };
          if (isChatFilterActive(nextFilter)) next[epicId] = nextFilter;
          else delete next[epicId];
          return { chatFilterByEpicId: next };
        });
      },

      clearChatFilter: (epicId) => {
        set((state) => {
          if (!Object.hasOwn(state.chatFilterByEpicId, epicId)) return state;
          const next = { ...state.chatFilterByEpicId };
          delete next[epicId];
          return { chatFilterByEpicId: next };
        });
      },

      setChatArchiveVisibility: (epicId, visibility) => {
        set((state) => {
          const current =
            state.chatArchiveVisibilityByEpicId[epicId] ??
            DEFAULT_CHAT_ARCHIVE_VISIBILITY;
          if (current === visibility) return state;
          if (visibility === DEFAULT_CHAT_ARCHIVE_VISIBILITY) {
            // Drop the key so the default view leaves no persisted entry.
            const next = { ...state.chatArchiveVisibilityByEpicId };
            delete next[epicId];
            return { chatArchiveVisibilityByEpicId: next };
          }
          return {
            chatArchiveVisibilityByEpicId: {
              ...state.chatArchiveVisibilityByEpicId,
              [epicId]: visibility,
            },
          };
        });
      },

      setChatSortField: (epicId, field) => {
        set((state) => {
          const current = getFilterOrEmpty(
            state.chatSortByEpicId,
            epicId,
            EMPTY_CHAT_SORT,
          );
          if (current.field === field) return state;
          return {
            chatSortByEpicId: {
              ...state.chatSortByEpicId,
              [epicId]: { ...current, field },
            },
          };
        });
      },

      toggleChatSortDirection: (epicId) => {
        set((state) => {
          const current = getFilterOrEmpty(
            state.chatSortByEpicId,
            epicId,
            EMPTY_CHAT_SORT,
          );
          return {
            chatSortByEpicId: {
              ...state.chatSortByEpicId,
              [epicId]: {
                ...current,
                direction: flipDirection(current.direction),
              },
            },
          };
        });
      },

      resetChatView: (epicId) => {
        set((state) => {
          const hasFilter = Object.hasOwn(state.chatFilterByEpicId, epicId);
          const hasArchiveVisibility = Object.hasOwn(
            state.chatArchiveVisibilityByEpicId,
            epicId,
          );
          const hasSort = Object.hasOwn(state.chatSortByEpicId, epicId);
          if (!hasFilter && !hasArchiveVisibility && !hasSort) return state;

          const chatFilterByEpicId = { ...state.chatFilterByEpicId };
          const chatArchiveVisibilityByEpicId = {
            ...state.chatArchiveVisibilityByEpicId,
          };
          const chatSortByEpicId = { ...state.chatSortByEpicId };
          delete chatFilterByEpicId[epicId];
          delete chatArchiveVisibilityByEpicId[epicId];
          delete chatSortByEpicId[epicId];
          return {
            chatFilterByEpicId,
            chatArchiveVisibilityByEpicId,
            chatSortByEpicId,
          };
        });
      },

      setArtifactSortField: (epicId, field) => {
        set((state) => {
          const current = getFilterOrEmpty(
            state.artifactSortByEpicId,
            epicId,
            EMPTY_ARTIFACT_SORT,
          );
          if (current.field === field) return state;
          return {
            artifactSortByEpicId: {
              ...state.artifactSortByEpicId,
              [epicId]: { ...current, field },
            },
          };
        });
      },

      toggleArtifactSortDirection: (epicId) => {
        set((state) => {
          const current = getFilterOrEmpty(
            state.artifactSortByEpicId,
            epicId,
            EMPTY_ARTIFACT_SORT,
          );
          return {
            artifactSortByEpicId: {
              ...state.artifactSortByEpicId,
              [epicId]: {
                ...current,
                direction: flipDirection(current.direction),
              },
            },
          };
        });
      },

      toggleArtifactKind: (epicId, kind) => {
        set((state) => {
          const current = getFilterOrEmpty(
            state.artifactKindsByEpicId,
            epicId,
            NO_ARTIFACT_KINDS,
          );
          // The index accepts a strictly ascending set of kinds.
          const kinds = current.includes(kind)
            ? current.filter((value) => value !== kind)
            : [...current, kind].sort();
          const artifactKindsByEpicId = {
            ...state.artifactKindsByEpicId,
            [epicId]: kinds,
          };
          if (kinds.length === 0) delete artifactKindsByEpicId[epicId];
          return { artifactKindsByEpicId };
        });
      },

      clearArtifactTypeFilter: (epicId) => {
        set((state) => {
          if (!Object.hasOwn(state.artifactKindsByEpicId, epicId)) return state;
          const artifactKindsByEpicId = { ...state.artifactKindsByEpicId };
          delete artifactKindsByEpicId[epicId];
          return { artifactKindsByEpicId };
        });
      },

      resetArtifactView: (epicId) => {
        set((state) => {
          if (
            !Object.hasOwn(state.artifactSortByEpicId, epicId) &&
            !Object.hasOwn(state.artifactKindsByEpicId, epicId)
          )
            return state;

          const artifactSortByEpicId = { ...state.artifactSortByEpicId };
          delete artifactSortByEpicId[epicId];
          const artifactKindsByEpicId = { ...state.artifactKindsByEpicId };
          delete artifactKindsByEpicId[epicId];
          return { artifactSortByEpicId, artifactKindsByEpicId };
        });
      },

      setBotsOrdering: (epicId, ordering) => {
        set((state) => {
          if (
            Object.hasOwn(state.botsOrderingByEpicId, epicId) &&
            (ordering === null
              ? state.botsOrderingByEpicId[epicId] === null
              : sameBotsOrdering(botsOrderingOf(state, epicId), ordering))
          )
            return state;
          return {
            botsOrderingByEpicId: {
              ...state.botsOrderingByEpicId,
              [epicId]: ordering,
            },
          };
        });
      },
    }),
    {
      ...basePersistOptions(PERSIST_KEY),
      ...LEFT_PANEL_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(preferenceStorage, LEFT_PANEL_MIGRATION),
      ),
      partialize: (state) => ({
        ...retainLegacyLayoutFields("leftPanel"),
        activePanelIdByTabId: state.activePanelIdByTabId,
        // Both values, not only `true`: see `defaultMainCollapsed`.
        mainCollapsedByTabId: state.mainCollapsedByTabId,
        sidebarWidthPx: state.sidebarWidthPx,
        // Only the collapsed ones, so an expanded section is the absence of a
        // record rather than a `false` in every user's blob.
        panelSectionCollapsedByPanelId: getPersistedPanelSectionCollapsed(
          state.panelSectionCollapsedByPanelId,
        ),
        panelSectionWeightsByPanelId: state.panelSectionWeightsByPanelId,
        chatFilterByEpicId: filterActiveByEpic(
          state.chatFilterByEpicId,
          isChatFilterActive,
        ),
        chatArchiveVisibilityByEpicId: filterActiveByEpic(
          state.chatArchiveVisibilityByEpicId,
          (visibility) => visibility !== DEFAULT_CHAT_ARCHIVE_VISIBILITY,
        ),
        chatSortByEpicId: filterActiveByEpic(
          state.chatSortByEpicId,
          isSortModeActive,
        ),
        artifactSortByEpicId: filterActiveByEpic(
          state.artifactSortByEpicId,
          isSortModeActive,
        ),
        botsOrderingByEpicId: state.botsOrderingByEpicId,
      }),
      merge: mergeLeftPanelPersistedState,
    },
  ),
);

/**
 * Another window's rail change - a reorder, a group, a hidden panel - reaches
 * this one live. The rehydrate runs this store's `migrate` exactly as a start-up
 * hydration does, so a blob written by an older build is still repaired on the
 * way in.
 */
installCrossWindowRehydrate(useLeftPanelStore, PERSIST_KEY);

export const useEpicLeftPanelStore = useLeftPanelStore;

export function useChatFilter(epicId: string): ChatFilter {
  return useLeftPanelStore((s) =>
    getFilterOrEmpty(s.chatFilterByEpicId, epicId, EMPTY_CHAT_FILTER),
  );
}

/** Archive visibility for this epic's Agents panel. */
export function useChatArchiveVisibility(
  epicId: string,
): ChatArchiveVisibility {
  return useLeftPanelStore((state) => {
    const visibility = state.chatArchiveVisibilityByEpicId[epicId];
    return isChatArchiveVisibility(visibility)
      ? visibility
      : DEFAULT_CHAT_ARCHIVE_VISIBILITY;
  });
}

export function useChatSort(epicId: string): SortMode {
  return useLeftPanelStore((s) =>
    getFilterOrEmpty(s.chatSortByEpicId, epicId, EMPTY_CHAT_SORT),
  );
}

export function useArtifactTypeFilter(
  epicId: string,
): readonly EpicArtifactKind[] {
  return useLeftPanelStore((s) =>
    getFilterOrEmpty(s.artifactKindsByEpicId, epicId, NO_ARTIFACT_KINDS),
  );
}

export function useArtifactSort(epicId: string): SortMode {
  return useLeftPanelStore((s) =>
    getFilterOrEmpty(s.artifactSortByEpicId, epicId, EMPTY_ARTIFACT_SORT),
  );
}

/**
 * The task's Bots ordering as stored: its sort, or `null` for Custom, which
 * is also what an entry this build cannot read counts as.
 */
export function botsOrderingOf(
  state: Pick<LeftPanelStore, "botsOrderingByEpicId">,
  epicId: string,
): BotsOrdering {
  if (!Object.hasOwn(state.botsOrderingByEpicId, epicId)) return null;
  const stored = state.botsOrderingByEpicId[epicId];
  return isBotsSort(stored) ? stored : null;
}

/** No entry follows the layout. An explicit null means Custom. */
export function storedBotsOrdering(
  state: Pick<LeftPanelStore, "botsOrderingByEpicId">,
  epicId: string,
): BotsOrdering | undefined {
  return Object.hasOwn(state.botsOrderingByEpicId, epicId)
    ? botsOrderingOf(state, epicId)
    : undefined;
}

export function useBotsOrdering(epicId: string): BotsOrdering | undefined {
  return useLeftPanelStore((state) => storedBotsOrdering(state, epicId));
}

/** A choice received from another window while a drop was saving wins. */
export function keepDroppedBotsOrdering(
  epicId: string,
  orderingAtDrop: BotsOrdering | undefined,
): void {
  const state = useLeftPanelStore.getState();
  if (sameBotsOrdering(storedBotsOrdering(state, epicId), orderingAtDrop))
    state.setBotsOrdering(epicId, null);
}

export function useActiveLeftPanelId(tabId: string): RailPanelId {
  return useLeftPanelStore((s) => activePanel(s, tabId));
}

/**
 * Both members of a new pair drawn open (L-170).
 *
 * Called wherever a join is MADE - the inspector's row action and the rail's
 * combine drop - rather than wherever one is broken, because that is the one
 * moment the rule can be stated as a fact about the result: a new stack opens
 * with both sections showing.
 *
 * It matters because the flag is per panel and outlives the pair: a collapse
 * made inside an old pair would otherwise come back, persisted, on a rejoin
 * the user made days later.
 */
export function expandJoinedPanelSections(
  first: LeftPanelId,
  second: LeftPanelId,
): void {
  useLeftPanelStore.setState((state) => {
    const collapsed = state.panelSectionCollapsedByPanelId;
    if (collapsed[first] !== true && collapsed[second] !== true) {
      return state;
    }
    return {
      panelSectionCollapsedByPanelId: {
        ...collapsed,
        [first]: false,
        [second]: false,
      },
    };
  });
}

export function useMainPanelCollapsed(tabId: string): boolean {
  const own = useLeftPanelStore((s) =>
    Object.hasOwn(s.mainCollapsedByTabId, tabId)
      ? s.mainCollapsedByTabId[tabId]
      : null,
  );
  const startCollapsed = useLayoutStore(
    (s) => s.arrangement.sidebarStartCollapsed,
  );
  return own ?? startCollapsed;
}

export function useSidebarWidthPx(): number {
  return useLeftPanelStore((s) => s.sidebarWidthPx);
}

/** Reactive counterpart of {@link dynamicMinSidebarWidthPx}. */
export function useMinSidebarWidthPx(): number {
  return Math.min(
    MAX_SIDEBAR_WIDTH_PX,
    Math.max(MIN_SIDEBAR_WIDTH_PX, useMaxRailNaturalWidthPx()),
  );
}

export function useCommentsPanelRevealed(tabId: string): boolean {
  return useLeftPanelStore(
    (s) => s.commentsPanelRevealedByTabId[tabId] ?? false,
  );
}

export function useLocalRootCreatePending(
  epicId: string,
  panelId: RootCreatePanelId,
): LeftPanelRootCreatePending | null {
  return useLeftPanelStore(
    (s) => s.localRootCreatePendingByEpicPanel[epicId]?.[panelId] ?? null,
  );
}

export function useAcknowledgedRootCreatePending(
  epicId: string,
  panelId: RootCreatePanelId,
): LeftPanelAcknowledgedRootCreatePending | null {
  return useLeftPanelStore(
    (s) =>
      s.acknowledgedRootCreatePendingByEpicPanel[epicId]?.[panelId] ?? null,
  );
}
