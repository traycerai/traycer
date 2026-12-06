import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_PX,
  SIDE_STRIP_MIN_WIDTH_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";

/**
 * The vertical tab strip's width and collapsed state. Global across windows
 * and persisted outside the layout arrangement: resizing the strip is not a
 * layout change, so it takes no part in presets or undo.
 */
export type TaskListCategoryId = "factories" | "tasks";

export interface SideTabStripState {
  readonly widthPx: number;
  readonly collapsed: boolean;
  /**
   * Environment switcher ids the person has unticked. Storing the exclusions
   * rather than the ticks means a team that appears later stays listed until
   * they untick it. Empty is every environment.
   */
  readonly excludedEnvironmentIds: readonly string[];
  readonly factoriesFolded: boolean;
  readonly tasksFolded: boolean;
  /** Clamped to the strip's minimum and maximum. */
  readonly setWidthPx: (widthPx: number) => void;
  readonly setCollapsed: (collapsed: boolean) => void;
  readonly setEnvironmentTicked: (id: string, ticked: boolean) => void;
  readonly setCategoryFolded: (
    category: TaskListCategoryId,
    folded: boolean,
  ) => void;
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

/**
 * The one switcher id every computer's tasks shared before each computer had
 * its own group (`local:<hostId>`). An exclusion an older build saved under it
 * names no group now, so it is dropped on load rather than read as any one
 * computer's.
 */
const LEGACY_LOCAL_ENVIRONMENT_ID = "local";

export const useSideTabStripStore = create<SideTabStripState>()(
  persistRouted(
    (set) => ({
      widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
      collapsed: false,
      excludedEnvironmentIds: [],
      factoriesFolded: false,
      tasksFolded: false,
      setWidthPx: (widthPx) => {
        set({ widthPx: clampSideStripWidth(widthPx) });
      },
      setCollapsed: (collapsed) => {
        set({ collapsed });
      },
      setEnvironmentTicked: (id, ticked) => {
        set((state) => {
          const current = state.excludedEnvironmentIds;
          if (ticked) {
            return {
              excludedEnvironmentIds: current.filter((entry) => entry !== id),
            };
          }
          if (current.includes(id)) return { excludedEnvironmentIds: current };
          return { excludedEnvironmentIds: [...current, id] };
        });
      },
      setCategoryFolded: (category, folded) => {
        if (category === "factories") set({ factoriesFolded: folded });
        else set({ tasksFolded: folded });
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
        excludedEnvironmentIds: state.excludedEnvironmentIds,
        factoriesFolded: state.factoriesFolded,
        tasksFolded: state.tasksFolded,
      }),
      // Field by field: a record from another build, or hand-edited storage,
      // cannot put an out-of-range width or a non-boolean flag in the store.
      // A payload from before the list existed has none of the list fields, so
      // those stay at their defaults and the old width still loads.
      merge: (persistedState, currentState) => {
        const widthPx = persistedField(persistedState, "widthPx");
        const collapsed = persistedField(persistedState, "collapsed");
        const factoriesFolded = persistedField(
          persistedState,
          "factoriesFolded",
        );
        const tasksFolded = persistedField(persistedState, "tasksFolded");
        return {
          ...currentState,
          widthPx:
            typeof widthPx === "number"
              ? clampSideStripWidth(widthPx)
              : SIDE_STRIP_DEFAULT_WIDTH_PX,
          collapsed: collapsed === true,
          excludedEnvironmentIds: persistedIdList(
            persistedField(persistedState, "excludedEnvironmentIds"),
          ).filter((id) => id !== LEGACY_LOCAL_ENVIRONMENT_ID),
          factoriesFolded: factoriesFolded === true,
          tasksFolded: tasksFolded === true,
        };
      },
    },
  ),
);

/** Another window's resize or collapse reaches this one live. */
installCrossWindowRehydrate(useSideTabStripStore, SIDE_TAB_STRIP_PERSIST_KEY);

/**
 * Whether the strip is drawn collapsed: a live handle drag's layout, else the
 * stored flag. Everything that draws the strip reads this, so its parts switch
 * together at the crossing.
 */
export function useSideStripCollapsed(): boolean {
  return useSideTabStripStore(
    (state) => state.dragCollapsed ?? state.collapsed,
  );
}
