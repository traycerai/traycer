import { useMemo } from "react";
import type { ComputerClient } from "../../../client";
import type { Readable } from "../../../live/directory/plane";
import {
  tasksById,
  type TaskLookup,
} from "../../../live/directory/tasks-by-id";
import { useReadable } from "../../../live/directory/use-readable";

const NOTHING: ReadonlyMap<string, TaskLookup> = new Map();
const NOWHERE: Readable<ReadonlyMap<string, TaskLookup>> = {
  get: () => NOTHING,
  subscribe: () => () => undefined,
};

/** The task's name, or null until it is read. The task need not be open. */
export function useTaskTitle(
  computer: ComputerClient,
  taskId: string,
): string | null {
  const lookup = useReadable(
    useMemo(
      () =>
        computer.remote === null ? NOWHERE : tasksById(computer, [taskId]),
      [computer, taskId],
    ),
  ).get(taskId);
  return lookup?.state === "found" && lookup.row.title !== ""
    ? lookup.row.title
    : null;
}
