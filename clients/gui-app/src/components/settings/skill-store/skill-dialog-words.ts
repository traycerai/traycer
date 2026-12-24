import type {
  ListedSkillSource,
  SkillDerivation,
  SkillMode,
  SkillSource,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  frozenDescription,
  skillModeLabel,
} from "@/lib/skill-store/skill-store-words";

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
 * A change an admin declined, beside the version it was decided against, which
 * another change accepted at once may have replaced.
 */
export const DECLINED_DIFF_HEADINGS: DiffHeadings = {
  before: "Before",
  after: "Declined",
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

/** The one question before "Applies to" narrows a skill; the line under it says who loses it. */
export function narrowTitle(name: string): string {
  return `Narrow ${name}?`;
}

/** Under Add skill's drop area, for anything given that is not one skill. */
export function notASkillLine(label: string): string {
  return `${label} is not a skill. It needs a SKILL.md with a name and a description.`;
}

/** Beside the name Add skill read, when the environment already has a skill of that name. */
export const NAME_ALREADY_HERE = "Already here. Rename it in the file.";

/** In the same place, for a name only Traycer's skills may have. */
export const NAME_IS_TRAYCERS =
  "Names that start with traycer- are Traycer's. Rename it in the file.";

/** The setting's tooltip for a member, who cannot change it. */
export const LOCK_TOOLTIP_MEMBER = "Only admins change this.";

export interface SkillModeOption {
  readonly mode: SkillMode;
  readonly label: string;
  readonly description: string;
}

/**
 * The dropdown options for a skill's setting: following its source is one only
 * when the skill was imported from a branch, whose updates it can take.
 */
export function skillModeOptions(
  source: SkillSource | null,
  personal: boolean,
): readonly SkillModeOption[] {
  const acceptor = personal ? "you accept" : "an admin accepts";
  const option = (mode: SkillMode, description: string): SkillModeOption => ({
    mode,
    label: skillModeLabel(mode, source),
    description,
  });
  if (source === null)
    return [
      option("self_evolving", "Agents change it at once."),
      option("supervised", `Nothing changes until ${acceptor} it.`),
      option("frozen", frozenDescription(source)),
    ];
  const waiter = personal ? "you" : "an admin";
  return [
    option(
      "auto_update",
      `Always the repository's version. An agent's change waits for ${waiter}.`,
    ),
    option(
      "self_evolving",
      `Agents change it at once. An update from ${source.label} waits for ${waiter}.`,
    ),
    option(
      "supervised",
      `Nothing changes until ${acceptor} it, an update from ${source.label} included.`,
    ),
    option("frozen", frozenDescription(source)),
  ];
}

/** Confirmation dialog when switching a Customized skill back to its source. */
export function followAgainTitle(source: SkillSource): string {
  return `Follow ${source.label} again?`;
}

export function followAgainDescription(
  source: SkillSource,
  personal: boolean,
): string {
  const edits = personal ? "your edits" : "your team's edits";
  return `Agents will use the latest version from ${source.label}, replacing ${edits}. Your earlier version stays in History if you want to restore it.`;
}

export function followAgainAction(source: SkillSource): string {
  return `Follow ${source.label}`;
}

/** Confirmation dialog when restoring a changed version from History onto a skill that takes its source's updates. */
export const RESTORE_STOPS_FOLLOWING_TITLE = "Restore this version?";

export function restoreStopsFollowingDescription(personal: boolean): string {
  return personal
    ? "Agents will use these edits again, and this skill will move to Supervised so future changes wait for your approval."
    : "Agents will use these edits again, and this skill will move to Supervised so future changes wait for approval.";
}

/** Notice in the review dialog when accepting a text change on a skill that takes its source's updates. */
export function acceptingStopsFollowingNotice(personal: boolean): string {
  return personal
    ? "Accepting moves this skill to Supervised so future changes wait for your approval."
    : "Accepting moves this skill to Supervised so future changes wait for approval.";
}

/** A chip beside a skill's name, and what its tooltip says, null for one with none. */
export interface SkillMark {
  readonly label: string;
  readonly tooltip: string | null;
}

/** The source chip beside an imported skill's name (From <repo>). */
export function sourceMark(source: ListedSkillSource): SkillMark {
  if (source.refKind === "pinned") {
    const shortSha =
      source.commitSha !== null
        ? source.commitSha.slice(0, 7)
        : (source.ref ?? "");
    return {
      label: `From ${source.label}`,
      tooltip: `Taken at commit ${shortSha}. It will not update.`,
    };
  }
  if (source.ref !== null) {
    const pathPart = source.subpath.length > 0 ? ` (${source.subpath})` : "";
    return {
      label: `From ${source.label}`,
      tooltip: `From ${source.label}, ${source.ref}${pathPart}.`,
    };
  }
  return {
    label: `From ${source.label}`,
    tooltip: `Imported from ${source.label}.`,
  };
}

/** The chip beside one of Traycer's skills. */
export const TRAYCER_SKILL_MARK: SkillMark = {
  label: "Built-in",
  tooltip: null,
};

export const CUSTOMIZED = "Customized";

/** The chip on an imported skill with edits of its own. */
export function customizedMark(
  source: ListedSkillSource,
  mode: SkillMode | null,
): SkillMark {
  return {
    label: CUSTOMIZED,
    // Nothing updates a Frozen or a pinned one, so no update waits either.
    tooltip:
      mode === "frozen" || source.refKind === "pinned"
        ? "Edited here."
        : `Updates from ${source.label} wait for approval.`,
  };
}
export const DERIVED_FROM_TOOLTIP = "Started as a copy of this skill.";

export const READ_SKILL_FAILED = "Couldn't read this skill.";

/** The tooltip on each control of an opened skill that a waiting change turns off: Applies to, Remove and Restore this version. */
export const UNAVAILABLE_WHILE_WAITING =
  "Unavailable while a change waits for approval.";

/** The tooltip on Restore this version of a skill whose text stays as it is. */
export const UNAVAILABLE_WHILE_FROZEN = "Unavailable while it is Frozen.";

export const READ_CHANGE_FAILED = "Couldn't read this change.";

export function removeTitle(name: string): string {
  return `Remove ${name}?`;
}

export const REMOVE_DESCRIPTION =
  "Agents stop using it. It stays under Deleted.";

/** Remove's sentence for a member on a skill that holds changes, whose removal waits. */
export const REMOVAL_WAITS = "Sends the removal to an admin for approval.";

/**
 * What Remove will do, from the skill as the row shows it: a member's removal
 * of a skill that holds changes waits whole, and one of an Everywhere skill
 * stops here and waits for the rest. The notice afterwards says what the store did.
 */
export function removeDescription(skill: SkillWithCopy): string {
  if (!skill.reviewer) {
    if (skill.mode !== "self_evolving") return REMOVAL_WAITS;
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

export function changeFrom(who: string, newSkill: boolean): string {
  return newSkill ? `New skill from ${who}` : `Change from ${who}`;
}

/** The review of a new skill: where it would apply, and the mode it has once accepted. */
export const APPLIES_TO = "Applies to";
export const ONCE_ACCEPTED = "Once accepted";

export function whyLine(reason: string): string {
  return `Why: ${reason}`;
}

/** What a version does besides its files, against the one before it. */
export const REMOVES_SKILL = "Removes this skill.";

export function renamesTo(name: string): string {
  return `Renames it to ${name}.`;
}

/** A move of where the skill applies, in the words its chip uses: "Moves it from All of acme to Everywhere." */
export function movesBetween(from: string, to: string): string {
  return `Moves it from ${from} to ${to}.`;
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
