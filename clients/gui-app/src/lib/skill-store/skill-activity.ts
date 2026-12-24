import type {
  ActivityChange,
  ActivitySkill,
  PullRequestEvent,
} from "./skill-store-answers";
import { authorName } from "./skill-store-words";

/** Activity's periods as its list offers them. */
export const ACTIVITY_PERIODS = [
  { hours: 1, label: "Last hour" },
  { hours: 12, label: "Last 12 hours" },
  { hours: 24, label: "Last day" },
  { hours: 168, label: "Last 7 days" },
  { hours: 720, label: "Last 30 days" },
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

/** What a change did to the skill. One that edited it and moved it did both. */
export function changeWords({ change }: ActivityChange): string {
  switch (change.kind) {
    case "created":
      return "Created";
    case "removed":
      return "Removed";
    case "restored":
      return "Restored";
    case "changed":
      return [
        ...(change.text ? ["Edited"] : []),
        ...(change.places ? ["Applies to changed"] : []),
      ].join(" · ");
  }
}

/** The two sides View shows; without `after`, only what was here. */
export type ChangeView =
  | { readonly before: string | null; readonly after: string }
  | { readonly before: string; readonly after: null };

/**
 * What View shows of a change: the skill just before it beside the version it
 * made, or only the skill before one that left nothing of it here (a removal,
 * or a move to where this environment is not). Null for any other change
 * without a `version`, from a store that does not say what it made.
 */
export function viewOf({
  change,
  before,
  version,
}: ActivityChange): ChangeView | null {
  if (version !== null) return { before, after: version };
  const leftNothing =
    change.kind === "removed" || (change.kind === "changed" && change.places);
  return leftNothing && before !== null ? { before, after: null } : null;
}

/** The person has not seen this: it is not their own, and came after `newAfter`. */
export function isNewSince(
  happened: Pick<ActivityChange | PullRequestEvent, "mine" | "at">,
  newAfter: number,
): boolean {
  return !happened.mine && happened.at > newAfter;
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
