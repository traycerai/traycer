import type { QueryState } from "@tanstack/react-query";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import {
  type Author,
  type DeletedSkill,
  type ListedSkill,
  type ListedSkillSource,
  type SkillInUse,
  type SkillList,
  type SkillMode,
  type SkillOwner,
  type SkillPlace,
  type TraycerSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  sourceUpdateName,
  type TaskOrBotPlace,
} from "@/lib/skill-store/skill-store-words";
import {
  environmentPick,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import type { SkillTicks } from "./skill-list-view";
import type { OpenOverList } from "./skill-open-selection";

export type SkillListsStatus = "reading" | "ready" | "failed";

/**
 * A skill under Deleted: `restore`, the version Restore brings back, null
 * where Restore is not offered; `waiting`, a change waits on it.
 */
export interface DeletedRow {
  readonly skill: DeletedSkill;
  readonly restore: string | null;
  readonly waiting: boolean;
}

/** One of Traycer's skills under Deleted: who removed it here (null for an account that is gone) and when, or `at` null for one that arrived off. */
export interface RemovedTraycerSkill {
  readonly name: string;
  readonly by: string | null;
  readonly at: number | null;
}

export interface DeletedSkillsView {
  readonly rows: readonly DeletedRow[] | undefined;
  readonly traycerSkills: readonly RemovedTraycerSkill[];
  readonly failed: boolean;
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
  readonly deletedView: DeletedSkillsView;
} {
  const listData = list?.data;
  const deletedData = deleted?.data;
  if (listData === null || deletedData === null)
    return {
      status: "failed",
      deletedRead: true,
      deletedView: { rows: undefined, traycerSkills: [], failed: true },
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
  const deletedFailed = deleted?.status === "error";
  return {
    status: skillListsStatus(currentSkillRead(list), listFailed),
    deletedRead: currentSkillRead(deleted),
    deletedView: {
      failed: deletedFailed || (removedHere !== undefined && listFailed),
      rows: removedHere?.map((skill) => ({
        skill,
        restore: skill.restore,
        waiting: (knownSkills.get(skill.skillId)?.waiting.length ?? 0) > 0,
      })),
      traycerSkills:
        listData?.traycerSkills.flatMap(({ name, off }) =>
          off === null ? [] : [{ name, ...off }],
        ) ?? [],
    },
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

/** One row of the list: a skill with a copy in use here, or one of Traycer's skills (`skill` null) that is on here. */
export interface ListRow {
  readonly key: string;
  readonly skill: ListedSkill | null;
  readonly name: string;
  /** The description as one line: what the row draws and what search matches. */
  readonly descriptionLine: string;
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
  /** The repository it was imported from, pinned ones included, or null. */
  readonly source: ListedSkillSource | null;
  /** Null for Traycer's skills, which only follow Traycer. */
  readonly mode: SkillMode | null;
  readonly waiting: readonly WaitingChange[];
  /** Who made the text in use, and when; null for Traycer's. */
  readonly lastChange: {
    readonly by: Author | null;
    readonly at: number;
  } | null;
  /**
   * Set when this skill wins for no agent it reaches, with the listed skill
   * used instead, null when that one is not listed.
   */
  readonly notInUse: { readonly usedInstead: ListedSkill | null } | null;
  readonly opens: OpenOverList;
}

/** Where every one of Traycer's skills applies: they are never narrowed. */
const WHOLE_ENVIRONMENT: SkillInUse["places"] = [{ kind: "all_environments" }];

/** Every row of the environment's list: its skills with a copy in use, and Traycer's skills that are on. */
export function listRows(
  environment: SkillsPickEnvironment,
  list: SkillList,
): readonly ListRow[] {
  const owner = environmentOwner(environment);
  return [
    ...list.skills.flatMap((skill) =>
      skill.inUse === null ? [] : [rowInUse(skill, skill.inUse, list.skills)],
    ),
    ...list.traycerSkills.flatMap((skill) =>
      skill.off === null ? [traycerRow(skill, owner)] : [],
    ),
  ];
}

function rowInUse(
  skill: ListedSkill,
  inUse: SkillInUse,
  skills: readonly ListedSkill[],
): ListRow {
  return {
    key: skill.skillId,
    skill,
    name: inUse.name,
    descriptionLine:
      inUse.description === null ? "" : collapseToSingleLine(inUse.description),
    places: inUse.places,
    owner: skill.owner,
    source: skill.source,
    mode: skill.mode,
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

function traycerRow(skill: TraycerSkill, owner: SkillOwner): ListRow {
  return {
    key: `traycer:${skill.name}`,
    skill: null,
    name: skill.name,
    descriptionLine: collapseToSingleLine(skill.description),
    places: WHOLE_ENVIRONMENT,
    owner,
    source: null,
    mode: null,
    waiting: [],
    lastChange: null,
    notInUse: null,
    opens: { kind: "traycer-skill", name: skill.name },
  };
}

/** The key of Traycer's skills among the values of "Source". */
export const TRAYCER_SOURCE = "traycer";

/**
 * Where a skill comes from, as "Source" tells it: Traycer, the team whose skill
 * reaches Personal, its repository, or none of these, made here.
 */
export function sourceKey(
  environment: SkillsPickEnvironment,
  row: ListRow,
): string {
  if (row.skill === null) return TRAYCER_SOURCE;
  if (!ownedHere(environment, row.owner))
    return `team:${row.owner.environmentId ?? ""}`;
  return row.source === null ? "here" : `repository:${row.source.label}`;
}

/** Who gets a skill, a key for each of its places. */
export function whoKeys(row: ListRow): readonly string[] {
  return [...new Set(row.places.map(placeKey))];
}

/**
 * The tasks this person cannot open share one key, and so do such bots of one
 * task: nothing tells them apart on screen.
 */
export function placeKey(place: SkillPlace): string {
  switch (place.kind) {
    case "all_users":
      return "everywhere";
    case "environment":
    case "all_environments":
      return "environment";
    case "factory":
      return taskKey(place.taskId, place.name);
    case "bot":
      return `bot:${taskKey(place.taskId, place.taskName)}:${place.name === null ? "" : place.chatId}`;
  }
}

function taskKey(taskId: string | null, name: string | null): string {
  return `task:${name === null || taskId === null ? "" : taskId}`;
}

/** The ticks let the row through: any ticked value of a filter, in both filters. */
export function rowTicked(
  environment: SkillsPickEnvironment,
  row: ListRow,
  { who, source }: SkillTicks,
): boolean {
  return (
    (who.size === 0 || whoKeys(row).some((key) => who.has(key))) &&
    (source.size === 0 || source.has(sourceKey(environment, row)))
  );
}

function environmentOwner(environment: SkillsPickEnvironment): SkillOwner {
  return environment.personal
    ? { kind: "user", name: null, environmentId: environment.environmentId }
    : {
        kind: "team",
        name: environment.name,
        environmentId: environment.environmentId,
      };
}

/** Rows under one sub-heading: a task or bot inside the pick, or where rows from outside it come from. */
export interface SubGroup {
  readonly key: string;
  readonly heading: string;
  /** What pressing the heading picks; null for Traycer's skills and a task or bot this person cannot open. */
  readonly picks: SkillsPick | null;
  readonly rows: readonly ListRow[];
}

/**
 * What a pick lists, in three groups: the skills set on it; those set on the
 * tasks and bots inside it (an environment's tasks then bots, a task's bots;
 * a bot has none); and those that reach it from outside (a bot's task, the
 * environment, in Personal each team's Everywhere skills, and Traycer's
 * skills, last). A skill set on several of them is listed under each.
 */
export interface PickList {
  readonly own: readonly ListRow[];
  readonly inside: readonly SubGroup[];
  readonly outside: readonly SubGroup[];
}

type Slot =
  | { readonly group: "own" }
  | { readonly group: "inside"; readonly place: TaskOrBotPlace }
  | { readonly group: "outside"; readonly from: Source };

type Source =
  | { readonly kind: "task"; readonly place: FactoryPlace }
  | { readonly kind: "environment"; readonly owner: SkillOwner }
  | { readonly kind: "traycer" };

type FactoryPlace = Extract<TaskOrBotPlace, { kind: "factory" }>;

/** The key of the sub-group of Traycer's skills. */
export const FROM_TRAYCER = "from-traycer";

const TRAYCER = {
  group: "outside",
  from: { kind: "traycer" },
} as const satisfies Slot;

export function pickList(pick: SkillsPick, rows: readonly ListRow[]): PickList {
  const own: ListRow[] = [];
  const groups = new Map<string, Placed & { readonly rows: ListRow[] }>();
  const slotted = (slot: Exclude<Slot, { group: "own" }>) => {
    const placed = subGroupOf(pick, slot);
    const known = groups.get(placed.key);
    if (known !== undefined) return known.rows;
    const fresh: Placed & { readonly rows: ListRow[] } = {
      ...placed,
      rows: [],
    };
    groups.set(placed.key, fresh);
    return fresh.rows;
  };
  for (const row of rows)
    for (const slot of row.skill === null
      ? [TRAYCER]
      : slotsOf(pick, row.places, row.owner))
      (slot.group === "own" ? own : slotted(slot)).push(row);
  const sorted = [...groups.values()].sort(
    (a, b) => a.rank - b.rank || a.sortName.localeCompare(b.sortName),
  );
  const inside = sorted.filter((group) => group.rank < INSIDE_RANKS);
  const outside = sorted.filter((group) => group.rank >= INSIDE_RANKS);
  const forAgent = markedForAgent(pick, [
    ...own,
    ...outside.flatMap((group) => group.rows),
  ]);
  const subGroup =
    (mark: (row: ListRow) => ListRow) =>
    ({ key, heading, picks, rows: listed }: (typeof sorted)[number]) => ({
      key,
      heading,
      picks,
      rows: byName(listed.map(mark)),
    });
  return {
    own: byName(own.map(forAgent)),
    inside: inside.map(subGroup((row) => row)),
    outside: outside.map(subGroup(forAgent)),
  };
}

/** How narrowly a skill reaches an agent, narrowest first, as `skill-precedence.ts` ranks them. */
const AGENT_LEVELS = {
  bot: 0,
  factory: 1,
  environment: 2,
  all_environments: 3,
  all_users: 4,
} as const;

/**
 * On a task or a bot, a skill listed from further out loses its name to a
 * same-name one nearer the pick, as the pick's agents are given them: a bot's
 * own, then its task's, the environment's, then every user's. Skills at one
 * level keep the service's mark, which settles those.
 * An environment's agents differ in what reaches them, so its view keeps the
 * service's marks alone.
 */
function markedForAgent(
  pick: SkillsPick,
  listed: readonly ListRow[],
): (row: ListRow) => ListRow {
  if (pick.kind === "environment") return (row) => row;
  const nearest = new Map<string, { level: number; row: ListRow }>();
  for (const row of listed) {
    const level = levelForAgent(pick, row);
    const held = nearest.get(row.name);
    // At one level the service's mark settles the tie, so the row it leaves
    // in use is the one named as used instead.
    const settlesTie =
      held !== undefined &&
      level === held.level &&
      held.row.notInUse !== null &&
      row.notInUse === null;
    if (held === undefined || level < held.level || settlesTie)
      nearest.set(row.name, { level, row });
  }
  return (row) => {
    const winner = nearest.get(row.name);
    if (
      row.notInUse !== null ||
      winner === undefined ||
      levelForAgent(pick, row) <= winner.level
    )
      return row;
    return { ...row, notInUse: { usedInstead: winner.row.skill } };
  };
}

function levelForAgent(
  pick: Exclude<SkillsPick, { kind: "environment" }>,
  row: ListRow,
): number {
  return Math.min(
    ...row.places.map((place) => {
      switch (place.kind) {
        // A chat id is unique only within its task, as `slotsOf` places it.
        case "bot":
          return pick.kind === "bot" &&
            place.chatId === pick.chatId &&
            place.taskId === pick.taskId
            ? AGENT_LEVELS.bot
            : Number.POSITIVE_INFINITY;
        case "factory":
          return place.taskId === pick.taskId
            ? AGENT_LEVELS.factory
            : Number.POSITIVE_INFINITY;
        default:
          return AGENT_LEVELS[place.kind];
      }
    }),
  );
}

function byName(rows: readonly ListRow[]): readonly ListRow[] {
  return [...rows].sort((a, b) => a.name.localeCompare(b.name));
}

/** Where a skill with these places is listed for the pick; nowhere when it reaches no agent of it. */
function slotsOf(
  pick: SkillsPick,
  places: readonly SkillPlace[],
  owner: SkillOwner,
): readonly Slot[] {
  const tasksAndBots = places.filter(
    (place): place is TaskOrBotPlace =>
      place.kind === "factory" || place.kind === "bot",
  );
  if (tasksAndBots.length < places.length) {
    if (pick.kind === "environment" && ownedHere(pick.environment, owner))
      return [{ group: "own" }];
    return [{ group: "outside", from: { kind: "environment", owner } }];
  }
  return tasksAndBots.flatMap((place): Slot[] => {
    switch (pick.kind) {
      case "environment":
        return [{ group: "inside", place }];
      case "task":
        if (place.taskId !== pick.taskId) return [];
        return place.kind === "factory"
          ? [{ group: "own" }]
          : [{ group: "inside", place }];
      case "bot":
        if (place.kind === "bot")
          return place.chatId === pick.chatId && place.taskId === pick.taskId
            ? [{ group: "own" }]
            : [];
        return place.taskId === pick.taskId
          ? [{ group: "outside", from: { kind: "task", place } }]
          : [];
    }
  });
}

/** In Personal, a team's skill arrives from outside; a team's environment lists only its own. */
function ownedHere(
  environment: SkillsPickEnvironment,
  owner: SkillOwner,
): boolean {
  return !environment.personal || owner.kind === "user";
}

/** A sub-heading before its rows, with where it sorts. */
interface Placed {
  readonly key: string;
  readonly heading: string;
  readonly picks: SkillsPick | null;
  /** Tasks, then bots, inside; then a bot's task, the environment, teams, Traycer. */
  readonly rank: number;
  readonly sortName: string;
}

/** Ranks below this are inside the pick. */
const INSIDE_RANKS = 2;

function subGroupOf(
  pick: SkillsPick,
  slot: Exclude<Slot, { group: "own" }>,
): Placed {
  return slot.group === "inside"
    ? insideGroupOf(pick, slot.place)
    : outsideGroupOf(pick, slot.from);
}

function insideGroupOf(pick: SkillsPick, place: TaskOrBotPlace): Placed {
  if (place.kind === "factory")
    return {
      key: `task:${place.taskId}`,
      heading: `Task · ${place.name ?? "A task"}`,
      picks:
        place.name === null ? null : taskPick(pick, place.taskId, place.name),
      rank: 0,
      sortName: place.name ?? "",
    };
  return {
    // A chat id is unique only within its task.
    key: `bot:${place.taskId ?? ""}:${place.chatId}`,
    heading: `Bot · ${place.name ?? "A bot"}`,
    picks:
      place.name === null || place.taskId === null
        ? null
        : {
            kind: "bot",
            taskId: place.taskId,
            chatId: place.chatId,
            name: place.name,
            appearance: place.appearance,
            // Only a task's own list knows the name of the task its bots are in.
            taskName: pick.kind === "task" ? pick.name : null,
            environment: pick.environment,
          },
    rank: 1,
    sortName: place.name ?? "",
  };
}

function outsideGroupOf(pick: SkillsPick, from: Source): Placed {
  switch (from.kind) {
    case "task":
      return {
        key: `from-task:${from.place.taskId}`,
        heading: `From its task · ${from.place.name ?? "A task"}`,
        picks:
          from.place.name === null
            ? null
            : taskPick(pick, from.place.taskId, from.place.name),
        rank: 2,
        sortName: "",
      };
    case "environment":
      return environmentGroupOf(pick, from.owner);
    case "traycer":
      return {
        key: FROM_TRAYCER,
        heading: "From Traycer · built-in",
        picks: null,
        rank: 5,
        sortName: "",
      };
  }
}

/** Where skills of a whole environment come from: the pick's own, or in Personal, a team's. */
function environmentGroupOf(pick: SkillsPick, owner: SkillOwner): Placed {
  if (ownedHere(pick.environment, owner))
    return {
      key: "from-environment",
      heading: `From ${pick.environment.name}`,
      picks: environmentPick(pick.environment),
      rank: 3,
      sortName: "",
    };
  const name = owner.name ?? "A team";
  const { environmentId } = owner;
  return {
    key: `from-team:${environmentId ?? name}`,
    heading: `From ${name}`,
    picks:
      environmentId === null
        ? null
        : environmentPick({ environmentId, name, personal: false }),
    rank: 4,
    sortName: name,
  };
}

function taskPick(pick: SkillsPick, taskId: string, name: string): SkillsPick {
  return { kind: "task", taskId, name, environment: pick.environment };
}

/** Each row once per place it is listed; what the Skills tab counts. */
export function listedRows(list: PickList): readonly ListRow[] {
  return [
    ...list.own,
    ...[...list.inside, ...list.outside].flatMap((group) => group.rows),
  ];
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
 * One row of Needs approval: one per skill with waiting changes in the current
 * pick, matching backend reconciliation where one decision settles the skill.
 */
export interface WaitingRow {
  readonly skill: ListedSkill;
  /** Every waiting change on this skill, newest first. */
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  /** One-line description for the row. */
  readonly descriptionLine: string;
  /** Where the skill or waiting change applies here, for the reach chip. */
  readonly places: readonly SkillPlace[];
  /** Earliest waiting timestamp across `changes`, used for longest-waiting-first order. */
  readonly oldestAt: number;
  /** Newest waiting timestamp across `changes`, shown as the row's age. */
  readonly latestAt: number;
}

/**
 * Needs approval, one row per skill, longest waiting first: every skill of the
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
          places: waitingRowPlaces(skill, changes),
          oldestAt: Math.min(...changes.map((change) => change.at)),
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
 * Needs approval's order: the longest waiting skill first, tie-broken by skill
 * id, so each skill has one place a review steps from, also once it leaves.
 */
export function waitingRowOrder(
  a: Pick<WaitingRow, "skill" | "oldestAt">,
  b: Pick<WaitingRow, "skill" | "oldestAt">,
): number {
  if (a.oldestAt !== b.oldestAt) return a.oldestAt - b.oldestAt;
  if (a.skill.skillId !== b.skill.skillId)
    return a.skill.skillId < b.skill.skillId ? -1 : 1;
  return 0;
}
