import type {
  SkillDerivation,
  SkillWidening,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";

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

/**
 * "Derived from" and the skill it was copied from, in the header and on
 * History's first entry; null when the source has no name to give, which
 * leaves both out.
 */
export function derivedFromLine(source: SkillDerivation): string | null {
  return source.name === null ? null : `Derived from ${source.name}`;
}

export const NO_PREVIEW = "No preview for this file.";

export const NO_CHANGES = "No changes.";

/** In place of a diff, under a move that changes no file. */
export const NO_FILE_CHANGES = "No file changes.";

export const WIDEN_TO = "Widen to";

/** At the right of the task in the Widen to menu. */
export const TASK_LEVEL = "Task";

/** The task's hint in the Widen to menu. */
export function everyAgentInTask(task: string): string {
  return `Every agent in the task ${task}.`;
}

export function widenTitle(name: string, destination: string): string {
  return `Widen ${name} to ${destination}?`;
}

/** The widening question's sentence when the widening will wait for an admin. */
export const WIDEN_NEEDS_APPROVAL =
  "Sends the widening to an admin for approval. Only an agent can narrow it after approval.";

/**
 * The widening question's sentence when the widening takes effect at once:
 * who gets the skill. `personal`: the page is a person's own settings.
 */
export function widenDescription(to: SkillWidening, personal: boolean): string {
  switch (to.kind) {
    case "factory":
      return `Every agent in the task ${to.name} gets it. Only an agent can narrow it again.`;
    case "environment":
      return personal
        ? "Every agent on your own computers gets it. Only an agent can narrow it again."
        : "Every agent on the team's computers gets it. Only an agent can narrow it again.";
    case "all_users":
      return "Every agent on the team's computers and each member's own computers gets it. Only an agent can narrow it again.";
  }
}

/** The opened skill's lock, one pair of words for both its states. */
export const SELF_EVOLVING = "Self-evolving";
export const FROZEN = "Frozen";

/** The lock's information mark: what each state does, or for a member, who decides. */
export const LOCK_TOOLTIP_ADMIN =
  "Self-evolving: agents' changes apply at once. Frozen: they wait for approval.";
export const LOCK_TOOLTIP_MEMBER = "Only admins change this.";

/** The marks beside a built-in's name, with their tooltips. */
export const BUILT_IN_MARK = {
  label: "Built-in",
  tooltip: "Shipped with the app.",
} as const;
export const CUSTOMIZED_MARK = {
  label: "Customized",
  tooltip:
    "This environment has its own version. Traycer's updates wait for approval.",
} as const;
export const DERIVED_FROM_TOOLTIP = "Started as a copy of this skill.";

export const READ_SKILL_FAILED = "Couldn't read this skill.";

export const READ_CHANGE_FAILED = "Couldn't read this change.";

export function removeTitle(name: string): string {
  return `Remove ${name}?`;
}

export const REMOVE_DESCRIPTION =
  "Agents stop using it. It stays under Deleted.";

/** Remove's sentence for a member on a frozen skill, whose removal waits. */
export const REMOVAL_WAITS = "Sends the removal to an admin for approval.";

/**
 * What Remove will do, from the skill as the row shows it: a member's removal
 * of a frozen skill waits whole, and one of an Everywhere skill stops here and
 * waits for the rest. The notice afterwards says what the store did.
 */
export function removeDescription(skill: SkillWithCopy): string {
  if (!skill.reviewer) {
    if (skill.frozen) return REMOVAL_WAITS;
    if (skill.inUse.places.some((place) => place.kind === "all_users"))
      return "Stops on these computers. An admin decides for the rest.";
  }
  return REMOVE_DESCRIPTION;
}

/** The line under a removed skill's name, opened from a chat's card. */
export function removedLine(who: string, age: string): string {
  return `Removed by ${who} · ${age}. Agents no longer use it.`;
}

/**
 * A removal and a restore, each an entry of History's own: the entry's line,
 * and what History says of it in place of a comparison.
 */
export const HISTORY_EVENTS = {
  removed: {
    reason: "Removed",
    said: "Removed. Agents stopped using it, and it went under Deleted.",
  },
  restored: { reason: "Restored", said: "Brought back from Deleted." },
} as const;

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
function computersOf(madeIn: WaitingChange["environment"]): string {
  if (madeIn.name === null) return "other computers";
  return madeIn.kind === "team"
    ? `${madeIn.name}'s computers`
    : `${madeIn.name}'s own computers`;
}

export function alreadyInUseLine(madeIn: WaitingChange["environment"]): string {
  return `Already in use on ${computersOf(madeIn)}. Declining removes it there.`;
}

/** A removal that already took effect where it was made, and waits for the rest. */
export function alreadyRemovedLine(
  madeIn: WaitingChange["environment"],
): string {
  return `Removed on ${computersOf(madeIn)}. Declining restores it there.`;
}

export const ACCEPTING_RESTORES = "Accepting restores this skill.";

export function otherChangesLine(otherCount: number): string {
  return otherCount === 1
    ? "Another change is waiting on this skill. Either choice drops it."
    : `${otherCount} other changes are waiting on this skill. Either choice drops them.`;
}
