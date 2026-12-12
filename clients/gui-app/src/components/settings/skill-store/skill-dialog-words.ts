import type { WaitingChange } from "@/lib/skill-store/skill-store-answers";

/**
 * The sentences the skill and review dialogs build from values. Several were
 * ruled for this screen after the canvas was drawn, so each lives here once and
 * a rewording is one edit.
 */

export type DiffHeadings = { readonly before: string; readonly after: string };

export const HISTORY_DIFF_HEADINGS: DiffHeadings = {
  before: "Before",
  after: "This version",
};

export const REVIEW_DIFF_HEADINGS: DiffHeadings = {
  before: "Now",
  after: "Proposed",
};

export const NO_PREVIEW = "No preview for this file.";

export const NO_CHANGES = "No changes.";

export const FROZEN_SWITCH_TOOLTIP =
  "Agents' changes need an admin's approval.";

export const READ_SKILL_FAILED = "Couldn't read this skill.";

export const READ_CHANGE_FAILED = "Couldn't read this change.";

export const REMOVE_DESCRIPTION =
  "Agents stop using it. Restore it from Deleted.";

export function removeTitle(name: string): string {
  return `Remove ${name}?`;
}

export function waitingLine(who: string, removes: boolean): string {
  return removes
    ? `${who} wants to remove this.`
    : `${who} wants to change this.`;
}

export function changeFrom(who: string): string {
  return `Change from ${who}`;
}

/** What a version does besides its files, against the one before it. */
export const REMOVES_SKILL = "Removes this skill.";

export function renamesTo(name: string): string {
  return `Renames it to ${name}.`;
}

export function movesBetween(
  from: readonly string[],
  to: readonly string[],
): string {
  return `Moves it from ${from.join(", ")} to ${to.join(", ")}.`;
}

/** Where a waiting change was made: a team's computers or a person's own. */
export function alreadyInUseLine(madeIn: WaitingChange["environment"]): string {
  if (madeIn.name === null) {
    return "Already in use on other computers. Declining removes it there.";
  }
  const named =
    madeIn.kind === "team"
      ? `${madeIn.name}'s computers`
      : `${madeIn.name}'s own computers`;
  return `Already in use on ${named}. Declining removes it there.`;
}

export const ACCEPTING_RESTORES = "Accepting restores this skill.";

export function otherChangesLine(otherCount: number): string {
  return otherCount === 1
    ? "Another change is waiting on this skill. Either choice drops it."
    : `${otherCount} other changes are waiting on this skill. Either choice drops them.`;
}
