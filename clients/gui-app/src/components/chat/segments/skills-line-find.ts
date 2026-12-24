import { useEffect } from "react";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  changedSkills,
  skillsSentence,
  type ChangedSkill,
} from "./changed-skills";
import { stampedStanding } from "./skill-change-standing";

/**
 * What each line drew last. A line's words follow the store, and find counts
 * lines that are not on screen.
 */
const drawn = new WeakMap<readonly ToolCallSkillChange[], string>();

/** Keeps what the line of `changes` draws for {@link skillsLineFindText}. */
export function useKeepDrawnText(
  changes: readonly ToolCallSkillChange[],
  skills: readonly ChangedSkill[],
): void {
  const text = findText(skills);
  useEffect(() => {
    drawn.set(changes, text);
  }, [changes, text]);
}

/** What find counts on the line of `changes`: what it draws, or will draw first. */
export function skillsLineFindText(
  changes: readonly ToolCallSkillChange[],
): string {
  return (
    drawn.get(changes) ?? findText(changedSkills(changes.map(stampedStanding)))
  );
}

/** A line's words as its elements hold them, then the names it only counts. */
function findText(skills: readonly ChangedSkill[]): string {
  const { verb, skills: named, rest } = skillsSentence(skills);
  return [verb, named, rest, countedSkillNames(skills)].join("\n");
}

/** The skills a line counts instead of naming, which its menu lists; empty when it names one. */
export function countedSkillNames(skills: readonly ChangedSkill[]): string {
  return skills.length === 1 ? "" : skills.map(({ name }) => name).join("\n");
}
