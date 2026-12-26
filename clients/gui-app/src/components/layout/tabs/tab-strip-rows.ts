import { shallow } from "zustand/shallow";
import type { StripItem } from "@/stores/tabs/layout";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import { stripDropLine, type StripDropLine } from "./strip-drop-line";

/** One strip item as every presentation walks it, independent of layout. */
export interface StripRow {
  readonly itemId: string;
  /** The item's index in the strip: its drop slot and reorder position. */
  readonly stripIndex: number;
  /** Tab members before this item; a split counts each tab half. */
  readonly memberOffset: number;
}

/**
 * Walks the strip's items once, pairing each with the member offset the
 * Alt-digit badges count from. `headerItemIds` and `layoutItems` are
 * index-aligned. The `leftOut` items have a fixed row of their own: they get
 * no row here and no digit before the tabs, and the rest keep their strip index.
 */
export function stripRowsOf(
  headerItemIds: ReadonlyArray<string>,
  layoutItems: ReadonlyArray<StripItem>,
  leftOut: ReadonlySet<string>,
): ReadonlyArray<StripRow> {
  const rows: Array<StripRow> = [];
  let memberOffset = 0;
  headerItemIds.forEach((itemId, stripIndex) => {
    if (leftOut.has(itemId)) return;
    const layoutItem = layoutItems.at(stripIndex);
    rows.push({ itemId, stripIndex, memberOffset });
    memberOffset += layoutItem === undefined ? 0 : tabMemberCount(layoutItem);
  });
  return rows;
}

/**
 * Where the line of a drop at `dropIndex` is drawn, by drawn row. A strip tab's
 * reorder counts the rows drawn; a tile dropped on the strip lands by strip
 * index, which counts the items left out as well.
 */
export function stripRowsDropLine(
  rows: ReadonlyArray<StripRow>,
  dropIndex: number | null,
  dragSourceItemId: string | null,
): StripDropLine | null {
  const sourceIndex = rows.findIndex((row) => row.itemId === dragSourceItemId);
  const drawnIndex =
    dropIndex === null || dragSourceItemId !== null
      ? dropIndex
      : rows.filter((row) => row.stripIndex < dropIndex).length;
  return stripDropLine(
    rows.length,
    drawnIndex,
    sourceIndex < 0 ? null : sourceIndex,
  );
}

function tabMemberCount(item: StripItem): number {
  if (item.kind === "tab") return 1;
  return Number(item.left.kind === "tab") + Number(item.right.kind === "tab");
}

/** The pin facts one tab reads from the strip's batched pin state. */
export interface TaskPinRead {
  readonly taskPinnedState: TaskPinnedState | null;
  readonly isTaskPinPending: boolean;
}

export function taskPinReadOf(
  tab: HeaderTab,
  taskPinnedStates: ReadonlyMap<string, TaskPinnedState>,
  pendingSetPinnedEpicIds: ReadonlySet<string>,
): TaskPinRead {
  if (tab.kind !== "epic") {
    return { taskPinnedState: null, isTaskPinPending: false };
  }
  return {
    taskPinnedState: taskPinnedStates.get(tab.epicId) ?? null,
    isTaskPinPending: pendingSetPinnedEpicIds.has(tab.epicId),
  };
}

/** The tabs a strip item draws: its own, or a split's tab members. */
export function stripItemTabs(item: HeaderStripItem): ReadonlyArray<HeaderTab> {
  if (item.kind === "tab") return [item.tab];
  return [item.left, item.right].flatMap((member) =>
    member.kind === "tab" ? [member.tab] : [],
  );
}

/** The props a strip item reads its tabs' pin facts from. */
export interface StripItemPinProps {
  readonly taskPinnedStates: ReadonlyMap<string, TaskPinnedState>;
  readonly pendingSetPinnedEpicIds: ReadonlySet<string>;
}

function samePinnedState(
  a: TaskPinnedState | null,
  b: TaskPinnedState | null,
): boolean {
  if (a === null || b === null) return a === b;
  return shallow(a, b);
}

/**
 * `memo` equality for a strip item that reads its tabs' pins from the strip's
 * batched pin state: every other prop by identity, the pin facts by value for
 * `tabsOf(next)` only. The batch is rebuilt, entries included, whenever the
 * strip's task list changes, so comparing the maps by identity redrew every
 * tab when one was opened or closed.
 */
export function stripItemPinPropsEqual<P extends StripItemPinProps>(
  tabsOf: (props: P) => ReadonlyArray<HeaderTab>,
): (prev: P, next: P) => boolean {
  return (prev, next) => {
    for (const key of Object.keys(next) as Array<keyof P>) {
      if (key === "taskPinnedStates" || key === "pendingSetPinnedEpicIds")
        continue;
      if (!Object.is(prev[key], next[key])) return false;
    }
    if (Object.keys(prev).length !== Object.keys(next).length) return false;
    return tabsOf(next).every((tab) => {
      const before = taskPinReadOf(
        tab,
        prev.taskPinnedStates,
        prev.pendingSetPinnedEpicIds,
      );
      const after = taskPinReadOf(
        tab,
        next.taskPinnedStates,
        next.pendingSetPinnedEpicIds,
      );
      return (
        before.isTaskPinPending === after.isTaskPinPending &&
        samePinnedState(before.taskPinnedState, after.taskPinnedState)
      );
    });
  };
}
