import { useEffect } from "react";
import { changedSkills, type ChangedSkill } from "./changed-skills";
import {
  stampedStanding,
  type AgentSkillChange,
} from "./skill-change-standing";

/**
 * The names each line had last. A skill's name follows the store, and find
 * counts lines that are not on screen.
 */
const drawn = new WeakMap<readonly AgentSkillChange[], ReadonlyArray<string>>();

/** Keeps the names of the line of `changes` for {@link skillsLineNames}. */
export function useKeepDrawnNames(
  changes: readonly AgentSkillChange[],
  skills: readonly ChangedSkill[],
): void {
  useEffect(() => {
    drawn.set(changes, namesOf(skills));
  }, [changes, skills]);
}

/** The skills the line of `changes` names or, when several, counts. */
export function skillsLineNames(
  changes: readonly AgentSkillChange[],
): ReadonlyArray<string> {
  return (
    drawn.get(changes) ?? namesOf(changedSkills(changes.map(stampedStanding)))
  );
}

function namesOf(skills: readonly ChangedSkill[]): ReadonlyArray<string> {
  return skills.map(({ name }) => name);
}
