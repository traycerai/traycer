import type { QueryState } from "@tanstack/react-query";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import type {
  DeletedSkill,
  ListedSkill,
  SkillList,
  SkillPlace,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { placeWords, widestPlace } from "@/lib/skill-store/skill-store-words";

export type SkillListsStatus = "reading" | "ready" | "failed";

export interface DeletedSkillsView {
  readonly rows:
    | readonly {
        readonly skill: DeletedSkill;
        readonly restore: string | null;
        readonly waiting: boolean;
      }[]
    | undefined;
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

/** The levels a skill can sit at, in the canvas's order. */
export type SkillLevel = "environment" | "bots" | "tasks";

export type LevelFilter = "all" | SkillLevel;

export const LEVEL_FILTERS: readonly LevelFilter[] = [
  "all",
  "environment",
  "bots",
  "tasks",
];

/** The pill's word; the environment's level reads as the environment is called. */
export function levelFilterLabel(
  filter: LevelFilter,
  personal: boolean,
): string {
  switch (filter) {
    case "all":
      return "All";
    case "environment":
      return personal ? "Personal" : "Team";
    case "bots":
      return "Bots";
    case "tasks":
      return "Tasks";
  }
}

const LEVEL_ORDER: Readonly<Record<SkillLevel, number>> = {
  environment: 0,
  bots: 1,
  tasks: 2,
};

/** A bot or task a skill is given to. */
export interface SkillGroup {
  readonly key: string;
  readonly name: string;
}

export interface SkillRow {
  readonly skill: SkillWithCopy;
  /** Where the row sits under All: its widest place's level, under that place's name. */
  readonly level: SkillLevel;
  readonly widestGroup: SkillGroup | null;
  /** Every agent in the environment gets it. */
  readonly everyAgent: boolean;
  /** The bots and the tasks it is given to, each once. */
  readonly bots: readonly SkillGroup[];
  readonly tasks: readonly SkillGroup[];
  /** The description as one line: what the row draws and what search matches. */
  readonly descriptionLine: string;
  /** What search matches, lowercased: the name, that line and every place's words. */
  readonly searchText: string;
}

/**
 * A skill has a row once it has a copy in use here, unless it is a
 * built-in's copy. The rows, their search and the tab's count all follow
 * this.
 */
export function hasSkillRow(
  skill: ListedSkill,
): skill is SkillWithCopy & { readonly builtIn: null } {
  return skill.inUse !== null && skill.builtIn === null;
}

/**
 * Every skill with a row, in the canvas's order: the environment's level
 * first, then bots' skills, then tasks'; by name within each, and under bots
 * and tasks by the bot's or task's name first.
 */
export function skillRows(
  skills: readonly ListedSkill[],
  personal: boolean,
): readonly SkillRow[] {
  const rows = skills.flatMap((skill): SkillRow[] =>
    hasSkillRow(skill) ? [skillRow(skill, personal)] : [],
  );
  return rows.sort(
    (a, b) =>
      LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
      byGroup(a.widestGroup, b.widestGroup) ||
      a.skill.inUse.name.localeCompare(b.skill.inUse.name),
  );
}

function byGroup(a: SkillGroup | null, b: SkillGroup | null): number {
  return (
    (a?.name ?? "").localeCompare(b?.name ?? "") ||
    (a?.key ?? "").localeCompare(b?.key ?? "")
  );
}

function skillRow(skill: SkillWithCopy, personal: boolean): SkillRow {
  const { inUse, owner } = skill;
  const bots = new Map<string, SkillGroup>();
  const tasks = new Map<string, SkillGroup>();
  let everyAgent = false;
  for (const place of inUse.places) {
    const name = placeWords(place, owner, personal).text;
    if (place.kind === "bot")
      bots.set(place.chatId, { key: place.chatId, name });
    else if (place.kind === "factory")
      tasks.set(place.taskId, { key: place.taskId, name });
    else everyAgent = true;
  }
  const widest = widestPlace(inUse.places);
  // One collapse for the row and for search. A phrase copied off the line,
  // across a break the store stored, still finds the skill.
  const descriptionLine =
    inUse.description === null ? "" : collapseToSingleLine(inUse.description);
  return {
    skill,
    level: levelOf(widest),
    widestGroup: groupOf(widest, bots, tasks),
    everyAgent,
    bots: [...bots.values()],
    tasks: [...tasks.values()],
    descriptionLine,
    searchText: [
      inUse.name,
      descriptionLine,
      ...inUse.places.map((place) => placeWords(place, owner, personal).text),
    ]
      .join("\n")
      .toLowerCase(),
  };
}

function levelOf(place: SkillPlace): SkillLevel {
  switch (place.kind) {
    case "bot":
      return "bots";
    case "factory":
      return "tasks";
    case "all_users":
    case "all_environments":
    case "environment":
      return "environment";
  }
}

function groupOf(
  place: SkillPlace,
  bots: ReadonlyMap<string, SkillGroup>,
  tasks: ReadonlyMap<string, SkillGroup>,
): SkillGroup | null {
  switch (place.kind) {
    case "bot":
      return bots.get(place.chatId) ?? null;
    case "factory":
      return tasks.get(place.taskId) ?? null;
    case "all_users":
    case "all_environments":
    case "environment":
      return null;
  }
}

function inFilter(row: SkillRow, filter: LevelFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "environment":
      return row.everyAgent;
    case "bots":
      return row.bots.length > 0;
    case "tasks":
      return row.tasks.length > 0;
  }
}

/** How many skills each pill holds, each skill once: over the whole list, whatever is searched. */
export function levelCounts(
  rows: readonly SkillRow[],
): Readonly<Record<LevelFilter, number>> {
  return {
    all: rows.length,
    environment: rows.filter((row) => inFilter(row, "environment")).length,
    bots: rows.filter((row) => inFilter(row, "bots")).length,
    tasks: rows.filter((row) => inFilter(row, "tasks")).length,
  };
}

/** One row as drawn; `group` is the bot or task it is drawn under, where the list is grouped. */
export interface ShownRow {
  readonly row: SkillRow;
  readonly group: SkillGroup | null;
}

/**
 * The rows the filter and the search leave, in order. Bots and Tasks stay
 * grouped while a person types: a skill is drawn under each bot or task it is
 * given to, and a group with nothing left in it is not drawn. All and Team
 * stay one list. Counts are taken over the whole list, not over this.
 */
export function rowsShown(
  rows: readonly SkillRow[],
  filter: LevelFilter,
  search: string,
): readonly ShownRow[] {
  const needle = search.trim().toLowerCase();
  const matching = rows.filter(
    (row) => inFilter(row, filter) && row.searchText.includes(needle),
  );
  if (filter !== "bots" && filter !== "tasks")
    return matching.map((row) => ({ row, group: null }));
  return matching
    .flatMap((row) => row[filter].map((group) => ({ row, group })))
    .sort(
      (a, b) =>
        byGroup(a.group, b.group) ||
        a.row.skill.inUse.name.localeCompare(b.row.skill.inUse.name),
    );
}

export interface WaitingLine {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}

/** The Needs approval strip: one line per waiting change, oldest first. */
export function waitingLines(
  skills: readonly ListedSkill[],
): readonly WaitingLine[] {
  return skills
    .flatMap((skill) => skill.waiting.map((change) => ({ skill, change })))
    .sort((a, b) => a.change.at - b.change.at);
}

/** The sidebar's count: changes waiting on the skills this person reviews. */
export function reviewableWaitingCount(skills: readonly ListedSkill[]): number {
  return skills.reduce(
    (count, skill) => count + (skill.reviewer ? skill.waiting.length : 0),
    0,
  );
}
