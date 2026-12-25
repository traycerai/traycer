import { useEffect } from "react";
import { changedSkills, type ChangedSkill } from "./changed-skills";
import {
  stampedStanding,
  type AgentSkillChange,
} from "./skill-change-standing";

/**
 * The names each line drew last. A skill's name follows the store, and find
 * counts lines that are not on screen.
 */
const drawn = new WeakMap<readonly AgentSkillChange[], string>();

/** Keeps what the line of `changes` draws for {@link skillsLineFindText}. */
export function useKeepDrawnText(
  changes: readonly AgentSkillChange[],
  skills: readonly ChangedSkill[],
): void {
  const text = findText(skills);
  useEffect(() => {
    drawn.set(changes, text);
  }, [changes, text]);
}

/** What find counts on the line of `changes`: the names it draws, or will draw first. */
export function skillsLineFindText(
  changes: readonly AgentSkillChange[],
): string {
  return (
    drawn.get(changes) ?? findText(changedSkills(changes.map(stampedStanding)))
  );
}

/** The skills' names. "Updated" and "2 skills" are the app's own words, which find skips. */
function findText(skills: readonly ChangedSkill[]): string {
  return skills.map(({ name }) => name).join("\n");
}

/** The skills a line counts instead of naming, which its menu lists; empty when it names one. */
export function countedSkillNames(skills: readonly ChangedSkill[]): string {
  return skills.length === 1 ? "" : findText(skills);
}
