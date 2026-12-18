import type { QueryState } from "@tanstack/react-query";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import {
  builtInIdOf,
  isListedSkillCustomized,
  skillModeOf,
  type Author,
  type DeletedSkill,
  type ListedSkill,
  type SkillInUse,
  type SkillList,
  type SkillMode,
  type SkillOwner,
  type SkillPlace,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import type { TaskOrBotPlace } from "@/lib/skill-store/skill-store-words";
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
  /** Set on a skill imported from a repository source. */
  readonly source: {
    readonly label: string;
    readonly refKind: "branch" | "pinned";
    readonly ref: string;
    readonly commitSha: string;
    readonly customized: boolean;
  } | null;
  readonly mode: SkillMode;
  /** True only when the skill's setting is `Frozen` (the lock icon is never shown for `Follows`). */
  readonly frozen: boolean;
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
    if (app === undefined && skill.waiting.length === 0) continue;
    const { name } = skill.builtIn;
    const mode = skillModeOf(skill);
    rows.push({
      ...asShipped({ id, name }, app?.description ?? "", skill.owner),
      skill,
      places: nonEmpty(skill.builtIn.places) ?? WHOLE_ENVIRONMENT,
      mode,
      frozen: mode === "frozen",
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
    !isListedSkillCustomized(skill) ||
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
 * text from, that detail cannot show, so a waiting change opens instead.
 */
function followingOpens(skill: ListedSkill, name: string): OpenOverList {
  const waiting = skill.waiting.at(0);
  if (waiting === undefined) return { kind: "built-in", name };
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
  const mode = skillModeOf(skill);
  const customized = isListedSkillCustomized(skill);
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
        : { id: builtInIdOf(skill.builtIn), customized },
    source:
      skill.source === null
        ? null
        : {
            label: skill.source.label,
            refKind: skill.source.refKind,
            ref: skill.source.ref,
            commitSha: skill.source.commitSha,
            customized,
          },
    mode,
    frozen: mode === "frozen",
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

/** A built-in as the app ships it: follows Traycer, applying to the whole environment, nothing waiting. */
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
    source: null,
    mode: "follows",
    frozen: false,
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
    (row.builtIn?.customized === false && givenAsAppFolder(row.places));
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

export interface WaitingLine {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** What the skill's name opens: the skill, or for one with no row, this change itself. */
  readonly opens: "skill" | "change";
}

/**
 * Needs approval for a pick, oldest first: the changes waiting on the skills
 * it lists that belong to its environment (a team's skill in Personal is that
 * team's to decide), and on a skill with no row at all (a new one that only
 * waits, or a removed one whose restore waits) where that change would apply.
 * `rows` is every row of the environment, listed for the pick or not.
 */
export function waitingLinesFor(
  pick: SkillsPick,
  rows: readonly ListRow[],
  list: PickList,
  skills: readonly ListedSkill[],
): readonly WaitingLine[] {
  const withRow = new Set(rows.map((row) => row.skill?.skillId));
  const listedHere = new Set(
    listedRows(list).flatMap((row) =>
      row.skill !== null && ownedHere(pick, row.owner)
        ? [row.skill.skillId]
        : [],
    ),
  );
  const rowless = (skill: ListedSkill, change: WaitingChange): boolean =>
    !withRow.has(skill.skillId) &&
    ownedHere(pick, skill.owner) &&
    (pick.kind === "environment" ||
      slotsOf(pick, change.places, skill.owner, skill.builtIn !== null).length >
        0);
  return skills
    .flatMap((skill) =>
      skill.waiting.flatMap((change): WaitingLine[] => {
        if (listedHere.has(skill.skillId))
          return [{ skill, change, opens: "skill" }];
        return rowless(skill, change)
          ? [{ skill, change, opens: "change" }]
          : [];
      }),
    )
    .sort(waitingOrder);
}

/**
 * Needs approval's order: the longest waiting first, and changes made at the
 * same moment by skill and version, so each change has one place a review
 * steps from, also once it has left the list.
 */
export function waitingOrder(
  a: Pick<WaitingLine, "skill" | "change">,
  b: Pick<WaitingLine, "skill" | "change">,
): number {
  if (a.change.at !== b.change.at) return a.change.at - b.change.at;
  if (a.skill.skillId !== b.skill.skillId)
    return a.skill.skillId < b.skill.skillId ? -1 : 1;
  if (a.change.version !== b.change.version)
    return a.change.version < b.change.version ? -1 : 1;
  return 0;
}

/** The sidebar's count: changes waiting on the skills this person reviews. */
export function reviewableWaitingCount(skills: readonly ListedSkill[]): number {
  return skills.reduce(
    (count, skill) => count + (skill.reviewer ? skill.waiting.length : 0),
    0,
  );
}
