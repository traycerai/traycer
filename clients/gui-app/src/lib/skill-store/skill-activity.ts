import type {
  ActivityChange,
  ActivitySkill,
  Author,
  PullRequestEvent,
  PullRequestSave,
  SkillActivity,
  SkillDecision,
} from "./skill-store-answers";
import {
  agentShown,
  authorName,
  authorNameInLine,
  knownMaker,
  personKey,
} from "./skill-store-words";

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

/** One thing that happened in an environment's skills: a row of Activity. */
export type Happened = {
  readonly at: number;
  readonly isNew: boolean;
} & (
  | { readonly saved: SkillRun }
  | { readonly decision: SkillDecision }
  | { readonly event: PullRequestHappening }
);

/** What happened to a pull request, or the last of the changes one agent put on it in a row. */
export type PullRequestHappening =
  | PullRequestEvent
  | (PullRequestSave & { readonly kind: "changed" });

/** What one row tells of a skill's saves, and the skill. */
export interface SkillRun {
  readonly skill: ActivitySkill;
  readonly run: ChangeRun;
}

/**
 * Everything the answer tells, newest first. `newAfter`: the moment after
 * which something is new to the person.
 */
export function whatHappened(
  answer: SkillActivity,
  newAfter: number,
): Happened[] {
  const { skills, decisions, pullRequests, laterSaves } = answer;
  return [
    ...skills.filter(appliesHere).flatMap((skill) =>
      changeRuns(
        skill.changes,
        decisions.filter((decision) => decision.skillId === skill.skillId),
      ).map((run) => ({
        at: run[0].at,
        isNew: run.some((change) => isNewSince(change, newAfter)),
        saved: { skill, run },
      })),
    ),
    ...decisions.map((decision) => ({
      at: decision.at,
      isNew: isNewSince(decision, newAfter),
      decision,
    })),
    ...pullRequests.map((event) => ({
      at: event.at,
      isNew: isNewSince(event, newAfter),
      event,
    })),
    ...lastSavesInARow(laterSaves).map((save) => ({
      at: save.at,
      isNew: save.at > newAfter,
      event: { ...save, kind: "changed" as const },
    })),
  ].sort((a, b) => b.at - a.at);
}

/** A skill reaches an agent of the environment, or did before it was removed. */
function appliesHere(skill: ActivitySkill): boolean {
  return skill.places.length > 0;
}

/** The person has not seen this: it is not their own, and came after `newAfter`. */
function isNewSince(
  happened: Pick<ActivityChange, "mine" | "at">,
  newAfter: number,
): boolean {
  return !happened.mine && happened.at > newAfter;
}

/** One change, or several saves in a row, newest first. */
type ChangeRun = ActivitySkill["changes"];

/**
 * A skill's changes as Activity's rows, newest first. Saves one bot or person
 * made of the skill in a row on one day are one run, which its creation can
 * start and an admin's decision on the skill ends. A change an admin accepted
 * has its decision's row instead; one that a decline alone came with keeps its
 * own.
 */
function changeRuns(
  changes: ActivitySkill["changes"],
  decisions: readonly SkillDecision[],
): ChangeRun[] {
  const [newest, ...older] = changes;
  const runs: [ActivityChange, ...ActivityChange[]][] = [[newest]];
  for (const change of older) {
    const run = runs[runs.length - 1];
    const later = run[run.length - 1];
    const decidedBetween = decisions.some(
      ({ at }) => change.at <= at && at <= later.at,
    );
    if (!decidedBetween && isNextSave(later, change)) run.push(change);
    else runs.push([change]);
  }
  return runs.filter(
    ([change]) =>
      !decisions.some(
        ({ at, outcome }) => outcome === "accepted" && at === change.at,
      ),
  );
}

/** `later` is the same maker's next save after `earlier`, on the same day of the reader's. */
function isNextSave(later: ActivityChange, earlier: ActivityChange): boolean {
  const maker = knownMaker(later.by);
  return (
    maker !== null &&
    maker === knownMaker(earlier.by) &&
    isPlainEdit(later) &&
    (isPlainEdit(earlier) || earlier.change.kind === "created") &&
    onOneDay(later.at, earlier.at)
  );
}

/** Changes one agent put on a pull request in a row on one day are one, told at the last. Newest first, as `saves`. */
function lastSavesInARow(saves: readonly PullRequestSave[]): PullRequestSave[] {
  return saves.filter((save, index) => {
    const next = saves.slice(0, index).findLast(({ url }) => url === save.url);
    const maker = knownMaker(save.by);
    return (
      next === undefined ||
      maker === null ||
      maker !== knownMaker(next.by) ||
      !onOneDay(save.at, next.at)
    );
  });
}

function onOneDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

function isPlainEdit({ change }: ActivityChange): boolean {
  return change.kind === "changed" && change.text && !change.places;
}

/** What was decided on. A change of where a skill applies is a Change. */
const DECIDED_KINDS = {
  new: "New skill",
  change: "Change",
  removal: "Removal",
  restore: "Restore",
  update: "Update",
} as const;

export function decisionWords({
  kind,
  outcome,
  askedBy,
}: SkillDecision): string {
  return kind === "update" && outcome === "accepted"
    ? `Updated from ${authorName(askedBy)}`
    : `${DECIDED_KINDS[kind]} ${outcome}`;
}

/**
 * Whose change it was, said after {@link decisionWords}. Null where those name
 * it already, and for an admin's own change.
 */
export function decidedFrom({
  kind,
  outcome,
  by,
  askedBy,
}: SkillDecision): string | null {
  if (kind === "update" && outcome === "accepted") return null;
  const admin = personKey(by);
  const adminsOwn =
    admin !== null &&
    agentShown(askedBy) === null &&
    admin === personKey(askedBy);
  return adminsOwn ? null : `from ${authorNameInLine(askedBy)}`;
}

/** The admin who decided, even when their agent carried the decision. */
export function decidedBy({ by }: SkillDecision): Author {
  return { ...by, bot: null, agent: null };
}

/** The whole decision in one line: whose change it was, and who decided. */
export function decisionSaid(decision: SkillDecision): string {
  const asked = `${DECIDED_KINDS[decision.kind]} from ${authorNameInLine(decision.askedBy)}`;
  const decided = decision.outcome === "accepted" ? "Accepted" : "Declined";
  return `${asked} · ${decided} by ${authorNameInLine(decidedBy(decision))}`;
}

/** What a run of changes did to the skill. A save that edited it and moved it did both. */
export function runWords(run: ChangeRun): string {
  const [{ change, by }] = run;
  if (run.length > 1)
    return run[run.length - 1].change.kind === "created"
      ? "Created and edited"
      : `Edited ${String(run.length)} times`;
  switch (change.kind) {
    case "created":
      return "Created";
    case "removed":
      return "Removed";
    case "restored":
      return "Restored";
    case "changed":
      return [
        ...(change.text
          ? [by.source === null ? "Edited" : `Updated from ${by.source}`]
          : []),
        ...(change.places ? ["Applies to changed"] : []),
      ].join(" · ");
  }
}

/** The two sides a row opens on; without `after`, only what was here. */
export type ChangeView =
  | { readonly before: string | null; readonly after: string }
  | { readonly before: string; readonly after: null };

/**
 * What a run's row opens on: the skill just before its first change beside the
 * version its last one made. Null where the server did not say which that is.
 */
export function viewOf(run: ChangeRun): ChangeView | null {
  const { version } = run[0];
  const { before } = run[run.length - 1];
  return version === undefined ? null : viewBetween(before, version);
}

/**
 * What a decision's row opens on: what the admin decided on beside what they
 * decided against. Null for a declined removal, which left the skill as it was.
 */
export function viewOfDecision({
  outcome,
  before,
  version,
}: SkillDecision): ChangeView | null {
  return outcome === "declined" && version === null
    ? null
    : viewBetween(before, version);
}

/** Only the skill before where nothing of it is left, and null where nothing was. */
function viewBetween(
  before: string | null,
  after: string | null,
): ChangeView | null {
  if (after !== null) return { before, after };
  return before === null ? null : { before, after: null };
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
