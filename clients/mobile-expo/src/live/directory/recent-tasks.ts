import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query/query";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { onAccountLeft } from "../../ui/auth/account-scope";
import { sameFields } from "../remember";
import { ownActivity } from "./history/activity";
import { tasksOf } from "./history/items";
import { movedTasks } from "./history/moved";
import { historyPages, isCloudPending, nextCursor } from "./history/pages";
import { keepItems } from "./keep-items";
import { pinnedTasks } from "./pinned-tasks";
import { createPlane, perHome, type Readable } from "./plane";
import { taskEditsSince, watchTaskEdits, type TaskEdit } from "./task-edits";
import { editedRow, taskRowOf, type TaskRow } from "./task-rows";

export type RecentTask = TaskRow;

export interface RecentTasks {
  /** Newest first, with every pinned task whatever its age. */
  readonly items: readonly RecentTask[];
  readonly status: "loading" | "ready" | "failed";
  /** Why the last read failed. The items already held stay. */
  readonly error: string | null;
  /** Whether nothing older is left to load. */
  readonly complete: boolean;
  readonly loadingMore: boolean;
  /** The items are this phone's copy from last time. */
  readonly saved: boolean;
}

interface RecentPlane extends Readable<RecentTasks> {
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
}

const SAVED_KEY = "traycer:recent-tasks";
const SAVED_ITEMS = 60;
const SAVE_AFTER_MS = 1_000;

onAccountLeft(() => localStorage.removeItem(SAVED_KEY));

interface SavedTasks {
  readonly userId: string;
  readonly items: readonly RecentTask[];
}

function isSaved(value: unknown): value is SavedTasks {
  return (
    typeof value === "object" &&
    value !== null &&
    "userId" in value &&
    "items" in value &&
    Array.isArray(value.items)
  );
}

/** The person's tasks as this phone last saw them, before anything connects. */
export function savedRecentTasks(userId: string): readonly RecentTask[] | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "");
    return isSaved(saved) && saved.userId === userId ? saved.items : null;
  } catch {
    return null;
  }
}

/** The account's tasks by last activity, live. */
export const recentTasks = perHome<RecentPlane>((remote, computer) => {
  const pages = historyPages(computer, LIST_CLOUD_TASKS_REQUEST);
  const pins = pinnedTasks(computer);
  const activity = ownActivity(remote);
  const moved = movedTasks(computer);
  const read = new WeakMap<ListTaskLight, TaskRow | null>();
  let drawn = new Map<string, Drawn>();
  /** This phone's copy, until the account's rows have come. */
  let before = savedRecentTasks(remote.userId);
  let save: ReturnType<typeof setTimeout> | null = null;

  interface Drawn {
    readonly from: TaskRow;
    readonly edit: TaskEdit | undefined;
    readonly at: number;
    readonly pinned: boolean | null;
    readonly item: RecentTask;
  }

  function rowOf(task: ListTaskLight): TaskRow | null {
    const held = read.get(task);
    if (held !== undefined) return held;
    const row = taskRowOf(task, remote.hostId);
    read.set(task, row);
    return row;
  }

  function draw(
    from: TaskRow,
    edit: TaskEdit | undefined,
    changedAt: number | undefined,
    listedPin: boolean | undefined,
  ): Drawn {
    const at = Math.max(from.row.recentAt, changedAt ?? 0);
    const held = drawn.get(from.row.id);
    if (
      held?.from === from &&
      held.at === at &&
      held.pinned === (listedPin ?? null) &&
      sameFields(held.edit ?? {}, edit ?? {})
    )
      return held;
    const { row, pinned, chatHostIds } = editedRow(from, edit);
    return {
      from,
      edit,
      at,
      pinned: listedPin ?? null,
      item: {
        row: at === row.recentAt ? row : { ...row, recentAt: at },
        pinned: listedPin ?? pinned,
        chatHostIds,
      },
    };
  }

  function itemsOf(tasks: readonly HistoryListedTask[]): readonly RecentTask[] {
    const listed = pins.get();
    const pinned = listed === null ? null : new Set(listed.taskIds);
    const { changes } = activity.get();
    const next = new Map<string, Drawn>();
    const add = (
      from: TaskRow | null,
      edits: ReadonlyMap<string, TaskEdit>,
    ): void => {
      if (from === null || next.has(from.row.id)) return;
      const { id } = from.row;
      const edit = edits.get(id);
      if (edit?.deleted === true) return;
      next.set(id, draw(from, edit, changes.get(id)?.at, pinned?.has(id)));
    };
    const edits = taskEditsSince(remote, pages.get().readAt);
    for (const task of tasks) add(rowOf(task), edits);
    for (const task of moved.get().rows.values()) add(rowOf(task), edits);
    for (const task of listed?.tasks ?? []) add(rowOf(task), edits);
    if (before !== null) {
      const every = taskEditsSince(remote, 0);
      for (const task of before) add(task, every);
    }
    drawn = next;
    return [...next.values()]
      .sort((a, b) => b.at - a.at)
      .map(({ item }) => item);
  }

  function update(): void {
    const { pages: listed, cloudRows, loadingMore } = pages.get();
    if (cloudRows) before = null;
    const held = plane.get();
    const items = keepItems(held.items, itemsOf(tasksOf(listed)));
    const next: RecentTasks = {
      items,
      ...outcome(items),
      complete: nextCursor(listed) === null,
      loadingMore,
      saved: before !== null,
    };
    if (sameFields(held, next)) return;
    plane.set(next);
    // A copy of this computer's rows alone would lose the others.
    if (cloudRows && items !== held.items) keep();
  }

  /** With no row at all, this computer's answer alone says nothing yet. */
  function outcome(
    items: readonly RecentTask[],
  ): Pick<RecentTasks, "status" | "error"> {
    const { pages: listed, cloudRows, status, error } = pages.get();
    if (items.length > 0 || cloudRows || status !== "ready")
      return { status, error };
    return listed.some(isCloudPending)
      ? { status: "loading", error: null }
      : { status: "failed", error: error ?? "Couldn’t load tasks." };
  }

  function keep(): void {
    save ??= setTimeout(() => {
      save = null;
      if (remote.signal.aborted) return;
      const { items } = plane.get();
      const kept: SavedTasks = {
        userId: remote.userId,
        items: items.filter(
          (item, index) => index < SAVED_ITEMS || item.pinned === true,
        ),
      };
      localStorage.setItem(SAVED_KEY, JSON.stringify(kept));
    }, SAVE_AFTER_MS);
  }

  const plane = createPlane<RecentTasks>(
    {
      items: before ?? [],
      status: "loading",
      error: null,
      complete: true,
      loadingMore: false,
      saved: before !== null,
    },
    () => {
      const stops = [
        pages.subscribe(update),
        pins.subscribe(update),
        activity.subscribe(update),
        moved.subscribe(update),
        watchTaskEdits(remote, update, () => undefined),
      ];
      update();
      return () => {
        for (const stop of stops) stop();
      };
    },
  );

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    async refresh() {
      await Promise.all([pages.refresh(), pins.refresh()]);
    },
    loadMore: pages.loadMore,
  };
});
