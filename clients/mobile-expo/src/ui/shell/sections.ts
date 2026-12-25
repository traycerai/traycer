import {
  groupTaskList,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
  type TaskListHeading,
} from "@/components/layout/tabs/side-strip/task-list-grouping";

/** A task the drawer lists. */
export interface DrawerTask {
  readonly row: TaskListGroupInput;
  readonly pinned: boolean;
}

export type DrawerItem =
  | {
      readonly type: "heading";
      readonly key: string;
      readonly heading: TaskListHeading;
      readonly count: number;
      readonly folded: boolean;
    }
  | DrawerLine;

export interface DrawerLine extends DrawerTask {
  readonly type: "task";
  readonly key: string;
  /** The pinned tasks this one can trade places with, or null at an end. */
  readonly above: string | null;
  readonly below: string | null;
}

export interface DrawerList {
  readonly items: readonly DrawerItem[];
  /** The headings in view, in order. */
  readonly keys: readonly string[];
}

/**
 * The drawer's lines: each environment's heading, its pinned tasks in the
 * order of `pinOrder`, then the rest with the newest first.
 */
export function drawerList(input: {
  readonly tasks: readonly DrawerTask[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly environmentsLoaded: boolean;
  readonly viewerId: string | null;
  readonly sectionOrder: readonly string[];
  readonly folded: readonly string[];
  readonly pinOrder: readonly string[];
}): DrawerList {
  const { tasks, folded, pinOrder } = input;
  const byRecent = tasks.toSorted((a, b) => b.row.recentAt - a.row.recentAt);
  const place = new Map(pinOrder.map((id, index) => [id, index]));
  const rank = (task: DrawerTask) => place.get(task.row.id) ?? pinOrder.length;
  const { sections } = groupTaskList<TaskListGroupInput, DrawerTask>({
    rows: byRecent.flatMap((task) => (task.pinned ? [] : [task.row])),
    pinnedEntries: byRecent
      .filter((task) => task.pinned)
      .sort((a, b) => rank(a) - rank(b)),
    environments: input.environments,
    viewerId: input.viewerId,
    directoryLoaded: input.environmentsLoaded,
    groupBy: "environment",
    sectionOrder: input.sectionOrder,
  });
  const items: DrawerItem[] = [];
  const keys: string[] = [];
  for (const { key, heading, pinnedEntries, rows } of sections) {
    const shut = heading !== null && folded.includes(key);
    if (heading) {
      keys.push(key);
      items.push({
        type: "heading",
        key,
        heading,
        count: pinnedEntries.length + rows.length,
        folded: shut,
      });
    }
    if (shut) continue;
    const ordered = pinnedEntries.flatMap(({ row }) =>
      place.has(row.id) && !row.homeLocal ? [row.id] : [],
    );
    for (const { row } of pinnedEntries) {
      const at = ordered.indexOf(row.id);
      items.push({
        type: "task",
        key: row.id,
        row,
        pinned: true,
        above: ordered[at - 1] ?? null,
        below: at < 0 ? null : (ordered[at + 1] ?? null),
      });
    }
    for (const row of rows)
      items.push({
        type: "task",
        key: row.id,
        row,
        pinned: false,
        above: null,
        below: null,
      });
  }
  return { items, keys };
}

/** `order` with two of its entries in each other's place. */
export function trade(
  order: readonly string[],
  one: string,
  other: string,
): readonly string[] {
  return order.map((id) => (id === one ? other : id === other ? one : id));
}

/** The saved order with `key` moved one place among the headings in view. */
export function moveSection(
  keys: readonly string[],
  key: string,
  step: -1 | 1,
): readonly string[] {
  const from = keys.indexOf(key);
  const to = from + step;
  if (from < 0 || to < 0 || to >= keys.length) return keys;
  const next = [...keys];
  next[from] = keys[to];
  next[to] = key;
  return next;
}
