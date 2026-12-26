import { useState } from "react";
import { changeableSkill } from "@/hooks/skill-store/use-skill-store-writes";
import { skillIsFollowed } from "@/lib/skill-store/skill-store-answers";
import type { ListRow } from "./skill-list-model";
import { useViewerLock } from "./viewer-lock";

/**
 * Which of a table's rows are ticked, by their keys, and what ticks them.
 * `unfolded`: those under no folded heading, which are all that one press on
 * the box over them ticks.
 */
export function useSkillTicks(
  rows: readonly ListRow[],
  unfolded: readonly ListRow[],
) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const locked = useViewerLock();
  const tickable = locked === null ? rows.filter(canBeChanged) : [];
  // One that the search leaves out is not among them, and counts again after it.
  const chosen = tickable.filter(({ key }) => ticked.has(key));
  const inSight = new Set(unfolded);
  const atOnce = tickable.filter((row) => inSight.has(row));
  return {
    chosen,
    /** Takes every tick off but these rows'. */
    keepOnly: (kept: readonly ListRow[]) =>
      setTicked(new Set(kept.map(({ key }) => key))),
    tickOf: (row: ListRow) =>
      locked !== null || !canBeChanged(row)
        ? null
        : {
            on: ticked.has(row.key),
            toggle: () => {
              const next = new Set(ticked);
              if (!next.delete(row.key)) next.add(row.key);
              setTicked(next);
            },
          },
    tickAll:
      tickable.length === 0
        ? null
        : {
            of: new Set([...atOnce, ...chosen]).size,
            ticked: chosen.length,
            words: "Select all skills shown",
            disabled: false,
            onPress: () =>
              setTicked(
                new Set(chosen.length > 0 ? [] : atOnce.map(({ key }) => key)),
              ),
          },
  };
}

/** The person can turn it on and off, set its mode or delete it. */
function canBeChanged({ skill }: ListRow): boolean {
  if (skill === null || skill.reviewer) return true;
  return !skillIsFollowed(skill) && changeableSkill(skill) !== null;
}
