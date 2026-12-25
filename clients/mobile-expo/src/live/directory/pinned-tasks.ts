import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query/query";
import { replaceEqualDeep } from "@tanstack/react-query";
import { afterCurrent } from "./after-current";
import { keepItems } from "./keep-items";
import { keptRead } from "./kept-read";
import { onHistoryChange } from "./organization/view";
import { createPlane, perHome, type Readable } from "./plane";
import { accountPeer, call } from "./rpc";
import { taskEditsSince, watchTaskEdits } from "./task-edits";

const METHOD = "epic.listPinned";
const FRESH_MS = 60_000;
const REQUEST = {
  extensionPhaseVersion: LIST_CLOUD_TASKS_REQUEST.extensionPhaseVersion,
  extensionEpicVersion: LIST_CLOUD_TASKS_REQUEST.extensionEpicVersion,
};

export interface PinnedTasks {
  /** In the person's own order, with a pin just made at the end. */
  readonly taskIds: readonly string[];
  /** The rows the server listed. A pin just made has none yet. */
  readonly tasks: readonly ListTaskLight[];
}

/** Null until the list is read, and for good where nothing serves it. */
interface PinnedPlane extends Readable<PinnedTasks | null> {
  refresh(): Promise<void>;
  /**
   * Shows and saves this order of every pinned task. Rejects when it was not
   * saved, with the old order back in place.
   */
  reorder(taskIds: readonly string[]): Promise<void>;
}

interface Listed {
  readonly tasks: readonly ListTaskLight[];
  readonly version: string;
  readonly readAt: number;
}

function idOf(task: ListTaskLight): string {
  return task.epic?.light?.id ?? task.phase?.light?.id ?? "";
}

function isOlder(version: string, held: string): boolean {
  if (!/^\d+$/.test(version) || !/^\d+$/.test(held)) return false;
  return BigInt(version) < BigInt(held);
}

/** The account's pinned tasks, wherever they are kept. */
export const pinnedTasks = perHome<PinnedPlane>((remote, computer) => {
  let listed: Listed | null = null;
  /** The version read after a refusal. Refusing that one too is a failure. */
  let refreshed: string | null = null;
  let saving = 0;

  function publish(): void {
    if (listed === null) return;
    const edits = taskEditsSince(remote, listed.readAt);
    const ids = new Set(listed.tasks.map(idOf).filter((id) => id !== ""));
    for (const [id, { pinned, deleted }] of edits) {
      if (deleted === true || pinned === false) ids.delete(id);
      else if (pinned === true) ids.add(id);
    }
    const held = plane.get();
    const taskIds = keepItems(held?.taskIds ?? [], [...ids]);
    if (held?.taskIds === taskIds && held.tasks === listed.tasks) return;
    plane.set({ taskIds, tasks: listed.tasks });
  }

  const reads = keptRead(remote, METHOD, FRESH_MS, async (signal) => {
    const readAt = Date.now();
    const answer = await call(
      accountPeer(computer, METHOD),
      METHOD,
      REQUEST,
      signal,
    );
    if (saving > 0) return;
    if (listed !== null && isOlder(answer.version, listed.version)) return;
    listed = {
      tasks: replaceEqualDeep(listed?.tasks ?? [], answer.tasks),
      version: answer.version,
      readAt,
    };
    publish();
  });

  const catchUp = afterCurrent(reads.run);

  const plane = createPlane<PinnedTasks | null>(null, () => {
    const stops = [
      reads.watch(),
      watchTaskEdits(remote, publish, () => void reads.run()),
      onHistoryChange(computer, (change) => {
        if (change === "every-list") catchUp();
      }),
    ];
    publish();
    return () => {
      for (const stop of stops) stop();
    };
  });

  async function reorder(taskIds: readonly string[]): Promise<void> {
    const before = listed;
    if (before === null) throw new Error("Couldn’t save the order.");
    const place = new Map(taskIds.map((id, index) => [id, index]));
    const at = (task: ListTaskLight): number =>
      place.get(idOf(task)) ?? taskIds.length;
    const tasks = before.tasks.toSorted((a, b) => at(a) - at(b));
    listed = { ...before, tasks };
    saving += 1;
    publish();
    try {
      const answer = await call(
        accountPeer(computer, "epic.reorderPinned"),
        "epic.reorderPinned",
        {
          taskIds: tasks.filter((task) => task.home !== "local").map(idOf),
          expectedVersion: before.version,
        },
        null,
      );
      if (answer.saved) {
        refreshed = null;
        listed = { tasks, version: answer.version, readAt: before.readAt };
        return;
      }
    } catch {
      restore(before);
      throw new Error("Couldn’t save the order.");
    } finally {
      saving -= 1;
    }
    // The list changed elsewhere since it was read.
    const again = refreshed === before.version;
    restore(before);
    await reads.run();
    refreshed = listed.version;
    if (again) throw new Error("Couldn’t save the order.");
  }

  function restore(before: Listed): void {
    listed = before;
    publish();
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh: reads.run,
    reorder,
  };
});
