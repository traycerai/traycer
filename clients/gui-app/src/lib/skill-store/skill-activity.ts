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

type ActivityStep = "created" | "edited" | "moved" | "removed" | "restored";

/** The steps one change took: an edit that also moved the skill took both. */
function stepsOf(change: ActivityChange["change"]): ActivityStep[] {
  switch (change.kind) {
    case "created":
    case "removed":
    case "restored":
      return [change.kind];
    case "changed":
      return [
        ...(change.text ? (["edited"] as const) : []),
        ...(change.places ? (["moved"] as const) : []),
      ];
  }
}

/** One step, or a creation and the edits right after it, with how many times in a row. */
interface ActivityRun {
  step: ActivityStep | "created and edited";
  times: number;
}

/**
 * What happened to a skill over the period, in the order it happened, joined
 * by " · ". A step repeated in a row is said once, and only edits say how many
 * ("Edited 2 times"); a creation with the edits right after it reads "Created
 * and edited". So a skill created, removed and restored reads "Created ·
 * Removed · Restored".
 */
export function activitySummary(skill: ActivitySkill): string {
  const runs: ActivityRun[] = [];
  for (const entry of [...skill.changes].reverse()) {
    for (const step of stepsOf(entry.change)) {
      const last = runs.at(-1);
      if (last?.step === "created" && step === "edited")
        last.step = "created and edited";
      else if (
        last !== undefined &&
        (last.step === step ||
          (last.step === "created and edited" && step === "edited"))
      )
        last.times += 1;
      else runs.push({ step, times: 1 });
    }
  }
  return runs.map(runWords).join(" · ");
}

function runWords({ step, times }: ActivityRun): string {
  switch (step) {
    case "created":
      return "Created";
    case "created and edited":
      return "Created and edited";
    case "edited":
      return times === 1 ? "Edited" : `Edited ${String(times)} times`;
    case "moved":
      return "Applies to changed";
    case "removed":
      return "Removed";
    case "restored":
      return "Restored";
  }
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

/** The bell's line for one environment, and its newest change's time. */
export interface ChangedWithoutApproval {
  readonly text: string;
  readonly at: number;
}

/**
 * The bell's line for one environment, from the changes that count for the
 * person: one skill's newest such change by name, or how many skills, never
 * how many edits. Null when none counts.
 */
export function changedWithoutApproval(
  skills: readonly ActivitySkill[],
  environmentName: string,
): ChangedWithoutApproval | null {
  const told = skills.flatMap((skill) => {
    const change = skill.changes.find((entry) => entry.told);
    return change === undefined ? [] : [{ skill, change }];
  });
  if (told.length === 0) return null;
  const at = Math.max(...told.map((entry) => entry.change.at));
  return { text: changedWithoutApprovalText(told, environmentName), at };
}

function changedWithoutApprovalText(
  told: readonly {
    readonly skill: ActivitySkill;
    readonly change: ActivityChange;
  }[],
  environmentName: string,
): string {
  const [only] = told;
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
