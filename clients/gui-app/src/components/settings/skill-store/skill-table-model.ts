import {
  skillIsFollowed,
  type SkillPlace,
  type SkillSetting,
} from "@/lib/skill-store/skill-store-answers";
import {
  WHO_GETS_IT,
  ownerEnvironmentName,
  reachWords,
  skillModeLabel,
  type BotPlace,
  type TaskOrBotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  TRAYCER_SOURCE,
  environmentOwner,
  ownedHere,
  placeKey,
  rowMatches,
  sourceKey,
  whoKeys,
  type ListPlace,
  type ListRow,
} from "./skill-list-model";
import {
  NO_TICKS,
  OPENING_BOT_VIEW,
  OPENING_VIEW,
  type ChangeSkillListView,
  type SkillListView,
  type SkillSort,
  type SkillTicks,
  type ValueColumn,
} from "./skill-list-view";
import type { TableOption } from "./table-choice";
import { A_TO_Z, type SortWords } from "./table-sort";
import {
  plainValue,
  type ColumnValue,
  type FilterColumn,
  type TableValue,
} from "./table-values";

export const COLUMN_NAMES: Readonly<Record<ValueColumn, string>> = {
  who: WHO_GETS_IT,
  from: "Inherited from",
  source: "Source",
  mode: "Mode",
  status: "On or off",
};

/** The columns the table can be sorted by. */
export type SortedColumn = Exclude<SkillSort["column"], "changed">;

/** What each column's order is called, and that order turned round. */
export const SORT_WORDS: Readonly<Record<SortedColumn, SortWords>> = {
  name: A_TO_Z,
  who: ["Widest first", "Narrowest first"],
  from: ["Nearest first", "Farthest first"],
  source: A_TO_Z,
  mode: A_TO_Z,
};

const ON: ColumnValue = { key: "on", label: "On", mark: null };
const OFF: ColumnValue = { key: "off", label: "Off", mark: null };

/** In place of a mode: Traycer's skills only follow the app. */
export const UPDATES_WITH_THE_APP = "Updates with the app";

/** The settings a skill can have, as "Mode" lists them. */
export const SETTINGS_IN_ORDER: readonly SkillSetting[] = [
  "supervised",
  "self_evolving",
  "auto_update",
  "auto_update_proposing",
  "frozen",
];

const APP_MODE: ColumnValue = {
  key: "app",
  label: UPDATES_WITH_THE_APP,
  mark: null,
};

function modeValue({ setting }: ListRow): ColumnValue {
  return setting === null
    ? APP_MODE
    : { key: setting, label: skillModeLabel(setting), mark: null };
}

function statusValue({ off }: ListRow): ColumnValue {
  return off === null ? ON : OFF;
}

/** A place a skill applies. `title` names its kind too, "Bot · Release bot", or says who everyone is. */
export interface PlaceValue extends ColumnValue {
  readonly title: string;
}

export function placeValue(
  environment: SkillsPickEnvironment,
  place: ListPlace,
): PlaceValue {
  const key = placeKey(place);
  switch (place.kind) {
    case "all_users": {
      const words = reachWords([place], ownerEnvironmentName(place.team));
      return {
        key,
        label: words.text,
        title: words.tooltip,
        mark: { kind: "everyone" },
      };
    }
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
          mark: { kind: "bot" },
        };
      return {
        key,
        label: place.name,
        title: `Bot · ${place.name}`,
        mark: { kind: "bot" },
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
    ? madeHere(environment)
    : { key, label: row.source.label, mark: { kind: "repository" } };
}

function madeHere({ personal }: SkillsPickEnvironment): ColumnValue {
  return {
    key: "here",
    label: "Made here",
    mark: { kind: "environment", personal },
  };
}

const TRAYCER: ColumnValue = {
  key: TRAYCER_SOURCE,
  label: "Traycer",
  mark: { kind: "traycer" },
};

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
      mode: modeValues(rows),
      status: STATUS_VALUES,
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
      mode: modeValues(rows),
      status: [],
    },
  };
}

const STATUS_VALUES = [ON, OFF].map(plainValue);

const MODE_VALUES = [
  ...SETTINGS_IN_ORDER.map((setting) => ({
    key: setting,
    label: skillModeLabel(setting),
    mark: null,
  })),
  APP_MODE,
].map(plainValue);

/** The settings that some of the rows have. */
function modeValues(rows: readonly ListRow[]): readonly TableValue[] {
  const found = new Set(rows.map((row) => modeValue(row).key));
  return MODE_VALUES.filter(({ key }) => found.has(key));
}

/** What stands between a table's skills and their Source. */
export function secondColumn({ bot }: TableContents): "who" | "from" {
  return bot === null ? "who" : "from";
}

/** What the table can be filtered by. All that reaches a bot is on. */
function valueColumns(table: TableContents): readonly ValueColumn[] {
  return table.bot === null
    ? ["source", "who", "mode", "status"]
    : ["source", "from", "mode"];
}

type TaskPlace = Extract<TaskOrBotPlace, { kind: "factory" }>;

/**
 * The whole environment, everyone of the team (in Personal of each team a skill
 * comes from), then each task by name, with its bots by name.
 */
function whoValues(
  environment: SkillsPickEnvironment,
  places: readonly ListPlace[],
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
  const everyone = new Map(
    [
      ...(environment.personal
        ? []
        : [
            { kind: "all_users" as const, team: environmentOwner(environment) },
          ]),
      ...places.filter((place) => place.kind === "all_users"),
    ].map((place) => [placeKey(place), place]),
  );
  const value = (place: ListPlace, bots: readonly TableValue[]) => {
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
    ...[...everyone.values()]
      .map((place) => value(place, []))
      .sort((a, b) => a.label.localeCompare(b.label)),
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
 * The bot's own, its task, the environment and everyone, in that order. A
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
    return plainValue({ key, label, mark });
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
  place: ListPlace,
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
  return [
    madeHere(environment),
    ...named("repository"),
    ...named("team"),
    TRAYCER,
  ].map(plainValue);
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
    case "mode":
      return [modeValue(row).key];
    case "status":
      return [statusValue(row).key];
  }
}

/**
 * The ticks on values the list still has: a skill can leave the list with the
 * only value that was ticked, and a tick nobody can see must not hide rows.
 * One on a mode stays, and the filter lists it (`filterColumns`): the person
 * can have set the last skill with it to another mode here.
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
    mode: ticks.mode,
    status: known("status"),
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
      valueColumns(table).every((column) => letsThrough(column, row)),
  );
}

/** The table's columns as its filter offers them. */
export function filterColumns(
  table: TableContents,
  { search, ticks }: SkillListView,
  onView: ChangeSkillListView,
): readonly FilterColumn<ValueColumn>[] {
  return valueColumns(table).map((column) => ({
    id: column,
    label: COLUMN_NAMES[column],
    values:
      column === "mode"
        ? MODE_VALUES.filter(
            ({ key }) =>
              ticks.mode.has(key) ||
              table.values.mode.some((value) => value.key === key),
          )
        : table.values[column],
    ticked: ticks[column],
    countOf: (value) =>
      rowsWith(table, column, value, matchingRows(table, search, ticks, column))
        .length,
    onTicks: (change) =>
      onView((set) => ({
        ...set,
        ticks: { ...set.ticks, [column]: change(set.ticks[column]) },
      })),
  }));
}

/** The ones of `rows` that have the value. */
function rowsWith(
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

/** What "Sort by" offers, how the table opens first. All but "Last changed" are heads of the table too. */
export function sortChoices(
  table: TableContents,
): readonly TableOption<SkillSort["column"]>[] {
  const second = secondColumn(table);
  const named = { id: second, label: COLUMN_NAMES[second] };
  const changed = { id: "changed" as const, label: "Last changed" };
  const name = { id: "name" as const, label: "Name" };
  return [
    ...(table.bot === null ? [changed, name, named] : [named, changed, name]),
    { id: "source", label: COLUMN_NAMES.source },
    { id: "mode", label: COLUMN_NAMES.mode },
  ];
}

/** How the table stands before a head is pressed, and again after its third press. */
export function openingSort({ bot }: TableContents): SkillSort {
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
    case "mode":
      return (a, b) => modeValue(a).label.localeCompare(modeValue(b).label);
    case "changed":
      return (a, b) => changedAt(b) - changedAt(a);
  }
}

/** Traycer's skills say no time, so they stand as the oldest. */
function changedAt(row: ListRow): number {
  return row.lastChange?.at ?? 0;
}

/** Everyone is widest, then the whole environment, each task, each bot; a row counts as its widest place. */
function widthOf(who: readonly TableValue[]): (row: ListRow) => number {
  const order = [
    ...who.filter(isEveryone).map(({ key }) => key),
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

function isEveryone(value: TableValue): boolean {
  return value.mark?.kind === "everyone";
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
 * everyone comes last. There, while places are ticked, a row stands only
 * under those: its other places are not what was asked for.
 */
export function groupedRows(
  table: TableContents,
  rows: readonly ListRow[],
  column: ValueColumn,
  ticks: SkillTicks,
): readonly RowGroup[] {
  const values = table.values[column];
  const ticked = column === "who" ? ticks.who : NO_TICKS.who;
  return [
    ...values.filter((value) => !isEveryone(value)),
    ...values.filter(isEveryone),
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
 * and everyone's, unless it is ticked.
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
    (column === "from" && (kind === "environment" || kind === "everyone"))
  );
}

/**
 * The rows that reach the bot, one that is off among them, with "not in use" as
 * this bot has it: of several skills with one name that are on it gets the
 * nearest, and of two equally near the lower id. The order is the store's own (`skill-precedence.ts` in the services'
 * repository), where Traycer's skills come after everyone's.
 */
function rowsOfBot(
  bot: BotPlace,
  environmentRows: readonly ListRow[],
): readonly ListRow[] {
  const rows = environmentRows.filter(({ places }) =>
    places.some((place) => Number.isFinite(distanceTo(bot, place))),
  );
  const precedence = (row: ListRow) =>
    row.skill === null ? 5 : distanceTo(bot, nearestPlace(bot, row));
  const used = new Map<string, ListRow>();
  for (const row of [...rows].sort(
    (a, b) => precedence(a) - precedence(b) || (a.key < b.key ? -1 : 1),
  ))
    if (row.off === null && !used.has(row.name)) used.set(row.name, row);
  return rows.map((row) => {
    const winner = used.get(row.name);
    return row.off !== null || winner === undefined || winner === row
      ? row
      : { ...row, notInUse: { usedInstead: winner.skill } };
  });
}

/** The nearest of a skill's places that reaches the bot. */
function nearestPlace(bot: BotPlace, { places }: ListRow): ListPlace {
  return places.reduce((nearest, place) =>
    distanceTo(bot, place) < distanceTo(bot, nearest) ? place : nearest,
  );
}

/** How far a place is from the bot, from its own to everyone; infinite for one that does not reach it. */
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
