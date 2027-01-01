import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_MAX_WIDTH_PX,
  SIDE_STRIP_MIN_WIDTH_PX,
  SIDE_STRIP_TITLE_ROW_DEFAULT_WIDTH_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import {
  DEFAULT_TASK_LIST_GROUP_BY,
  TASK_LIST_GROUPINGS,
  type TaskListGroupBy,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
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

export type TaskListSectionOrderByGroup = Readonly<
  Record<TaskListGroupBy, readonly string[]>
>;

export type TaskListSectionWeightsByKey = Readonly<
  Record<string, number | undefined>
>;

const DEFAULT_SECTION_ORDER_BY_GROUP: TaskListSectionOrderByGroup = {
  none: [],
  kind: [],
  ownership: [],
  environment: [],
};

const DEFAULT_SECTION_WEIGHTS_BY_KEY: TaskListSectionWeightsByKey = {};

/**
 * The vertical tab strip's width, collapsed state, task list grouping, folded
 * sections and per-grouping section order. Global across windows and persisted
 * outside the layout arrangement.
 */
export interface SideTabStripState {
  readonly widthPx: number;
  /** Whether the person set `widthPx`; until then the strip opens at its default. */
  readonly resized: boolean;
  /**
   * The width the person gave the phone shell's sidebar, kept apart from the
   * desktop strip's: the phone shell fits it to the room it has.
   */
  readonly mobileWidthPx: number;
  readonly collapsed: boolean;
  /** How the task list is grouped on this device; "none", one flat list, is the default. */
  readonly groupBy: TaskListGroupBy;
  /**
   * The task list's folded sections, by section key (e.g. `"factories"`,
   * `"tasks"`, an environment's id, `"shared"`, or an ownership's key). A
   * section that is not here is open.
   */
  readonly foldedSectionKeys: readonly string[];
  /** Saved user order of section keys for each Group by mode. */
  readonly sectionOrderByGroup: TaskListSectionOrderByGroup;
  /** Saved split height weights per section key (matches task sidebar panels). */
  readonly sectionWeightsByKey: TaskListSectionWeightsByKey;
  /** Clamped to the strip's minimum and maximum. */
  readonly setWidthPx: (widthPx: number) => void;
  /** Clamped to the strip's minimum and maximum. */
  readonly setMobileWidthPx: (widthPx: number) => void;
  readonly setCollapsed: (collapsed: boolean) => void;
  readonly setGroupBy: (groupBy: TaskListGroupBy) => void;
  readonly setSectionFolded: (key: string, folded: boolean) => void;
  readonly setSectionOrder: (
    groupBy: TaskListGroupBy,
    order: readonly string[],
  ) => void;
  readonly setSectionWeights: (
    updates: ReadonlyArray<{ readonly key: string; readonly weight: number }>,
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
    if (typeof entry === "string" && entry.length > 0 && !ids.includes(entry)) {
      ids.push(entry);
    }
  }
  return ids;
}

function persistedGroupBy(value: unknown): TaskListGroupBy {
  return (
    TASK_LIST_GROUPINGS.find((groupBy) => groupBy === value) ??
    DEFAULT_TASK_LIST_GROUP_BY
  );
}

function persistedSectionOrderByGroup(
  value: unknown,
): TaskListSectionOrderByGroup {
  if (value === null || typeof value !== "object") {
    return DEFAULT_SECTION_ORDER_BY_GROUP;
  }
  return {
    none: [],
    kind: persistedIdList(Reflect.get(value, "kind")),
    ownership: persistedIdList(Reflect.get(value, "ownership")),
    environment: persistedIdList(Reflect.get(value, "environment")),
  };
}

function persistedSectionWeightsByKey(
  value: unknown,
): TaskListSectionWeightsByKey {
  if (value === null || typeof value !== "object") {
    return DEFAULT_SECTION_WEIGHTS_BY_KEY;
  }
  const weights: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      key.length > 0 &&
      typeof entry === "number" &&
      Number.isFinite(entry) &&
      entry > 0
    ) {
      weights[key] = entry;
    }
  }
  return weights;
}

export const useSideTabStripStore = create<SideTabStripState>()(
  persistRouted(
    (set) => ({
      widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
      resized: false,
      mobileWidthPx: SIDE_STRIP_DEFAULT_WIDTH_PX,
      collapsed: false,
      groupBy: DEFAULT_TASK_LIST_GROUP_BY,
      foldedSectionKeys: [],
      sectionOrderByGroup: DEFAULT_SECTION_ORDER_BY_GROUP,
      sectionWeightsByKey: DEFAULT_SECTION_WEIGHTS_BY_KEY,
      setWidthPx: (widthPx) => {
        set({ widthPx: clampSideStripWidth(widthPx), resized: true });
      },
      setMobileWidthPx: (widthPx) => {
        set({ mobileWidthPx: clampSideStripWidth(widthPx) });
      },
      setCollapsed: (collapsed) => {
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
      setSectionOrder: (groupBy, order) => {
        const normalized = persistedIdList(order);
        set((state) => ({
          sectionOrderByGroup: {
            ...state.sectionOrderByGroup,
            [groupBy]: normalized,
          },
        }));
      },
      setSectionWeights: (updates) => {
        if (updates.length === 0) return;
        set((state) => {
          let changed = false;
          const next: Record<string, number | undefined> = {
            ...state.sectionWeightsByKey,
          };
          for (const { key, weight } of updates) {
            if (
              key.length > 0 &&
              Number.isFinite(weight) &&
              weight > 0 &&
              next[key] !== weight
            ) {
              next[key] = weight;
              changed = true;
            }
          }
          return changed ? { sectionWeightsByKey: next } : state;
        });
      },
      resetWidth: () => {
        set({ widthPx: SIDE_STRIP_DEFAULT_WIDTH_PX, resized: false });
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
        resized: state.resized,
        mobileWidthPx: state.mobileWidthPx,
        collapsed: state.collapsed,
        groupBy: state.groupBy,
        foldedSectionKeys: state.foldedSectionKeys,
        sectionOrderByGroup: state.sectionOrderByGroup,
        sectionWeightsByKey: state.sectionWeightsByKey,
      }),
      // Field by field: a record from another build, or hand-edited storage,
      // cannot put an out-of-range width, a non-boolean flag or an unknown
      // grouping into the store.
      merge: (persistedState, currentState) => {
        const widthPx = persistedField(persistedState, "widthPx");
        const resized = persistedField(persistedState, "resized");
        const mobileWidthPx = persistedField(persistedState, "mobileWidthPx");
        const collapsed = persistedField(persistedState, "collapsed");
        return {
          ...currentState,
          widthPx:
            typeof widthPx === "number"
              ? clampSideStripWidth(widthPx)
              : SIDE_STRIP_DEFAULT_WIDTH_PX,
          // A record from before `resized` holds the default until a resize.
          resized:
            typeof resized === "boolean"
              ? resized
              : typeof widthPx === "number" &&
                widthPx !== SIDE_STRIP_DEFAULT_WIDTH_PX,
          mobileWidthPx:
            typeof mobileWidthPx === "number"
              ? clampSideStripWidth(mobileWidthPx)
              : SIDE_STRIP_DEFAULT_WIDTH_PX,
          collapsed: collapsed === true,
          groupBy: persistedGroupBy(persistedField(persistedState, "groupBy")),
          foldedSectionKeys: persistedIdList(
            persistedField(persistedState, "foldedSectionKeys"),
          ),
          sectionOrderByGroup: persistedSectionOrderByGroup(
            persistedField(persistedState, "sectionOrderByGroup"),
          ),
          sectionWeightsByKey: persistedSectionWeightsByKey(
            persistedField(persistedState, "sectionWeightsByKey"),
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
 * stored flag. Everything that draws the strip reads this, so its parts switch
 * together at the crossing.
 */
export function useSideStripCollapsed(): boolean {
  return useSideTabStripStore(
    (state) => state.dragCollapsed ?? state.collapsed,
  );
}

/**
 * The width the expanded desktop strip draws: the person's own, or until they
 * set one the default for where the strip is.
 */
export function useSideStripWidthPx(ownsTitleBar: boolean): number {
  return useSideTabStripStore((state) =>
    ownsTitleBar && !state.resized
      ? SIDE_STRIP_TITLE_ROW_DEFAULT_WIDTH_PX
      : state.widthPx,
  );
}
