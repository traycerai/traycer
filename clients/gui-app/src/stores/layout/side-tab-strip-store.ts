import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_PX,
  SIDE_STRIP_MIN_WIDTH_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import {
  TASK_LIST_GROUPINGS,
  type TaskListGroupBy,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import {
  steerStripFold,
  stripIsFolded,
  useRailFoldStore,
} from "@/stores/layout/rail-fold-store";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";

/**
 * The vertical tab strip's width and collapsed state. Global across windows
 * and persisted outside the layout arrangement: resizing the strip is not a
 * layout change, so it takes no part in presets or undo.
 */
export interface SideTabStripState {
  readonly widthPx: number;
  readonly collapsed: boolean;
  /** How the task list is grouped on this device; "none" draws one flat list. */
  readonly groupBy: TaskListGroupBy;
  /**
   * The task list's folded sections, by section key (an environment's,
   * "Shared"'s, or an ownership's). A section that is not here is
   * open.
   */
  readonly foldedSectionKeys: readonly string[];
  /** Clamped to the strip's minimum and maximum. */
  readonly setWidthPx: (widthPx: number) => void;
  /**
   * The person's collapse or expand. While the window folds the strip for room
   * it answers that fold and leaves the saved choice alone, except that opening
   * a strip saved as collapsed saves it open.
   */
  readonly setCollapsed: (collapsed: boolean) => void;
  readonly setGroupBy: (groupBy: TaskListGroupBy) => void;
  readonly setSectionFolded: (key: string, folded: boolean) => void;
  /** Back to the default width. */
  readonly resetWidth: () => void;
  /**
   * A handle drag's live layout (F9): the collapsed state the strip draws
   * while a drag holds it on the other side of the snap point from
   * `collapsed`, else `null`. Transient: never persisted, so the release is
   * still the one write that stores the drag.
   */
  readonly dragCollapsed: boolean | null;
  readonly setDragCollapsed: (dragCollapsed: boolean | null) => void;
}

const SIDE_TAB_STRIP_PERSIST_KEY = persistKey(STORE_KEYS.sideTabStrip);

/** A width inside the strip's range; anything that is not a finite number is the default. */
export function clampSideStripWidth(widthPx: number): number {
  if (!Number.isFinite(widthPx)) return SIDE_STRIP_DEFAULT_WIDTH_PX;
  return Math.min(
    SIDE_STRIP_MAX_WIDTH_PX,
    Math.max(SIDE_STRIP_MIN_WIDTH_PX, widthPx),
  );
}

function persistedField(persistedState: unknown, field: string): unknown {
  if (persistedState === null || typeof persistedState !== "object") {
    return undefined;
  }
  return Reflect.get(persistedState, field);
}

function persistedIdList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && !ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

function persistedGroupBy(value: unknown): TaskListGroupBy {
  return TASK_LIST_GROUPINGS.find((groupBy) => groupBy === value) ?? "none";
}

export const useSideTabStripStore = create<SideTabStripState>()(
  persistRouted(
    (set, get) => ({
      widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
      collapsed: false,
      groupBy: "none",
      foldedSectionKeys: [],
      setWidthPx: (widthPx) => {
        set({ widthPx: clampSideStripWidth(widthPx) });
      },
      setCollapsed: (collapsed) => {
        const answersFold = steerStripFold(!collapsed);
        if (answersFold && (collapsed || !get().collapsed)) return;
        set({ collapsed });
      },
      setGroupBy: (groupBy) => {
        set({ groupBy });
      },
      setSectionFolded: (key, folded) => {
        withPreferenceOperation(
          {
            kind: folded ? "list-add" : "list-remove",
            list: "folded-sections",
            item: key,
          },
          () =>
            set((state) => {
              const current = state.foldedSectionKeys;
              if (current.includes(key) === folded) return state;
              return {
                foldedSectionKeys: folded
                  ? [...current, key]
                  : current.filter((entry) => entry !== key),
              };
            }),
        );
      },
      resetWidth: () => {
        set({ widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX });
      },
      dragCollapsed: null,
      setDragCollapsed: (dragCollapsed) => {
        set({ dragCollapsed });
      },
    }),
    {
      ...basePersistOptions(SIDE_TAB_STRIP_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({
        widthPx: state.widthPx,
        collapsed: state.collapsed,
        groupBy: state.groupBy,
        foldedSectionKeys: state.foldedSectionKeys,
      }),
      // Field by field: a record from another build, or hand-edited storage,
      // cannot put an out-of-range width, a non-boolean flag or a grouping
      // the list has no name for in the store.
      // A payload from before the list existed has none of the list fields, so
      // those stay at their defaults and the old width still loads. The folds
      // an older build kept for its Factories and Tasks headings name no
      // section now and are not read.
      merge: (persistedState, currentState) => {
        const widthPx = persistedField(persistedState, "widthPx");
        const collapsed = persistedField(persistedState, "collapsed");
        return {
          ...currentState,
          widthPx:
            typeof widthPx === "number"
              ? clampSideStripWidth(widthPx)
              : SIDE_STRIP_DEFAULT_WIDTH_PX,
          collapsed: collapsed === true,
          groupBy: persistedGroupBy(persistedField(persistedState, "groupBy")),
          foldedSectionKeys: persistedIdList(
            persistedField(persistedState, "foldedSectionKeys"),
          ),
        };
      },
    },
  ),
);

/** Another window's resize or collapse reaches this one live. */
installCrossWindowRehydrate(useSideTabStripStore, SIDE_TAB_STRIP_PERSIST_KEY);

/**
 * Whether the strip is drawn collapsed: a live handle drag's layout, else the
 * stored flag or a fold for room. Everything that draws the strip reads this,
 * so its parts switch together at the crossing.
 */
export function useSideStripCollapsed(): boolean {
  const folded = useRailFoldStore(stripIsFolded);
  return useSideTabStripStore(
    (state) => state.dragCollapsed ?? (state.collapsed || folded),
  );
}

/** {@link useSideStripCollapsed} at rest, for a handler that acts on it. */
export function sideStripCollapsedAtRest(): boolean {
  return (
    useSideTabStripStore.getState().collapsed ||
    stripIsFolded(useRailFoldStore.getState())
  );
}
