/**
 * What is ticked in each of the list's filters, by the keys the list model
 * gives a row (`whoKeys`, `sourceKey`). Nothing ticked in one lets every row
 * through it.
 */
export interface SkillTicks {
  readonly who: ReadonlySet<string>;
  readonly source: ReadonlySet<string>;
}

export const NO_TICKS: SkillTicks = { who: new Set(), source: new Set() };

/** What the person set on the list. The page holds it, so a visit to another tab keeps it. */
export interface SkillListView {
  readonly search: string;
  readonly ticks: SkillTicks;
}

export const OPENING_VIEW: SkillListView = { search: "", ticks: NO_TICKS };
