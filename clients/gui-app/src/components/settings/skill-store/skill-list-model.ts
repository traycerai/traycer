import type {
  ListedSkill,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { placeWords, widestPlace } from "@/lib/skill-store/skill-store-words";

/** The level filter's levels; a skill sits at its widest place's. */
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

export interface SkillRow {
  readonly skill: SkillWithCopy;
  readonly level: SkillLevel;
  /** The bot or task the skill is given to; null at the environment's level. */
  readonly group: { readonly key: string; readonly name: string } | null;
  /** What search matches, lowercased: the name, the description and every place's words. */
  readonly searchText: string;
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
    skill.inUse === null ? [] : [skillRow(skill, personal)],
  );
  return rows.sort(
    (a, b) =>
      LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
      (a.group?.name ?? "").localeCompare(b.group?.name ?? "") ||
      (a.group?.key ?? "").localeCompare(b.group?.key ?? "") ||
      a.skill.inUse.name.localeCompare(b.skill.inUse.name),
  );
}

function skillRow(skill: SkillWithCopy, personal: boolean): SkillRow {
  const { inUse, owner } = skill;
  const searchText = [
    inUse.name,
    inUse.description ?? "",
    ...inUse.places.map((place) => placeWords(place, owner, personal).text),
  ]
    .join("\n")
    .toLowerCase();
  const widest = widestPlace(inUse.places);
  const groupName = placeWords(widest, owner, personal).text;
  switch (widest.kind) {
    case "bot":
      return {
        skill,
        level: "bots",
        group: { key: widest.chatId, name: groupName },
        searchText,
      };
    case "factory":
      return {
        skill,
        level: "tasks",
        group: { key: widest.taskId, name: groupName },
        searchText,
      };
    case "all_users":
    case "all_environments":
    case "environment":
      return { skill, level: "environment", group: null, searchText };
  }
}

/** How many rows each pill holds: over the whole list, whatever is searched. */
export function levelCounts(
  rows: readonly SkillRow[],
): Readonly<Record<LevelFilter, number>> {
  const counts = { all: rows.length, environment: 0, bots: 0, tasks: 0 };
  for (const row of rows) counts[row.level] += 1;
  return counts;
}

/** The rows the filter and the search leave, in order. */
export function rowsShown(
  rows: readonly SkillRow[],
  filter: LevelFilter,
  search: string,
): readonly SkillRow[] {
  const needle = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (filter === "all" || row.level === filter) &&
      row.searchText.includes(needle),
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
