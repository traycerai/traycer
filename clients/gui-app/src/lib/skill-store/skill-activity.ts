import type { ActivityChange, ActivitySkill } from "./skill-store-answers";
import { authorName } from "./skill-store-words";

/** Activity's periods as its list offers them, with the words over the left side of View. */
export const ACTIVITY_PERIODS = [
  { hours: 1, label: "Last hour", then: "An hour ago" },
  { hours: 12, label: "Last 12 hours", then: "12 hours ago" },
  { hours: 24, label: "Last day", then: "A day ago" },
  { hours: 168, label: "Last 7 days", then: "7 days ago" },
  { hours: 720, label: "Last 30 days", then: "30 days ago" },
] as const;

export type ActivityPeriod = (typeof ACTIVITY_PERIODS)[number];

/** Activity opens on the last 7 days. */
export const OPENING_PERIOD: ActivityPeriod = ACTIVITY_PERIODS[3];

/**
 * Where an activity read starts: after the person's seen moment in the
 * environment (the bell's line and the tab's dot), or one of the tab's periods
 * back from now.
 */
export type SkillActivitySince =
  | { readonly kind: "seen" }
  | { readonly kind: "hours"; readonly hours: ActivityPeriod["hours"] };

export const SINCE_SEEN: SkillActivitySince = { kind: "seen" };

/** Activity's line when the period holds no change, in the period's own words. */
export function noChangesIn(period: ActivityPeriod): string {
  return `No changes in the ${period.label.toLowerCase()}.`;
}

/**
 * The period ends with the skill removed: its newest change removed it and
 * nothing is in use here now. A skill that only stopped applying here has
 * nothing in use either, but its newest change was not a removal.
 */
export function endsRemoved(skill: ActivitySkill): boolean {
  return skill.changes[0].change.kind === "removed" && skill.now === null;
}

/**
 * What happened to a skill over the period, one sum however many times it
 * changed: a removal it is still under, else a creation, else its edits, a
 * change of where it applies, a removal that did not last and a restore.
 */
export function activitySummary(skill: ActivitySkill): string {
  const { changes } = skill;
  if (endsRemoved(skill)) return "Removed";
  const happened = (kind: ActivityChange["change"]["kind"]): boolean =>
    changes.some((entry) => entry.change.kind === kind);
  const edits = changes.filter(
    (entry) => entry.change.kind === "changed" && entry.change.text,
  ).length;
  if (happened("created"))
    return edits === 0 ? "Created" : "Created and edited";
  const moved = changes.some(
    (entry) => entry.change.kind === "changed" && entry.change.places,
  );
  return [
    edits === 0 ? null : editWords(edits),
    moved ? "Applies to changed" : null,
    happened("removed") ? "Removed" : null,
    happened("restored") ? "Restored" : null,
  ]
    .filter((words) => words !== null)
    .join(" · ");
}

function editWords(edits: number): string {
  return edits === 1 ? "Edited" : `Edited ${String(edits)} times`;
}

/** Who made the latest change, with "+N" for the others who changed it over the period. */
export function activityAuthors(skill: ActivitySkill): string {
  const names = new Set(skill.changes.map((entry) => authorName(entry.by)));
  const latest = authorName(skill.changes[0].by);
  return names.size === 1 ? latest : `${latest} +${String(names.size - 1)}`;
}

/** The person has not seen this change: someone else made it after `newAfter`. */
export function isNewChange(change: ActivityChange, newAfter: number): boolean {
  return !change.mine && change.at > newAfter;
}

/**
 * The bell's line for one environment, from the changes that count for the
 * person: one skill's newest such change by name, or how many skills, never
 * how many edits. Null when none counts.
 */
export function changedWithoutApprovalLine(
  skills: readonly ActivitySkill[],
  environmentName: string,
): string | null {
  const told = skills.flatMap((skill) => {
    const change = skill.changes.find((entry) => entry.told);
    return change === undefined ? [] : [{ skill, change }];
  });
  const only = told.at(0);
  if (only === undefined) return null;
  if (told.length > 1)
    return `${String(told.length)} skills changed in ${environmentName}`;
  const who = authorName(only.change.by);
  const { name } = only.skill;
  switch (only.change.change.kind) {
    case "created":
      return `${who} created ${name}`;
    case "removed":
      return `${who} removed ${name}`;
    case "restored":
      return `${who} restored ${name}`;
    case "changed":
      return only.change.change.text
        ? `${who} updated ${name}`
        : `${who} changed where ${name} applies`;
  }
}
