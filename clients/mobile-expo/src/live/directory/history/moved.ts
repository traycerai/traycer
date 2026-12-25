import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query/query";
import { replaceEqualDeep } from "@tanstack/react-query";
import { createPlane, perHome, type Readable } from "../plane";
import {
  NO_TASK_CONTEXTS,
  readTaskContexts,
  type TaskContexts,
} from "../task-contexts";
import { ownActivity } from "./activity";
import { tasksOf } from "./items";
import { historyPages } from "./pages";

/**
 * Tasks the person just worked in that the loaded pages of the whole list do
 * not have. They belong at its top before its next read says so.
 */
export const movedTasks = perHome<Readable<TaskContexts>>(
  (remote, computer) => {
    const pages = historyPages(computer, LIST_CLOUD_TASKS_REQUEST);
    const activity = ownActivity(remote);
    let asked = "";
    let reading: AbortController | null = null;

    const plane = createPlane<TaskContexts>(NO_TASK_CONTEXTS, () => {
      const stops = [activity.subscribe(find), pages.subscribe(find)];
      find();
      return () => {
        for (const stop of stops) stop();
        reading?.abort();
        reading = null;
        asked = "";
      };
    });

    function missing(): readonly string[] {
      const { pages: loaded } = pages.get();
      const { changes } = activity.get();
      if (loaded.length === 0 || changes.size === 0) return [];
      const listed = new Set(
        tasksOf(loaded).map(
          (task) => task.epic?.light?.id ?? task.phase?.light?.id,
        ),
      );
      return [...changes.keys()].filter((id) => !listed.has(id)).sort();
    }

    function find(): void {
      const taskIds = missing();
      const key = taskIds.join();
      if (key === asked) return;
      asked = key;
      reading?.abort();
      reading = null;
      if (taskIds.length === 0) plane.set(NO_TASK_CONTEXTS);
      else void read(taskIds);
    }

    async function read(taskIds: readonly string[]): Promise<void> {
      const mine = new AbortController();
      reading = mine;
      try {
        const found = await readTaskContexts(remote, taskIds, mine.signal);
        if (reading !== mine) return;
        const last = plane.get().rows;
        const rows = new Map(
          [...found.rows].map(([taskId, task]) => [
            taskId,
            replaceEqualDeep(last.get(taskId), task),
          ]),
        );
        plane.set({ ...found, rows });
      } catch {
        // The list rereads after the same activity, and that asks again.
        if (reading === mine) asked = "";
      }
    }

    return { get: plane.get, subscribe: plane.subscribe };
  },
);
