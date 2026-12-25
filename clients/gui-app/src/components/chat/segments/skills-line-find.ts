import { useEffect } from "react";
import {
  changedSkills,
  skillsSentence,
  type ChangedSkill,
} from "./changed-skills";
import { stampedStanding } from "./skill-change-standing";
import {
  skillWorkersOf,
  skillWorkersPhrase,
  type SkillsRun,
} from "./worker-skills";

/**
 * What each line drew last. A line's words follow the store, and find counts
 * lines that are not on screen. A run by workers is gathered anew on each
 * draw, so it is known by its first segment.
 */
const drawn = new WeakMap<object, string>();

function drawnKey({ changes, byWorkers }: SkillsRun): object {
  return byWorkers === null ? changes : byWorkers[0];
}

/** Keeps what the line of `run` draws for {@link skillsLineFindText}. */
export function useKeepDrawnText(
  run: SkillsRun,
  skills: readonly ChangedSkill[],
): void {
  const key = drawnKey(run);
  const text = findText(run, skills);
  useEffect(() => {
    drawn.set(key, text);
  }, [key, text]);
}

/** What find counts on the line of `run`: what it draws, or will draw first. */
export function skillsLineFindText(run: SkillsRun): string {
  return (
    drawn.get(drawnKey(run)) ??
    findText(run, changedSkills(run.changes.map(stampedStanding)))
  );
}

/** A line's words as its elements hold them, then the names it only counts. */
function findText(run: SkillsRun, skills: readonly ChangedSkill[]): string {
  const { who, verb, skills: named, rest } = skillsLineWords(run, skills);
  // One skill's name is an element of its own, which can shorten alone.
  const what = skills.length === 1 ? [named, rest] : [`${named}${rest}`];
  return [who ?? "", verb, ...what, countedNames(run, skills)].join("\n");
}

/** What a line says, in the order it is drawn. `who` is null where it does not say who did it. */
export function skillsLineWords(
  { byWorkers }: SkillsRun,
  skills: readonly ChangedSkill[],
) {
  const sentence = skillsSentence(skills);
  if (byWorkers === null) return { who: null, ...sentence };
  return {
    ...sentence,
    who: skillWorkersPhrase(skillWorkersOf(byWorkers)),
    verb: `${sentence.verb.charAt(0).toLowerCase()}${sentence.verb.slice(1)}`,
  };
}

/** The skills and the workers a line counts instead of naming, which its menu lists; empty when it names each. */
export function countedNames(
  { byWorkers }: SkillsRun,
  skills: readonly ChangedSkill[],
): string {
  const workers = skillWorkersOf(byWorkers ?? []);
  return [
    ...(skills.length === 1 ? [] : skills.map(({ name }) => name)),
    ...(workers.length === 1 ? [] : workers.map(({ worker }) => worker.name)),
  ].join("\n");
}
