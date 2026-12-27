import type { QueryState } from "@tanstack/react-query";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import {
  skillSettingOf,
  type Author,
  type DeletedSkill,
  type ListedSkill,
  type ListedSkillSource,
  type SkillList,
  type SkillOwner,
  type SkillPlace,
  type SkillSetting,
  type SkillWithCopy,
  type TraycerSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { sourceUpdateName } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { OpenOverList } from "./skill-open-selection";

export type SkillListsStatus = "reading" | "ready" | "failed";

/**
 * A deleted skill: `restore`, the version Restore brings back, null where
 * Restore is not offered; `admin`, the person decides on the environment's
 * skills, which restoring one is, null until the list has said so; `waiting`, a
 * change waits on it.
 */
export interface DeletedRow {
  readonly skill: DeletedSkill;
  readonly restore: string | null;
  readonly admin: boolean | null;
  readonly waiting: boolean;
}

/** Reconcile the two reads once for the Deleted rows, their count and what a decided review does next. */
export function skillListsForActions(
  list: QueryState<SkillList | null> | undefined,
  deleted: QueryState<readonly DeletedSkill[] | null> | undefined,
): {
  /** The list's own. */
  readonly status: SkillListsStatus;
  /** Deleted has a current answer: what is under it, or that this person may not read it. */
  readonly deletedRead: boolean;
  /** Undefined until read, and where this person may not. */
  readonly deletedRows: readonly DeletedRow[] | undefined;
} {
  const listData = list?.data;
  const deletedData = deleted?.data;
  if (listData === null || deletedData === null)
    return {
      status: "failed",
      deletedRead: true,
      deletedRows: undefined,
    };

  const knownSkills = new Map(
    listData?.skills.map((skill) => [skill.skillId, skill]),
  );
  const removedHere = deletedData?.filter((row) => {
    const known = knownSkills.get(row.skillId);
    return (
      known === undefined ||
      (known.inUse === null && known.shared === row.deleted.version)
    );
  });
  const listFailed = list?.status === "error";
  return {
    status: skillListsStatus(currentSkillRead(list), listFailed),
    deletedRead: currentSkillRead(deleted),
    deletedRows: removedHere?.map((skill) => ({
      skill,
      restore: skill.restore,
      // An admin has to be able to restore while the list can't be read. The
      // store refuses anybody else.
      admin: listData?.reviewer ?? (listFailed ? true : null),
      waiting: (knownSkills.get(skill.skillId)?.waiting.length ?? 0) > 0,
    })),
  };
}

function skillListsStatus(ready: boolean, failed: boolean): SkillListsStatus {
  if (failed) return "failed";
  return ready ? "ready" : "reading";
}

/** These reads age out immediately for refetch-on-mount; invalidation marks an unread change. */
function currentSkillRead(read: QueryState | undefined): boolean {
  return (
    read?.status === "success" &&
    read.fetchStatus === "idle" &&
    !read.isInvalidated &&
    read.data !== undefined
  );
}

/** One row of the list: a skill with a copy in use here, or one of Traycer's skills (`skill` null). */
export interface ListRow {
  readonly key: string;
  readonly skill: SkillWithCopy | null;
  readonly name: string;
  /** The description as one line: what the row draws and what search matches. */
  readonly descriptionLine: string;
  readonly places: readonly ListPlace[];
  readonly owner: SkillOwner;
  /** The repository it was imported from, pinned ones included, or null. */
  readonly source: ListedSkillSource | null;
  readonly setting: SkillSetting;
  /** Null while agents use it. `by` turned it off, which only Traycer's skills say here. */
  readonly off: { readonly by: string | null } | null;
  readonly waiting: readonly WaitingChange[];
  /** Who made the text in use, and when; null for Traycer's. */
  readonly lastChange: {
    readonly by: Author | null;
    readonly at: number;
  } | null;
  /**
   * Set when this skill wins for no agent it reaches, or not for the bot whose
   * table it stands in (`botTableContents`), with the listed skill used
   * instead, null when that one is not listed.
   */
  readonly notInUse: { readonly usedInstead: ListedSkill | null } | null;
  readonly opens: OpenOverList;
}

/** Where every one of Traycer's skills applies: they are never narrowed. */
export const WHOLE_ENVIRONMENT: readonly ListPlace[] = [
  { kind: "all_environments" },
];

/** Every row of the environment's list: its skills with a copy in use, and Traycer's skills, also those that are off. */
export function listRows(
  environment: SkillsPickEnvironment,
  list: SkillList,
): readonly ListRow[] {
  const owner = environmentOwner(environment);
  return [
    ...list.skills
      .filter(hasCopy)
      .map((skill) =>
        rowInUse(
          skill,
          list.skills,
          environment.personal ? skill.owner : owner,
        ),
      ),
    ...list.traycerSkills.map((skill) => traycerRow(skill, owner)),
  ];
}

function hasCopy(skill: ListedSkill): skill is SkillWithCopy {
  return skill.inUse !== null;
}

function rowInUse(
  skill: SkillWithCopy,
  skills: readonly ListedSkill[],
  team: SkillOwner,
): ListRow {
  const { inUse } = skill;
  return {
    key: skill.skillId,
    skill,
    name: inUse.name,
    descriptionLine:
      inUse.description === null ? "" : collapseToSingleLine(inUse.description),
    places: listPlaces(inUse.places, team),
    owner: skill.owner,
    source: skill.source,
    setting: skillSettingOf(skill),
    off: inUse.on ? null : { by: null },
    waiting: skill.waiting,
    lastChange: { by: inUse.by, at: inUse.changedAt },
    notInUse: notInUse(skill, skills),
    opens: { kind: "skill", skillId: skill.skillId },
  };
}

function notInUse(
  skill: ListedSkill,
  skills: readonly ListedSkill[],
): ListRow["notInUse"] {
  const { usedInstead } = skill;
  if (usedInstead === null) return null;
  return {
    usedInstead: skills.find((other) => other.skillId === usedInstead) ?? null,
  };
}

/** They have names and no ids. */
export function traycerRowKey(name: string): string {
  return `traycer:${name}`;
}

function traycerRow(skill: TraycerSkill, owner: SkillOwner): ListRow {
  return {
    key: traycerRowKey(skill.name),
    skill: null,
    name: skill.name,
    descriptionLine: collapseToSingleLine(skill.description),
    places: WHOLE_ENVIRONMENT,
    owner,
    source: null,
    // The app brings its new texts, and nobody sets another mode.
    setting: "auto_update",
    off: skill.off,
    waiting: [],
    lastChange: null,
    notInUse: null,
    opens: { kind: "traycer-skill", name: skill.name },
  };
}

/** The key of Traycer's skills among the values of "Source". */
export const TRAYCER_SOURCE = "traycer";

/** The same of the environment's own, from no repository. */
export const OWN_SOURCE = "here";

/**
 * Where a skill comes from, as "Source" tells it: Traycer, the team whose skill
 * reaches Personal, its repository, or none of these, the environment's own.
 */
export function sourceKey(
  environment: SkillsPickEnvironment,
  row: ListRow,
): string {
  if (row.skill === null) return TRAYCER_SOURCE;
  if (!ownedHere(environment, row.owner))
    return `team:${row.owner.environmentId ?? ""}`;
  return row.source === null
    ? OWN_SOURCE
    : `repository:${sourceRepositoryName(row.source)}`;
}

/** The repository a skill comes from, with its folder where only that is followed or imported from: two of one repository are two sources. */
export function sourceRepositoryName({
  label,
  subpath,
}: ListedSkillSource): string {
  return subpath === "" ? label : `${label}/${subpath}`;
}

/**
 * A place as a list shows it. Personal lists the skills of several teams, so
 * one that everyone gets says of which team.
 */
export type ListPlace =
  | Exclude<SkillPlace, { readonly kind: "all_users" }>
  | { readonly kind: "all_users"; readonly team: SkillOwner };

export function listPlaces(
  places: readonly SkillPlace[],
  team: SkillOwner,
): readonly ListPlace[] {
  return places.map((place) =>
    place.kind === "all_users" ? { ...place, team } : place,
  );
}

/** Who gets a skill, a key for each of its places. */
export function whoKeys(row: ListRow): readonly string[] {
  return [...new Set(row.places.map(placeKey))];
}

/**
 * The tasks this person cannot open share one key, and so do such bots of one
 * task: nothing tells them apart on screen.
 */
export function placeKey(place: ListPlace): string {
  switch (place.kind) {
    case "all_users":
      return `everyone:${place.team.environmentId ?? ""}`;
    case "environment":
    case "all_environments":
      return "environment";
    case "factory":
      return taskKey(place.taskId, place.name);
    case "bot":
      return place.name === null
        ? `bot:${taskKey(place.taskId, place.taskName)}:`
        : `bot:${place.taskId ?? ""}:${place.chatId}`;
  }
}

function taskKey(taskId: string | null, name: string | null): string {
  return `task:${name === null || taskId === null ? "" : taskId}`;
}

/** Whose the environment's own skills are. */
export function environmentOwner(
  environment: SkillsPickEnvironment,
): SkillOwner {
  return environment.personal
    ? { kind: "user", name: null, environmentId: environment.environmentId }
    : {
        kind: "team",
        name: environment.name,
        environmentId: environment.environmentId,
      };
}

/** In Personal, a team's skill arrives from outside; a team's environment lists only its own. */
export function ownedHere(
  environment: SkillsPickEnvironment,
  owner: SkillOwner,
): boolean {
  return !environment.personal || owner.kind === "user";
}

/** A row the search leaves: its name or its description holds what was typed, in any case. */
export function rowMatches(row: ListRow, search: string): boolean {
  const needle = search.trim().toLowerCase();
  return `${row.name}\n${row.descriptionLine}`.toLowerCase().includes(needle);
}

/**
 * Orders waiting changes on one skill newest first, placing an agent or person
 * proposal ahead of a source update on an identical timestamp, then by version.
 */
export function orderedWaitingChanges(
  changes: readonly WaitingChange[],
): readonly WaitingChange[] {
  return [...changes].sort((a, b) => {
    if (a.at !== b.at) return b.at - a.at;
    const aSource = sourceUpdateName(a) !== null;
    const bSource = sourceUpdateName(b) !== null;
    if (aSource !== bSource) return aSource ? 1 : -1;
    if (a.version !== b.version) return a.version < b.version ? -1 : 1;
    return 0;
  });
}

/**
 * One row of Needs approval: one per skill with waiting changes, matching
 * backend reconciliation where one decision settles the skill.
 */
export interface WaitingRow {
  readonly skill: ListedSkill;
  /** Every waiting change on this skill, newest first. */
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  /** One-line description for the row. */
  readonly descriptionLine: string;
  /** Where the skill or waiting change applies here, for the reach chip. */
  readonly places: readonly ListPlace[];
  /** Newest waiting timestamp across `changes`: the row's age, and its place. */
  readonly latestAt: number;
}

/**
 * Needs approval, one row per skill, the newest change first: every skill of the
 * environment with a change waiting, also a new one and a removed one whose
 * restore waits. A team's skill in Personal is that team's to decide.
 */
export function waitingRows(
  environment: SkillsPickEnvironment,
  skills: readonly ListedSkill[],
): readonly WaitingRow[] {
  return skills
    .filter((skill) => ownedHere(environment, skill.owner))
    .flatMap((skill): WaitingRow[] => {
      if (skill.waiting.length === 0) return [];
      const [first, ...rest] = orderedWaitingChanges(skill.waiting);
      const changes = [first, ...rest] as const;
      return [
        {
          skill,
          changes,
          descriptionLine: waitingRowDescription(skill, changes),
          places: listPlaces(
            waitingRowPlaces(skill, changes),
            environmentOwner(environment),
          ),
          latestAt: first.at,
        },
      ];
    })
    .sort(waitingRowOrder);
}

function waitingRowDescription(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): string {
  if (
    skill.inUse?.description !== undefined &&
    skill.inUse.description !== null
  )
    return collapseToSingleLine(skill.inUse.description);
  for (const change of changes) {
    if (change.description !== null)
      return collapseToSingleLine(change.description);
  }
  return "";
}

function waitingRowPlaces(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): readonly SkillPlace[] {
  if (changes.length === 1) {
    const [only] = changes;
    if (!only.gone && only.places.length > 0) return only.places;
    return skill.inUse?.places ?? [];
  }
  if (skill.inUse !== null) return skill.inUse.places;
  const withPlaces = changes.find(
    (change) => !change.gone && change.places.length > 0,
  );
  return withPlaces?.places ?? [];
}

/**
 * Needs approval's order: the skill with the newest change first, tie-broken by
 * skill id, so each has one place a review steps from, also once it leaves.
 */
export function waitingRowOrder(
  a: Pick<WaitingRow, "skill" | "latestAt">,
  b: Pick<WaitingRow, "skill" | "latestAt">,
): number {
  if (a.latestAt !== b.latestAt) return b.latestAt - a.latestAt;
  if (a.skill.skillId !== b.skill.skillId)
    return a.skill.skillId < b.skill.skillId ? -1 : 1;
  return 0;
}
