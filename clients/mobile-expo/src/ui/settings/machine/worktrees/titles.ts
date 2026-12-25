import { useEffect, useMemo } from "react";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
} from "@traycer/protocol/host/epic/unary-schemas";
import { rpc, type Remote } from "../../controls";
import { Held, useHeld } from "../cell";
import type { Entry } from "./model";

type Titles = ReadonlyMap<string, string>;

interface TaskTitles {
  readonly held: Held<Titles>;
  /** Asked for already, so a title that has no answer is not asked for again. */
  readonly asked: Set<string>;
}

const byConnection = new WeakMap<Remote, TaskTitles>();
const none = new Held<Titles>(new Map());

function titlesOf(remote: Remote): TaskTitles {
  const existing = byConnection.get(remote);
  if (existing !== undefined) return existing;
  const titles = {
    held: new Held<Titles>(new Map()),
    asked: new Set<string>(),
  };
  byConnection.set(remote, titles);
  return titles;
}

async function ask(remote: Remote, taskIds: readonly string[]) {
  const { held, asked } = titlesOf(remote);
  const wanted = taskIds.filter((id) => !asked.has(id));
  for (const id of wanted) asked.add(id);
  for (let at = 0; at < wanted.length; at += GET_TASK_CONTEXTS_MAX_IDS) {
    const batch = wanted.slice(at, at + GET_TASK_CONTEXTS_MAX_IDS);
    try {
      const { tasks } = await rpc(remote, "epic.getTaskContexts", {
        taskIds: batch,
      });
      const found = Object.entries(tasks).flatMap(([id, task]) => {
        const title = isFoundTaskContext(task)
          ? (task.task.epic?.light?.title.trim() ?? "")
          : "";
        return title.length === 0 ? [] : [[id, title] as const];
      });
      if (found.length > 0) held.set(new Map([...held.get(), ...found]));
    } catch {
      // An older computer has no titles to give; a dropped one is asked again.
      for (const id of batch) asked.delete(id);
      return;
    }
  }
}

/** The names of these tasks, as far as they are known. */
export function useTitlesOf(
  remote: Remote | null,
  taskIds: readonly string[],
): Titles {
  const titles = useHeld(remote === null ? none : titlesOf(remote).held);
  const key = [...new Set(taskIds)].sort().join(",");
  useEffect(() => {
    if (remote !== null && key.length > 0) void ask(remote, key.split(","));
  }, [remote, key]);
  return titles;
}

/** The names of the tasks these worktrees belong to. */
export function useTaskTitles(
  remote: Remote | null,
  entries: readonly Entry[] | null,
): Titles {
  const taskIds = useMemo(
    () =>
      (entries ?? []).flatMap((entry) =>
        entry.owners.map((owner) => owner.epicId),
      ),
    [entries],
  );
  return useTitlesOf(remote, taskIds);
}
