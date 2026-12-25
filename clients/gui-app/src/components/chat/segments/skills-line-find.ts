import { useEffect } from "react";
import {
  changedSkills,
  countedNames,
  madeChanges,
  skillsLineWords,
  type ChangedSkill,
} from "./changed-skills";
import {
  stampedStanding,
  type AgentSkillChange,
  type SkillChangeStanding,
} from "./skill-change-standing";

/**
 * What each line drew last. A line's words follow the store, and find counts
 * lines that are not on screen.
 */
const drawn = new WeakMap<object, string>();

/**
 * What a line's words are kept by, which is another once a change joins it. A
 * line of workers' changes is gathered anew on each draw, so its last change
 * stands for it.
 */
function drawnKey(changes: readonly AgentSkillChange[]): object {
  const last = changes[changes.length - 1];
  return last.by === null ? changes : last;
}

/** Keeps what the line of `changes` draws for {@link skillsLineFindText}. */
export function useKeepDrawnText(
  changes: readonly AgentSkillChange[],
  made: readonly SkillChangeStanding[],
  skills: readonly ChangedSkill[],
): void {
  const key = drawnKey(changes);
  const text = findText(made, skills);
  useEffect(() => {
    drawn.set(key, text);
  }, [key, text]);
}

/** What find counts on the line of `changes`: what it draws, or will draw first. */
export function skillsLineFindText(
  changes: readonly AgentSkillChange[],
): string {
  const kept = drawn.get(drawnKey(changes));
  if (kept !== undefined) return kept;
  const made = madeChanges(changes.map(stampedStanding));
  return findText(made, changedSkills(made));
}

/** A line's words as its elements hold them, then the names it only counts. */
function findText(
  made: readonly SkillChangeStanding[],
  skills: readonly ChangedSkill[],
): string {
  const { who, verb, skills: named, rest } = skillsLineWords(made, skills);
  // One skill's name is an element of its own, which can shorten alone.
  const what = skills.length === 1 ? [named, rest] : [`${named}${rest}`];
  return [who ?? "", verb, ...what, countedNames(made, skills)].join("\n");
}
