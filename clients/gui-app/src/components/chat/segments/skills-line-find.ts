import { useEffect } from "react";
import {
  changedSkills,
  madeChanges,
  type ChangedSkill,
} from "./changed-skills";
import {
  stampedStanding,
  type AgentSkillChange,
  type SkillChangeStanding,
} from "./skill-change-standing";
import { shortWorkerName, workersBehind } from "./worker-skills";

/** The names find counts on a line: who made its changes, and the skills. */
export interface SkillsLineNames {
  readonly names: readonly string[];
  /** The line only counts some of them, and shows them while find is on one. */
  readonly counts: boolean;
}

/**
 * The names each line had last. A skill's name follows the store, and find
 * counts lines that are not on screen.
 */
const drawn = new WeakMap<object, SkillsLineNames>();

/**
 * What a line's names are kept by, which is another once a change joins it. A
 * line of workers' changes is gathered anew on each draw, so its last change
 * stands for it.
 */
function drawnKey(changes: readonly AgentSkillChange[]): object {
  const last = changes[changes.length - 1];
  return last.by === null ? changes : last;
}

/** Keeps the names of the line of `changes` for {@link skillsLineNames}. */
export function useKeepDrawnNames(
  changes: readonly AgentSkillChange[],
  names: SkillsLineNames,
): void {
  const key = drawnKey(changes);
  useEffect(() => {
    drawn.set(key, names);
  }, [key, names]);
}

/** The names on the line of `changes`, as it drew them last or will draw them first. */
export function skillsLineNames(
  changes: readonly AgentSkillChange[],
): SkillsLineNames {
  const kept = drawn.get(drawnKey(changes));
  if (kept !== undefined) return kept;
  const made = madeChanges(changes.map(stampedStanding));
  return namesOnLine(made, changedSkills(made));
}

/** The names of the line that counts `made` as `skills`, its workers first. */
export function namesOnLine(
  made: readonly SkillChangeStanding[],
  skills: readonly ChangedSkill[],
): SkillsLineNames {
  const workers = workersBehind(made).map(({ worker }) => worker.name);
  const counts = skills.length > 1 || workers.length > 1;
  return {
    names: [
      // The line itself has room for a short one only.
      ...(counts ? workers : workers.map(shortWorkerName)),
      ...skills.map(({ name }) => name),
    ],
    counts,
  };
}
