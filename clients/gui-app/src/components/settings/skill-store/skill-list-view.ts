import { ALL_OPEN, AS_GROUPED, type Folding } from "./table-values";
import type { TableSort } from "./table-sort";

/**
 * What the table can be filtered and grouped by. Its second column is "who"
 * gets a skill in the whole list, and where it is inherited "from" in one
 * bot's table. "status" is on or off, which the last column switches.
 */
export type ValueColumn = "who" | "from" | "source" | "mode" | "status";

/**
 * What is ticked in each of the table's filters, by the keys its model gives a
 * row (`keysIn`). Nothing ticked in one lets every row through
 * it.
 */
export type SkillTicks = Readonly<Record<ValueColumn, ReadonlySet<string>>>;

export const NO_TICKS: SkillTicks = {
  who: new Set(),
  from: new Set(),
  source: new Set(),
  mode: new Set(),
  status: new Set(),
};

/** "changed", the newest change first, is how the list opens. It has no column of its own, so only "Sort by" names it. */
export type SkillSort = TableSort<
  "name" | "changed" | Exclude<ValueColumn, "status">
>;

export const NEWEST_FIRST: SkillSort = { column: "changed", reversed: false };
export const NEAREST_FIRST: SkillSort = { column: "from", reversed: false };

/** What the person set on the list. The page holds it, so a visit to another tab keeps it. */
export interface SkillListView {
  readonly search: string;
  readonly ticks: SkillTicks;
  readonly sort: SkillSort;
  readonly groupBy: ValueColumn | null;
  readonly folding: Folding;
}

/** Changes the view from how it stands, which can be newer than what the list shows. */
export type ChangeSkillListView = (
  change: (view: SkillListView) => SkillListView,
) => void;

export const OPENING_VIEW: SkillListView = {
  search: "",
  ticks: NO_TICKS,
  sort: NEWEST_FIRST,
  groupBy: null,
  folding: AS_GROUPED,
};

export const OPENING_BOT_VIEW: SkillListView = {
  ...OPENING_VIEW,
  sort: NEAREST_FIRST,
};

/** `view` with these ticks, nothing searched and no heading folded. */
export function showingAll(
  view: SkillListView,
  ticks: SkillTicks,
): SkillListView {
  return { ...view, search: "", ticks, folding: ALL_OPEN };
}
