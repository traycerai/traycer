import type { TaskOrBotPlace } from "@/lib/skill-store/skill-store-words";

/** The columns with values to tick and to group by. */
export type ValueColumn = "who" | "source";

/**
 * What is ticked in each of the list's filters, by the keys the list model
 * gives a row (`whoKeys`, `sourceKey`). Nothing ticked in one lets every row
 * through it.
 */
export type SkillTicks = Readonly<Record<ValueColumn, ReadonlySet<string>>>;

export const NO_TICKS: SkillTicks = { who: new Set(), source: new Set() };

/** Each column's own order (`SORT_WORDS`), or that order turned round. */
export interface SkillSort {
  readonly column: "name" | "changed" | ValueColumn;
  readonly reversed: boolean;
}

export const NEWEST_FIRST: SkillSort = { column: "changed", reversed: false };

/**
 * Which headings are folded: `pressed` holds the ones the person set since
 * `every`, which is what Fold all or Open all set, null where each heading
 * stands as its column starts it.
 */
export interface Folding {
  readonly every: "folded" | "open" | null;
  readonly pressed: ReadonlyMap<string, "folded" | "open">;
}

export const AS_GROUPED: Folding = { every: null, pressed: new Map() };
export const ALL_FOLDED: Folding = { every: "folded", pressed: new Map() };
export const ALL_OPEN: Folding = { every: "open", pressed: new Map() };

/** What the person set on the list. The page holds it, so a visit to another tab keeps it. */
export interface SkillListView {
  readonly search: string;
  readonly ticks: SkillTicks;
  /** A task and a bot "Who gets it" offers though no skill may be set on them: the ones the list was opened for. */
  readonly offered: readonly TaskOrBotPlace[];
  /** The bot whose settings opened the list, and what that ticked in "Who gets it"; null otherwise. */
  readonly openedFor: {
    readonly bot: Extract<TaskOrBotPlace, { kind: "bot" }>;
    readonly who: ReadonlySet<string>;
  } | null;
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
  offered: [],
  openedFor: null,
  sort: NEWEST_FIRST,
  groupBy: null,
  folding: AS_GROUPED,
};
