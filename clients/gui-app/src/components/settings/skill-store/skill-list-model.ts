import type { QueryState } from "@tanstack/react-query";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import {
  builtInIdOf,
  keepsStoredText,
  skillIsCustomized,
  type Author,
  type DeletedSkill,
  type ListedSkill,
  type ListedSkillSource,
  type SkillInUse,
  type SkillList,
  type SkillMode,
  type SkillOwner,
  type SkillPlace,
  type SkillSource,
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

export interface DeletedSkillsView {
  readonly rows: readonly DeletedRow[] | undefined;
  readonly failed: boolean;
}

/** Reconcile the two reads once for the Deleted rows, badge and write gates. */
export function skillListsForActions(
  list: QueryState<SkillList | null> | undefined,
  deleted: QueryState<readonly DeletedSkill[] | null> | undefined,
): {
  readonly status: SkillListsStatus;
  readonly removedHere: readonly DeletedSkill[] | undefined;
  readonly currentDeleted: readonly DeletedSkill[] | undefined;
  readonly deletedView: DeletedSkillsView;
} {
  const listData = list?.data;
  const deletedData = deleted?.data;
  if (listData === null || deletedData === null)
    return {
      status: "failed",
      removedHere: undefined,
      currentDeleted: undefined,
      deletedView: { rows: undefined, failed: true },
    };

  const knownSkills = new Map(
    listData?.skills.map((skill) => [skill.skillId, skill]),
  );
  let builtInConflict = false;
  const removedHere = deletedData?.filter((row) => {
    const known = knownSkills.get(row.skillId);
    const matches =
      known === undefined ||
      (known.inUse === null && known.shared === row.deleted.version);
    if (!matches && row.builtIn) builtInConflict = true;
    return matches;
  });
  const listReady = currentSkillRead(list);
  const deletedReady = currentSkillRead(deleted);
  const deletedFailed = deleted?.status === "error";
  const readFailed = list?.status === "error" || deletedFailed;
  return {
    status: skillListsStatus(
      listReady && deletedReady,
      readFailed || builtInConflict,
    ),
    removedHere,
    // A current tombstone decides which review opens even if Skills still
    // holds an older revision. Reconciled rows and writes use removedHere.
    currentDeleted: deletedReady ? deletedData : undefined,
    deletedView: {
      failed: removedHere === undefined ? deletedFailed : readFailed,
      rows: removedHere?.map((skill) => {
        const hasWaiting =
          (knownSkills.get(skill.skillId)?.waiting.length ?? 0) > 0;
        return {
          skill,
          restore:
            !skill.builtIn || (listReady && !hasWaiting) ? skill.restore : null,
          waiting: !skill.builtIn || listReady ? hasWaiting : false,
        };
      }),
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

/** A skill the app on a computer of the environment ships: its fixed id, its name and its `SKILL.md`'s description. */
export interface ShippedSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/**
 * One row of the list: a skill with a copy in use here, or a built-in that
 * follows the app, `skill` null for one the environment never touched.
 */
export interface ListRow {
  readonly key: string;
  readonly skill: ListedSkill | null;
  readonly name: string;
  /** The description as one line: what the row draws and what search matches. */
  readonly descriptionLine: string;
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
  /** Set on a built-in: its fixed id, and whether the environment has its own text of it. */
  readonly builtIn: {
    readonly id: string;
    readonly customized: boolean;
  } | null;
  /** Where a sourced skill came from (built-in or imported repo, including pinned), or null. */
  readonly source: SkillSource | ListedSkillSource | null;
  /** Whether a sourced skill carries local text edits here. */
  readonly customized: boolean;
  readonly mode: SkillMode;
  readonly waiting: readonly WaitingChange[];
  /** Who made the text in use, and when; null for Traycer's text as the app ships it. */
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

/** A copy of a built-in that predates places on copies applied to its whole environment. */
const WHOLE_ENVIRONMENT: SkillInUse["places"] = [{ kind: "all_environments" }];

/**
 * Every row of the environment's list: its skills with a copy in use, and
 * each built-in, from the environment's own copy where it has one, else as
 * the app ships it. `shipped` is null until a computer of the environment has
 * answered; until then a built-in is listed only from the copy, and only
 * where the copy alone says what it is. A built-in removed here is only under
 * Deleted.
 */
export function listRows(
  environment: SkillsPickEnvironment,
  skills: readonly ListedSkill[],
  shipped: readonly ShippedSkill[] | null,
  removed: readonly DeletedSkill[],
): readonly ListRow[] {
  // A built-in is matched by its fixed id: a removal from before ids names it by name.
  const removedBuiltIns = new Set(
    removed.flatMap((skill) => {
      if (skill.builtInId !== null) return [skill.builtInId];
      return skill.builtIn ? [skill.name] : [];
    }),
  );
  const shippedById = new Map(shipped?.map((skill) => [skill.id, skill]));
  const rows: ListRow[] = [];
  const copied = new Set(
    skills.flatMap((skill) =>
      skill.builtIn !== null && standsInForAppFolder(skill)
        ? [builtInIdOf(skill.builtIn)]
        : [],
    ),
  );
  for (const skill of skills) {
    if (skill.inUse !== null) {
      rows.push(rowInUse(skill, skill.inUse, skills));
      continue;
    }
    if (skill.builtIn === null) continue;
    const id = builtInIdOf(skill.builtIn);
    if (removedBuiltIns.has(id)) continue;
    const app = shippedById.get(id);
    if (
      app === undefined &&
      skill.waiting.length === 0 &&
      !keepsStoredText(skill.mode)
    )
      continue;
    const { name } = skill.builtIn;
    rows.push({
      ...asShipped({ id, name }, app?.description ?? "", skill.owner),
      skill,
      places: nonEmpty(skill.builtIn.places) ?? WHOLE_ENVIRONMENT,
      mode: skill.mode,
      waiting: skill.waiting,
      notInUse: notInUse(skill, skills),
      opens: followingOpens(skill, name),
    });
  }
  const owner = environmentOwner(environment);
  for (const app of shipped ?? [])
    if (!copied.has(app.id) && !removedBuiltIns.has(app.id))
      rows.push({
        ...asShipped(app, app.description, owner),
        notInUse: shippedNotInUse(app.name, skills),
      });
  return rows;
}

/**
 * Whether the owner's copy of a built-in stands in for the app's own folder
 * for every agent here, so Traycer's own row would only repeat it: a copy that
 * follows the app is listed as the built-in, and a changed copy that reaches
 * beyond tasks and bots is the one they all get. A changed copy on some tasks
 * or bots overrides the built-in for those alone; the rest keep Traycer's own.
 */
export function standsInForAppFolder(skill: ListedSkill): boolean {
  return (
    skill.inUse === null ||
    skill.inUse.places.some(
      (place) => place.kind !== "factory" && place.kind !== "bot",
    )
  );
}

/** An owner's following copy with these places is given as the app's own folder (`followsAsShipped`). */
function givenAsAppFolder(places: readonly SkillPlace[]): boolean {
  return (
    places.length > 0 &&
    places.every(
      (place) =>
        place.kind === "environment" || place.kind === "all_environments",
    )
  );
}

/**
 * A following built-in opens its detail. Without a computer to read Traycer's
 * text from, a non-pinned detail cannot show, so a waiting change opens
 * instead; an uncustomized built-in that keeps its stored text renders that
 * directly, so it still opens its detail offline.
 */
function followingOpens(skill: ListedSkill, name: string): OpenOverList {
  const waiting = skill.waiting.at(0);
  if (
    waiting === undefined ||
    (keepsStoredText(skill.mode) && skill.shared !== null)
  )
    return { kind: "built-in", name };
  return {
    kind: "built-in",
    name,
    fallbackReview: {
      kind: "review",
      skillId: skill.skillId,
      version: waiting.version,
    },
  };
}

/**
 * The app's own folder of a built-in is the widest a skill reaches, so a
 * same-name skill in use here that reaches every agent of the environment
 * (`skill-precedence.ts`) wins over it for all of them. The join does not
 * resolve a winner among several copies, so the row carries the generic mark.
 */
function shippedNotInUse(
  name: string,
  skills: readonly ListedSkill[],
): ListRow["notInUse"] {
  const replaced = skills.some(
    (skill) =>
      skill.inUse?.name === name &&
      skill.inUse.places.some(
        (place) => place.kind !== "factory" && place.kind !== "bot",
      ),
  );
  return replaced ? { usedInstead: null } : null;
}

function rowInUse(
  skill: ListedSkill,
  inUse: SkillInUse,
  skills: readonly ListedSkill[],
): ListRow {
  const source: SkillSource | ListedSkillSource | null =
    skill.builtIn !== null ? { kind: "built_in" } : skill.source;
  return {
    key: skill.skillId,
    skill,
    name: inUse.name,
    descriptionLine:
      inUse.description === null ? "" : collapseToSingleLine(inUse.description),
    places: inUse.places,
    owner: skill.owner,
    builtIn:
      skill.builtIn === null
        ? null
        : { id: builtInIdOf(skill.builtIn), customized: true },
    source,
    customized: skillIsCustomized(skill),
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

/** A built-in as the app ships it: Follows Traycer, applying to the whole environment, nothing waiting. */
function asShipped(
  builtIn: { readonly id: string; readonly name: string },
  description: string,
  owner: SkillOwner,
): ListRow {
  const { id, name } = builtIn;
  return {
    key: `built-in:${id}`,
    skill: null,
    name,
    descriptionLine: collapseToSingleLine(description),
    places: WHOLE_ENVIRONMENT,
    owner,
    builtIn: { id, customized: false },
    source: { kind: "built_in" },
    customized: false,
    mode: "auto_update",
    waiting: [],
    lastChange: null,
    notInUse: null,
    opens: { kind: "built-in", name },
  };
}

function nonEmpty(places: readonly SkillPlace[]): SkillInUse["places"] | null {
  const [first, ...rest] = places;
  return places.length === 0 ? null : [first, ...rest];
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
  /** What pressing the heading picks; null for Traycer's built-ins and a task or bot this person cannot open. */
  readonly picks: SkillsPick | null;
  readonly rows: readonly ListRow[];
}

/**
 * What a pick lists, in three groups: the skills set on it; those set on the
 * tasks and bots inside it (an environment's tasks then bots, a task's bots;
 * a bot has none); and those that reach it from outside (a bot's task, the
 * environment, in Personal each team's Everywhere skills, and Traycer's
 * built-ins, last). A skill set on several of them is listed under each.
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

/** The key of the sub-group of Traycer's built-ins. */
export const FROM_TRAYCER = "from-traycer";

const TRAYCER = {
  group: "outside",
  from: { kind: "traycer" },
} as const satisfies Slot;

/**
 * `traycerAlways` keeps Traycer's sub-heading when no built-in is listed
 * under it, for what is said there while the app's built-ins cannot be read.
 */
export function pickList(
  pick: SkillsPick,
  rows: readonly ListRow[],
  traycerAlways: boolean,
): PickList {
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
    for (const slot of slotsOf(
      pick,
      row.places,
      row.owner,
      row.builtIn !== null,
    ))
      (slot.group === "own" ? own : slotted(slot)).push(row);
  if (traycerAlways) slotted(TRAYCER);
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
const APP_FOLDER_LEVEL = 5;

/**
 * On a task or a bot, a skill listed from further out loses its name to a
 * same-name one nearer the pick, as the pick's agents are given them: a bot's
 * own, then its task's, the environment's, every user's, then the app's
 * folder. Skills at one level keep the service's mark, which settles those.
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
  const appFolder =
    row.skill === null ||
    (row.builtIn?.customized === false &&
      !keepsStoredText(row.mode) &&
      givenAsAppFolder(row.places));
  if (appFolder) return APP_FOLDER_LEVEL;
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

/**
 * Whether the Skills tab lists a skill with these places and owner for the
 * pick. Being a built-in moves a row between groups, never off the list, so
 * it is not asked.
 */
export function listedForPick(
  pick: SkillsPick,
  places: readonly SkillPlace[],
  owner: SkillOwner,
): boolean {
  return slotsOf(pick, places, owner, false).length > 0;
}

/** Where a skill with these places is listed for the pick; nowhere when it reaches no agent of it. */
function slotsOf(
  pick: SkillsPick,
  places: readonly SkillPlace[],
  owner: SkillOwner,
  builtIn: boolean,
): readonly Slot[] {
  const tasksAndBots = places.filter(
    (place): place is TaskOrBotPlace =>
      place.kind === "factory" || place.kind === "bot",
  );
  if (tasksAndBots.length < places.length) {
    if (builtIn) return [TRAYCER];
    if (pick.kind === "environment" && ownedHere(pick, owner))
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
function ownedHere(pick: SkillsPick, owner: SkillOwner): boolean {
  return !pick.environment.personal || owner.kind === "user";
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
  if (ownedHere(pick, owner))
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
 * Whether `skill` is a customized sourced skill (a customized built-in, a
 * customized repo-sourced skill, or a derived copy with its own text in use).
 */
export function isCustomizedSourcedSkill(skill: ListedSkill): boolean {
  return (
    skillIsCustomized(skill) ||
    (skill.followsBuiltIn !== null && skill.inUse !== null)
  );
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
  /** True when the skill is a customized sourced skill. */
  readonly customized: boolean;
  /** Earliest waiting timestamp across `changes`, used for longest-waiting-first order. */
  readonly oldestAt: number;
  /** Newest waiting timestamp across `changes`, shown as the row's age. */
  readonly latestAt: number;
}

/**
 * Needs approval for a pick, one row per skill, longest-waiting first: the
 * skills it lists that belong to its environment (a team's skill in Personal
 * is that team's to decide), and rowless skills (a new one that only waits, or
 * a removed one whose restore waits) whose waiting change reaches the pick.
 * `rows` is every row of the environment, listed for the pick or not.
 */
export function waitingRowsFor(
  pick: SkillsPick,
  rows: readonly ListRow[],
  list: PickList,
  skills: readonly ListedSkill[],
): readonly WaitingRow[] {
  const rowBySkillId = new Map<string, ListRow>();
  for (const row of rows) {
    if (row.skill !== null) rowBySkillId.set(row.skill.skillId, row);
  }
  const listedHere = new Set(
    listedRows(list).flatMap((row) =>
      row.skill !== null && ownedHere(pick, row.owner)
        ? [row.skill.skillId]
        : [],
    ),
  );
  const result: WaitingRow[] = [];
  for (const skill of skills) {
    if (skill.waiting.length === 0 || !ownedHere(pick, skill.owner)) continue;
    const included =
      listedHere.has(skill.skillId) ||
      (!rowBySkillId.has(skill.skillId) &&
        (pick.kind === "environment" ||
          skill.waiting.some(
            (change) =>
              slotsOf(pick, change.places, skill.owner, skill.builtIn !== null)
                .length > 0,
          )));
    if (!included) continue;
    const ordered = orderedWaitingChanges(skill.waiting);
    if (ordered.length === 0) continue;
    const [first, ...rest] = ordered;
    const changes: readonly [WaitingChange, ...WaitingChange[]] = [
      first,
      ...rest,
    ];
    result.push({
      skill,
      changes,
      descriptionLine: waitingRowDescription(
        skill,
        changes,
        rowBySkillId.get(skill.skillId)?.descriptionLine ?? "",
      ),
      places: waitingRowPlaces(
        skill,
        changes,
        pick,
        rowBySkillId.has(skill.skillId),
      ),
      customized: isCustomizedSourcedSkill(skill),
      oldestAt: Math.min(...changes.map((change) => change.at)),
      latestAt: first.at,
    });
  }
  return result.sort(waitingRowOrder);
}

function waitingRowDescription(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
  listedDescription: string,
): string {
  if (
    skill.inUse?.description !== undefined &&
    skill.inUse.description !== null
  )
    return collapseToSingleLine(skill.inUse.description);
  if (listedDescription !== "") return listedDescription;
  for (const change of changes) {
    if (change.description !== null)
      return collapseToSingleLine(change.description);
  }
  return "";
}

function waitingRowPlaces(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
  pick: SkillsPick,
  hasListedRow: boolean,
): readonly SkillPlace[] {
  if (changes.length === 1) {
    const [only] = changes;
    if (!only.gone && only.places.length > 0) return only.places;
    return skill.inUse?.places ?? skill.builtIn?.places ?? [];
  }
  if (skill.inUse !== null) return skill.inUse.places;
  if (!hasListedRow && pick.kind !== "environment") {
    const forPick = changes.find(
      (change) =>
        !change.gone &&
        change.places.length > 0 &&
        slotsOf(pick, change.places, skill.owner, skill.builtIn !== null)
          .length > 0,
    );
    if (forPick !== undefined) return forPick.places;
  }
  const withPlaces = changes.find(
    (change) => !change.gone && change.places.length > 0,
  );
  return withPlaces?.places ?? skill.builtIn?.places ?? [];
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
