import { useState } from "react";
import type { ListRow } from "./skill-list-model";
import type { SkillListView, SkillTicks } from "./skill-list-view";

interface Held {
  readonly search: string;
  readonly ticks: SkillTicks;
  /** Every row that matched since the search and the ticks were set so. */
  readonly keys: ReadonlySet<string>;
}

/**
 * The rows to list: the `matching` ones, and each that matched the same search
 * and ticks before, in the order of `rows`. A skill that is turned off, or set
 * to another mode, while the list is filtered by that stays where it is until
 * the person changes the filter, so nothing moves under the pointer and the
 * same control undoes it.
 */
export function useHeldRows(
  rows: readonly ListRow[],
  matching: readonly ListRow[],
  { search, ticks }: Pick<SkillListView, "search" | "ticks">,
): readonly ListRow[] {
  const [held, setHeld] = useState<Held>(() => ({
    search,
    ticks,
    keys: new Set(matching.map(({ key }) => key)),
  }));
  const filterStands = held.search === search && held.ticks === ticks;
  const before = filterStands ? held.keys : NOTHING;
  if (!filterStands || matching.some(({ key }) => !before.has(key)))
    setHeld({
      search,
      ticks,
      keys: new Set([...before, ...matching.map(({ key }) => key)]),
    });
  const matches = new Set(matching);
  return rows.filter((row) => matches.has(row) || before.has(row.key));
}

const NOTHING: ReadonlySet<string> = new Set();
