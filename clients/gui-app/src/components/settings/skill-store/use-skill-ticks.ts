import { useState } from "react";
import { useKnownViewerTeams } from "@/hooks/environment/use-known-team-viewer";
import { changeableSkill } from "@/hooks/skill-store/use-skill-store-writes";
import {
  skillIsFollowed,
  type SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import type { ListRow } from "./skill-list-model";
import { useViewerLock } from "./viewer-lock";

/** Which of a table's rows are ticked, by their keys, and what ticks them. */
export function useSkillTicks(input: {
  /** Those the table has, also under a folded heading. */
  readonly listed: readonly ListRow[];
  /** Those under no folded heading, which are all that one press on the box over them ticks. */
  readonly unfolded: readonly ListRow[];
}) {
  const { listed, unfolded } = input;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const locked = useViewerLock();
  // In Personal a team's skill can be one that the person only views.
  const viewed = useKnownViewerTeams(true);
  const canTick = ({ skill }: ListRow) =>
    locked === null &&
    (skill === null ||
      (!viewed.has(skill.owner.environmentId) && canBeChanged(skill)));
  const tickable = listed.filter(canTick);
  // One that the search leaves out is not among them, and counts again after it.
  const chosen = tickable.filter(({ key }) => ticked.has(key));
  const inSight = new Set(unfolded);
  const atOnce = tickable.filter((row) => inSight.has(row));
  return {
    chosen,
    /** Takes these rows' ticks off, and leaves what was ticked since. */
    untick: (rows: readonly ListRow[]) => {
      const off = new Set(rows.map(({ key }) => key));
      setTicked((now) => new Set([...now].filter((key) => !off.has(key))));
    },
    tickOf: (row: ListRow) =>
      !canTick(row)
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
function canBeChanged(skill: SkillWithCopy): boolean {
  return (
    skill.reviewer ||
    (!skillIsFollowed(skill) && changeableSkill(skill) !== null)
  );
}
