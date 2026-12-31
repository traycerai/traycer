import { createContext, use } from "react";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";

/** One worker of a bot or thread chat, as its lists above the box show it. */
export interface CourierWorker {
  readonly id: string;
  /** As the task holds it; empty while it has none. */
  readonly title: string;
  readonly hostId: string | null;
  readonly updatedAt: number;
  readonly harnessId: string | null;
  /** Its chat is still being moved, so it cannot be opened yet. */
  readonly pendingMove: boolean;
  /**
   * `working` while it is in a turn, `waiting` while it works only in the
   * background (a command, a monitor, a timer), else `null`.
   */
  readonly activity: CourierWorkerActivity | null;
  /** Whether its chat shows a failure the person has not read. */
  readonly failed: boolean;
}

export type CourierWorkerActivity = "working" | "waiting";

/**
 * A chat's workers, counted once per list each belongs to: those working or
 * waiting (working first), and those that failed. A worker that failed and
 * runs again is in both.
 */
export interface CourierWorkerLists {
  readonly working: ReadonlyArray<CourierWorker>;
  readonly failed: ReadonlyArray<CourierWorker>;
}

/** A chat's workers as the open task holds them. */
export interface WorkerRows {
  readonly chats: ReadonlyArray<TaskChatRow>;
  /** By chat id. */
  readonly harnessIds: ReadonlyMap<string, string>;
}

const NO_WORKERS: ReadonlyArray<CourierWorker> = [];

export const NO_WORKER_LISTS: CourierWorkerLists = {
  working: NO_WORKERS,
  failed: NO_WORKERS,
};

export const NO_WORKER_ROWS: WorkerRows = { chats: [], harnessIds: new Map() };

/**
 * Each worker's model name while its list is open, by its host, then by its
 * chat id (`WorkerModelsReader`). `null` is a worker its host was read for and
 * has no name for; a worker not read yet, or whose read failed, is absent.
 */
export type WorkerModels = ReadonlyMap<
  string,
  ReadonlyMap<string, string | null>
>;

export const NO_WORKER_MODELS: WorkerModels = new Map();

/** The model name the open list shows after `worker`'s name, if any. */
export function workerModel(
  models: WorkerModels,
  worker: CourierWorker,
): string | null {
  if (worker.hostId === null) return null;
  return models.get(worker.hostId)?.get(worker.id) ?? null;
}

/**
 * The model names read while the chat's list is closed, so an opening list
 * names them at once (`WorkerModelsPreload`).
 */
export const PreloadedWorkerModelsContext =
  createContext<WorkerModels>(NO_WORKER_MODELS);

/**
 * `fresh` over `preloaded`: a preloaded name is kept until the open list has
 * read that worker, and dropped where that read finds no name.
 */
export function overlayWorkerModels(
  preloaded: WorkerModels,
  fresh: WorkerModels,
): WorkerModels {
  if (preloaded.size === 0) return fresh;
  const merged = new Map(preloaded);
  for (const [hostId, labels] of fresh) {
    merged.set(hostId, new Map([...(preloaded.get(hostId) ?? []), ...labels]));
  }
  return merged;
}

/** The lists of the bot or thread chat below, provided by `CourierWorkersProvider`. */
export const CourierWorkersContext =
  createContext<CourierWorkerLists>(NO_WORKER_LISTS);

/** The worker lists of the bot or thread chat below its provider. */
export function useCourierWorkerLists(): CourierWorkerLists {
  return use(CourierWorkersContext);
}

/** A worker's activity: in a turn first, else in the background, else none. */
export function workerActivity(
  activity: EpicAgentActivity,
  id: string,
): CourierWorkerActivity | null {
  if (activity.turn.has(id)) return "working";
  if (activity.working.has(id)) return "waiting";
  return null;
}

/**
 * The two lists: Working before Waiting in the first, each part and the
 * failed list most recently updated first, ties by id.
 */
export function courierWorkerLists(
  rows: WorkerRows,
  activity: EpicAgentActivity,
  failures: ReadonlyMap<string, boolean>,
): CourierWorkerLists {
  if (rows.chats.length === 0) return NO_WORKER_LISTS;
  const workers = rows.chats.map((chat): CourierWorker => ({
    id: chat.id,
    title: chat.title,
    hostId: chat.hostId,
    updatedAt: chat.updatedAt,
    harnessId: rows.harnessIds.get(chat.id) ?? null,
    pendingMove: chat.pendingMove,
    activity: workerActivity(activity, chat.id),
    failed:
      chat.hostId !== null &&
      failures.get(chatFailureKey(chat.hostId, chat.id)) === true,
  }));
  const working = workers
    .filter((worker) => worker.activity !== null)
    .sort(
      (left, right) =>
        activityRank(left) - activityRank(right) || newestFirst(left, right),
    );
  const failed = workers.filter((worker) => worker.failed).sort(newestFirst);
  return {
    working: working.length === 0 ? NO_WORKERS : working,
    failed: failed.length === 0 ? NO_WORKERS : failed,
  };
}

function activityRank(worker: CourierWorker): number {
  return worker.activity === "working" ? 0 : 1;
}

function newestFirst(left: CourierWorker, right: CourierWorker): number {
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

export function sameWorkerRows(left: WorkerRows, right: WorkerRows): boolean {
  if (left === right) return true;
  if (left.chats.length !== right.chats.length) return false;
  if (left.harnessIds.size !== right.harnessIds.size) return false;
  for (const [id, harnessId] of left.harnessIds) {
    if (right.harnessIds.get(id) !== harnessId) return false;
  }
  return left.chats.every((chat, index) => {
    const other = right.chats.at(index);
    return (
      other !== undefined &&
      chat.id === other.id &&
      chat.title === other.title &&
      chat.hostId === other.hostId &&
      chat.updatedAt === other.updatedAt &&
      chat.pendingMove === other.pendingMove
    );
  });
}

export function sameWorkerLists(
  left: CourierWorkerLists,
  right: CourierWorkerLists,
): boolean {
  return (
    sameWorkers(left.working, right.working) &&
    sameWorkers(left.failed, right.failed)
  );
}

function sameWorkers(
  left: ReadonlyArray<CourierWorker>,
  right: ReadonlyArray<CourierWorker>,
): boolean {
  return (
    left.length === right.length &&
    left.every((worker, index) => {
      const other = right.at(index);
      return (
        other !== undefined &&
        worker.id === other.id &&
        worker.title === other.title &&
        worker.hostId === other.hostId &&
        worker.updatedAt === other.updatedAt &&
        worker.harnessId === other.harnessId &&
        worker.pendingMove === other.pendingMove &&
        worker.activity === other.activity &&
        worker.failed === other.failed
      );
    })
  );
}
