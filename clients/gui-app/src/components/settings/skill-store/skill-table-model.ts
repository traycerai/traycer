import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { TaskAppearance } from "@traycer/protocol/host/epic/task-kind";
import {
  skillIsFollowed,
  type SkillPlace,
} from "@/lib/skill-store/skill-store-answers";
import type {
  BotPlace,
  TaskOrBotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  TRAYCER_SOURCE,
  ownedHere,
  placeKey,
  rowMatches,
  sourceKey,
  whoKeys,
  type ListRow,
} from "./skill-list-model";
import {
  OPENING_BOT_VIEW,
  OPENING_VIEW,
  type SkillListView,
  type SkillSort,
  type SkillTicks,
  type ValueColumn,
} from "./skill-list-view";

export const COLUMN_NAMES: Readonly<Record<SkillSort["column"], string>> = {
  name: "Name",
  who: "Who gets it",
  from: "Inherited from",
  source: "Source",
  changed: "Last changed",
};

/** What each column's order is called, and that order turned round. */
export const SORT_WORDS: Readonly<
  Record<SkillSort["column"], readonly [string, string]>
> = {
  name: ["A → Z", "Z → A"],
  who: ["Widest first", "Narrowest first"],
  from: ["Nearest first", "Farthest first"],
  source: ["A → Z", "Z → A"],
  changed: ["Newest first", "Oldest first"],
};

/** The picture before a value: who gets a skill, or the repository or team it is from. */
export type ValueMark =
  | { readonly kind: "environment"; readonly personal: boolean }
  | { readonly kind: "everywhere" }
  | { readonly kind: "task" }
  | { readonly kind: "factory"; readonly appearance: TaskAppearance | null }
  | {
      readonly kind: "bot";
      readonly chatId: string;
      readonly appearance: ChatAppearance | null;
      /** The bot's task, where its sheet icon is read from; null when not said. */
      readonly taskId: string | null;
    }
  | { readonly kind: "hidden-bot" }
  | { readonly kind: "repository" }
  | { readonly kind: "team" };

/** One value of a column, as its cell, its filter and its heading name it. */
export interface ColumnValue {
  readonly key: string;
  readonly label: string;
  /** Null for "Made here" and "Traycer", which are only words. */
  readonly mark: ValueMark | null;
}

/** A place a skill applies, `title` naming its kind too: "Bot · Release bot". */
export interface PlaceValue extends ColumnValue {
  readonly title: string;
}

export function placeValue(
  environment: SkillsPickEnvironment,
  place: SkillPlace,
): PlaceValue {
  const key = placeKey(place);
  switch (place.kind) {
    case "all_users":
      return {
        key,
        label: "Everywhere",
        title: "Everywhere",
        mark: { kind: "everywhere" },
      };
    case "environment":
    case "all_environments": {
      const label = `All of ${environment.name}`;
      return {
        key,
        label,
        title: label,
        mark: { kind: "environment", personal: environment.personal },
      };
    }
    case "factory":
      if (place.name === null)
        return {
          key,
          label: "A task",
          title: "A task",
          mark: { kind: "task" },
        };
      return place.taskKind === "factory"
        ? {
            key,
            label: place.name,
            title: `Factory · ${place.name}`,
            mark: { kind: "factory", appearance: place.appearance },
          }
        : {
            key,
            label: place.name,
            title:
              place.taskKind === "assistant"
                ? place.name
                : `Task · ${place.name}`,
            mark: { kind: "task" },
          };
    case "bot":
      if (place.name === null)
        return {
          key,
          label: "A bot",
          title: "A bot",
          mark: { kind: "hidden-bot" },
        };
      return {
        key,
        label: place.name,
        title: `Bot · ${place.name}`,
        mark: {
          kind: "bot",
          chatId: place.chatId,
          appearance: place.appearance,
          taskId: place.taskId,
        },
      };
  }
}

export function sourceValue(
  environment: SkillsPickEnvironment,
  row: ListRow,
): ColumnValue {
  if (row.skill === null) return TRAYCER;
  const key = sourceKey(environment, row);
  if (!ownedHere(environment, row.owner))
    return { key, label: row.owner.name ?? "A team", mark: { kind: "team" } };
  return row.source === null
    ? MADE_HERE
    : { key, label: row.source.label, mark: { kind: "repository" } };
}

const MADE_HERE: ColumnValue = { key: "here", label: "Made here", mark: null };
const TRAYCER: ColumnValue = {
  key: TRAYCER_SOURCE,
  label: "Traycer",
  mark: null,
};

/** A value a filter offers and a grouping makes a heading of. */
export interface TableValue extends ColumnValue {
  /** What ticking it ticks: its own key, and a task's bots'. */
  readonly keys: readonly string[];
  /** A task's bots, which it opens to. */
  readonly bots: readonly TableValue[];
}

/** The rows and what each column of them can be filtered and grouped by. */
export interface TableContents {
  readonly environment: SkillsPickEnvironment;
  /** Whose skills these are; null in the whole list. */
  readonly bot: BotPlace | null;
  readonly rows: readonly ListRow[];
  /** None for a column the table does not have (`secondColumn`). */
  readonly values: Readonly<Record<ValueColumn, readonly TableValue[]>>;
}

/** The whole list: `rows` as they are. */
export function tableContents(
  environment: SkillsPickEnvironment,
  rows: readonly ListRow[],
): TableContents {
  return {
    environment,
    bot: null,
    rows,
    values: {
      who: whoValues(
        environment,
        rows.flatMap((row) => row.places),
      ),
      from: [],
      source: sourceValues(environment, rows),
    },
  };
}

/** One bot's table: the ones of the environment's rows that reach it. */
export function botTableContents(
  environment: SkillsPickEnvironment,
  bot: BotPlace,
  environmentRows: readonly ListRow[],
): TableContents {
  const rows = rowsOfBot(bot, environmentRows);
  return {
    environment,
    bot,
    rows,
    values: {
      who: [],
      from: fromValues(environment, bot, rows),
      source: sourceValues(environment, rows),
    },
  };
}

/** What stands between a table's Name and Source. */
export function secondColumn({ bot }: TableContents): "who" | "from" {
  return bot === null ? "who" : "from";
}

type TaskPlace = Extract<TaskOrBotPlace, { kind: "factory" }>;

/** The whole environment, Everywhere, then each task by name, with its bots by name. */
function whoValues(
  environment: SkillsPickEnvironment,
  places: readonly SkillPlace[],
): readonly TableValue[] {
  const tasks = new Map<
    string,
    { readonly place: TaskPlace; readonly bots: Map<string, BotPlace> }
  >();
  for (const place of places) {
    if (place.kind !== "factory" && place.kind !== "bot") continue;
    const taskPlace = place.kind === "bot" ? taskOf(place) : place;
    const key = placeKey(taskPlace);
    const task = tasks.get(key) ?? { place: taskPlace, bots: new Map() };
    tasks.set(key, task);
    if (place.kind === "bot") {
      const botKey = placeKey(place);
      if (!task.bots.has(botKey)) task.bots.set(botKey, place);
    }
  }
  const value = (place: SkillPlace, bots: readonly TableValue[]) => {
    const { key, label, mark } = placeValue(environment, place);
    return {
      key,
      label,
      mark,
      bots,
      keys: [key, ...bots.map((bot) => bot.key)],
    };
  };
  return [
    value({ kind: "environment" }, []),
    value({ kind: "all_users" }, []),
    ...[...tasks.values()]
      .sort((a, b) => byName(a.place, b.place))
      .map(({ place, bots }) =>
        value(
          place,
          [...bots.values()].sort(byName).map((bot) => value(bot, [])),
        ),
      ),
  ];
}

/** The task a bot is in, which may have no skill of its own. */
function taskOf(bot: BotPlace): TaskPlace {
  return {
    kind: "factory",
    taskId: bot.taskId ?? "",
    name: bot.taskName,
    taskKind: bot.taskKind,
    appearance: bot.taskAppearance,
  };
}

/** By name, the ones this person cannot open last. */
function byName(a: TaskOrBotPlace, b: TaskOrBotPlace): number {
  if (a.name === null || b.name === null)
    return Number(a.name === null) - Number(b.name === null);
  return a.name.localeCompare(b.name);
}

/**
 * The bot's own, its task, the environment and Everywhere, in that order. A
 * level no skill comes from is left out.
 */
function fromValues(
  environment: SkillsPickEnvironment,
  bot: BotPlace,
  rows: readonly ListRow[],
): readonly TableValue[] {
  const levels = new Map(
    rows
      .map((row) => nearestPlace(bot, row))
      .sort((a, b) => distanceTo(bot, a) - distanceTo(bot, b))
      .map((place) => [placeKey(place), place]),
  );
  return [...levels.values()].map((place) => {
    const { key, label, mark } = inheritedValue(environment, place);
    return { key, label, mark, keys: [key], bots: [] };
  });
}

/** Where the bot has a skill of its table from, as its cell, its filter and its heading name it. */
export function fromValue(
  environment: SkillsPickEnvironment,
  bot: BotPlace,
  row: ListRow,
): PlaceValue {
  return inheritedValue(environment, nearestPlace(bot, row));
}

function inheritedValue(
  environment: SkillsPickEnvironment,
  place: SkillPlace,
): PlaceValue {
  const value = placeValue(environment, place);
  switch (place.kind) {
    case "bot":
      return { ...value, label: "Own", title: "Own" };
    case "environment":
    case "all_environments":
      return { ...value, label: environment.name };
    case "factory":
    case "all_users":
      return value;
  }
}

/** "Made here", each repository, in Personal each team, then Traycer. */
function sourceValues(
  environment: SkillsPickEnvironment,
  rows: readonly ListRow[],
): readonly TableValue[] {
  const found = new Map(
    rows.map((row) => {
      const value = sourceValue(environment, row);
      return [value.key, value];
    }),
  );
  const named = (kind: "repository" | "team") =>
    [...found.values()]
      .filter((value) => value.mark?.kind === kind)
      .sort((a, b) => a.label.localeCompare(b.label));
  return [MADE_HERE, ...named("repository"), ...named("team"), TRAYCER].map(
    (value) => ({ ...value, keys: [value.key], bots: [] }),
  );
}

function keysIn(
  { environment, bot }: TableContents,
  column: ValueColumn,
  row: ListRow,
): readonly string[] {
  switch (column) {
    case "who":
      return whoKeys(row);
    case "from":
      return bot === null ? [] : [placeKey(nearestPlace(bot, row))];
    case "source":
      return [sourceKey(environment, row)];
  }
}

/**
 * The ticks on values the list still has: a skill can leave the list with the
 * only value that was ticked, and a tick nobody can see must not hide rows.
 */
export function ticksInTable(
  table: TableContents,
  ticks: SkillTicks,
): SkillTicks {
  const known = (column: ValueColumn) => {
    const keys = new Set(table.values[column].flatMap((value) => value.keys));
    return new Set([...ticks[column]].filter((key) => keys.has(key)));
  };
  return {
    who: known("who"),
    from: known("from"),
    source: known("source"),
  };
}

/**
 * The rows the search and the ticks leave: any ticked value of a column, in
 * every column. `except` leaves one column's ticks out, for what ticking a
 * value of it would show.
 */
export function matchingRows(
  table: TableContents,
  search: string,
  ticks: SkillTicks,
  except: ValueColumn | null,
): readonly ListRow[] {
  const letsThrough = (column: ValueColumn, row: ListRow) =>
    column === except ||
    ticks[column].size === 0 ||
    keysIn(table, column, row).some((key) => ticks[column].has(key));
  return table.rows.filter(
    (row) =>
      rowMatches(row, search) &&
      letsThrough("who", row) &&
      letsThrough("from", row) &&
      letsThrough("source", row),
  );
}

/** The ones of `rows` that have the value. */
export function rowsWith(
  table: TableContents,
  column: ValueColumn,
  value: TableValue,
  rows: readonly ListRow[],
): readonly ListRow[] {
  return rowsWithAny(table, column, new Set(value.keys), rows);
}

function rowsWithAny(
  table: TableContents,
  column: ValueColumn,
  keys: ReadonlySet<string>,
  rows: readonly ListRow[],
): readonly ListRow[] {
  return rows.filter((row) =>
    keysIn(table, column, row).some((key) => keys.has(key)),
  );
}

/** "mixed" for a task with some, not all, of it and its bots ticked. */
export function tickState(
  value: TableValue,
  ticked: ReadonlySet<string>,
): boolean | "mixed" {
  const count = value.keys.filter((key) => ticked.has(key)).length;
  if (count === 0) return false;
  return count === value.keys.length ? true : "mixed";
}

/** Ticks all of a value, or unticks it when all of it was. */
export function withToggled(
  value: TableValue,
  ticked: ReadonlySet<string>,
): ReadonlySet<string> {
  const others = [...ticked].filter((key) => !value.keys.includes(key));
  return new Set(
    tickState(value, ticked) === true ? others : [...others, ...value.keys],
  );
}

/** What is ticked, by name; a task ticked with all its bots is one. */
export function tickedNames(
  values: readonly TableValue[],
  ticked: ReadonlySet<string>,
): readonly string[] {
  return values.flatMap((value) => {
    if (tickState(value, ticked) === true) return [value.label];
    const own = ticked.has(value.key) ? [value.label] : [];
    return [...own, ...tickedNames(value.bots, ticked)];
  });
}

/** A click on a head: its own order, then that turned round, then as the table opens again. */
export function nextSort(
  { bot }: TableContents,
  sort: SkillSort,
  column: SkillSort["column"],
): SkillSort {
  if (sort.column !== column) return { column, reversed: false };
  if (!sort.reversed) return { column, reversed: true };
  return (bot === null ? OPENING_VIEW : OPENING_BOT_VIEW).sort;
}

/** Equal rows stand newest first, then by name. */
export function sortedRows(
  table: TableContents,
  rows: readonly ListRow[],
  sort: SkillSort,
): readonly ListRow[] {
  const compare = comparatorOf(table, sort.column);
  const direction = sort.reversed ? -1 : 1;
  return [...rows].sort(
    (a, b) =>
      direction * compare(a, b) ||
      changedAt(b) - changedAt(a) ||
      a.name.localeCompare(b.name),
  );
}

type RowComparator = (a: ListRow, b: ListRow) => number;

function comparatorOf(
  table: TableContents,
  column: SkillSort["column"],
): RowComparator {
  switch (column) {
    case "name":
      return (a, b) => a.name.localeCompare(b.name);
    case "who": {
      const width = widthOf(table.values.who);
      return (a, b) => width(a) - width(b);
    }
    case "from": {
      const level = (row: ListRow) =>
        table.values.from.findIndex(({ key }) =>
          keysIn(table, "from", row).includes(key),
        );
      return (a, b) => level(a) - level(b);
    }
    case "source": {
      const label = (row: ListRow) => sourceValue(table.environment, row).label;
      return (a, b) => label(a).localeCompare(label(b));
    }
    case "changed":
      return (a, b) => changedAt(b) - changedAt(a);
  }
}

/** Traycer's skills say no time, so they stand as the oldest. */
function changedAt(row: ListRow): number {
  return row.lastChange?.at ?? 0;
}

/** Everywhere is widest, then the whole environment, each task, each bot; a row counts as its widest place. */
function widthOf(who: readonly TableValue[]): (row: ListRow) => number {
  const order = [
    placeKey({ kind: "all_users" }),
    placeKey({ kind: "environment" }),
    ...who.filter(isTask).map((task) => task.key),
    ...who
      .flatMap((task) => task.bots)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((bot) => bot.key),
  ];
  const rank = new Map(order.map((key, index) => [key, index]));
  return (row) =>
    Math.min(...whoKeys(row).map((key) => rank.get(key) ?? order.length));
}

function isTask(value: TableValue): boolean {
  return value.mark?.kind === "task" || value.mark?.kind === "factory";
}

/** The rows under one heading. */
export interface RowGroup {
  readonly value: TableValue;
  readonly rows: readonly ListRow[];
  /** What a repository's heading says of it: one both followed and imported is followed. */
  readonly how: "Followed" | "Imported" | null;
}

/**
 * The headings with rows, in their column's order; under "Who gets it",
 * Everywhere comes last. While the column has ticks, a row stands only under
 * what is ticked: its other places are not what was asked for.
 */
export function groupedRows(
  table: TableContents,
  rows: readonly ListRow[],
  column: ValueColumn,
  ticks: SkillTicks,
): readonly RowGroup[] {
  const values = table.values[column];
  const ticked = ticks[column];
  const everywhere = (value: TableValue) => value.mark?.kind === "everywhere";
  return [
    ...values.filter((value) => !everywhere(value)),
    ...values.filter(everywhere),
  ].flatMap((value) => {
    const keys =
      ticked.size === 0
        ? value.keys
        : value.keys.filter((key) => ticked.has(key));
    const under = rowsWithAny(table, column, new Set(keys), rows);
    return under.length === 0
      ? []
      : [{ value, rows: under, how: howItComes(table, value) }];
  });
}

/** Of all the repository's skills, not only the ones a search leaves. */
function howItComes(table: TableContents, value: TableValue): RowGroup["how"] {
  if (value.mark?.kind !== "repository") return null;
  return rowsWith(table, "source", value, table.rows).some(
    ({ skill }) => skill !== null && skillIsFollowed(skill),
  )
    ? "Followed"
    : "Imported";
}

/**
 * A repository's heading starts folded, and in a bot's table the environment's
 * and Everywhere's, unless it is ticked.
 */
export function isFolded(
  { value }: RowGroup,
  column: ValueColumn,
  { folding, ticks }: Pick<SkillListView, "folding" | "ticks">,
): boolean {
  const set = folding.pressed.get(value.key) ?? folding.every;
  if (set !== null) return set === "folded";
  if (ticks[column].has(value.key)) return false;
  const kind = value.mark?.kind;
  return (
    kind === "repository" ||
    (column === "from" && (kind === "environment" || kind === "everywhere"))
  );
}

/**
 * The rows that reach the bot, with "not in use" as this bot has it: of several
 * skills with one name it gets the nearest, and of two equally near the lower
 * id. The order is the store's own (`skill-precedence.ts` in the services'
 * repository), where Traycer's skills come after Everywhere's.
 */
function rowsOfBot(
  bot: BotPlace,
  environmentRows: readonly ListRow[],
): readonly ListRow[] {
  const rows = environmentRows.filter((row) =>
    row.places.some((place) => Number.isFinite(distanceTo(bot, place))),
  );
  const precedence = (row: ListRow) =>
    row.skill === null ? 5 : distanceTo(bot, nearestPlace(bot, row));
  const used = new Map<string, ListRow>();
  for (const row of [...rows].sort(
    (a, b) => precedence(a) - precedence(b) || (a.key < b.key ? -1 : 1),
  ))
    if (!used.has(row.name)) used.set(row.name, row);
  return rows.map((row) => {
    const winner = used.get(row.name);
    return winner === undefined || winner === row
      ? row
      : { ...row, notInUse: { usedInstead: winner.skill } };
  });
}

/** The nearest of a skill's places that reaches the bot. */
function nearestPlace(bot: BotPlace, { places }: ListRow): SkillPlace {
  return places.reduce((nearest, place) =>
    distanceTo(bot, place) < distanceTo(bot, nearest) ? place : nearest,
  );
}

/** How far a place is from the bot, from its own to Everywhere; infinite for one that does not reach it. */
function distanceTo(bot: BotPlace, place: SkillPlace): number {
  switch (place.kind) {
    case "bot":
      return placeKey(place) === placeKey(bot) ? 0 : Number.POSITIVE_INFINITY;
    case "factory":
      return placeKey(place) === placeKey(taskOf(bot))
        ? 1
        : Number.POSITIVE_INFINITY;
    case "environment":
      return 2;
    case "all_environments":
      return 3;
    case "all_users":
      return 4;
  }
}

/** More tasks and bots than this, and the filter's list gets a search. */
const LIST_WITHOUT_SEARCH = 10;

export function offersSearch(values: readonly TableValue[]): boolean {
  const tasksAndBots = values.filter(isTask).flatMap((task) => task.keys);
  return tasksAndBots.length > LIST_WITHOUT_SEARCH;
}

/** A value the filter's list shows, with the bots it would open to. */
export interface ListedValue {
  readonly value: TableValue;
  readonly bots: readonly TableValue[];
  /** The search found one of its bots, so it stands open. */
  readonly opened: boolean;
}

/** What the filter's own search leaves: a task stays for a bot of it that matches. */
export function searchedValues(
  values: readonly TableValue[],
  search: string,
): readonly ListedValue[] {
  const needle = search.trim().toLowerCase();
  if (needle === "")
    return values.map((value) => ({ value, bots: value.bots, opened: false }));
  const matches = ({ label }: TableValue) =>
    label.toLowerCase().includes(needle);
  return values.flatMap((value) => {
    const found = value.bots.filter(matches);
    const opened = found.length > 0;
    if (matches(value)) return [{ value, bots: value.bots, opened }];
    return opened ? [{ value, bots: found, opened }] : [];
  });
}
