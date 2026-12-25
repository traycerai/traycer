import {
  historyPullRequestQueryNumber,
  historyPullRequestSearchEpicIds,
  historyWorktreeSearchEpicIds,
} from "@/components/home/data/home-page.data";
import type { ComputerClient } from "../../../client";
import { createPlane, type Readable } from "../plane";
import { linkOf, messageOf } from "../rpc";
import {
  NO_TASK_CONTEXTS,
  readTaskContexts,
  type TaskContexts,
} from "../task-contexts";
import { taskWorktrees } from "./worktrees";

export interface LocalMatches {
  readonly tasks: TaskContexts;
  readonly error: string | null;
}

export interface LocalMatchReader extends Readable<LocalMatches> {
  refresh(): Promise<void>;
}

/**
 * Tasks whose worktree on this computer has the typed branch, folder or pull
 * request. The cloud knows none of those, so its search cannot find them.
 */
export function localMatches(
  computer: ComputerClient,
  query: string,
): LocalMatchReader {
  const remote = linkOf(computer);
  const worktrees = taskWorktrees(computer);
  const pullRequest = historyPullRequestQueryNumber(query);
  let taskIds: readonly string[] = [];
  let asked = "";
  let reading: AbortController | null = null;
  let lookingUp: AbortController | null = null;
  let readError: string | null = null;
  let lookUpError: string | null = null;

  const plane = createPlane<LocalMatches>(
    { tasks: NO_TASK_CONTEXTS, error: null },
    () => {
      if (query.length === 0) return () => undefined;
      let listed = worktrees.get().rows.length;
      const stop = worktrees.subscribe(() => {
        find();
        const { length } = worktrees.get().rows;
        if (length !== listed) lookUp();
        listed = length;
      });
      find();
      lookUp();
      return () => {
        stop();
        if (reading !== null) asked = "";
        reading?.abort();
        reading = null;
        lookingUp?.abort();
        lookingUp = null;
      };
    },
  );

  function lookUp(): void {
    if (pullRequest === null) return;
    lookingUp?.abort();
    const mine = new AbortController();
    lookingUp = mine;
    lookUpError = null;
    worktrees.lookUpAll(mine.signal).catch((error: unknown) => {
      if (lookingUp !== mine) return;
      lookUpError = messageOf(error);
      show(plane.get().tasks);
    });
  }

  function show(tasks: TaskContexts): void {
    const last = plane.get();
    // A branch or folder is one more place to look. A pull request number can
    // match nowhere else, so its answer is wrong without the worktrees.
    const worktreeError =
      pullRequest === null ? null : (worktrees.get().error ?? lookUpError);
    const error = worktreeError ?? readError;
    if (tasks !== last.tasks || error !== last.error)
      plane.set({ tasks, error });
  }

  function find(): void {
    const { rows } = worktrees.get();
    const found = new Set([
      ...historyWorktreeSearchEpicIds(query, rows),
      ...(pullRequest === null
        ? []
        : historyPullRequestSearchEpicIds(pullRequest, rows)),
    ]);
    taskIds = [...found].sort((a, b) => a.localeCompare(b));
    const key = taskIds.join();
    if (key === asked) return show(plane.get().tasks);
    asked = key;
    void read();
  }

  async function read(): Promise<void> {
    reading?.abort();
    const mine = new AbortController();
    reading = mine;
    try {
      const tasks =
        taskIds.length === 0
          ? NO_TASK_CONTEXTS
          : await readTaskContexts(remote, taskIds, mine.signal);
      if (reading !== mine) return;
      readError = null;
      show(tasks);
    } catch (error) {
      if (reading !== mine) return;
      readError = messageOf(error);
      show(plane.get().tasks);
    } finally {
      if (reading === mine) reading = null;
    }
  }

  return { get: plane.get, subscribe: plane.subscribe, refresh: read };
}
