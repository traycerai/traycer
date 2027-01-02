import { createContext, useContext } from "react";
import type { JoinedEnvironment } from "./environment-view";

export type TaskHome = JoinedEnvironment;

export interface TaskDirectory {
  readonly joined: readonly TaskHome[];
  readonly unavailableTaskIds?: ReadonlySet<string>;
  readonly byTask: ReadonlyMap<string, TaskHome>;
}

export const TaskEnvironmentContext = createContext<TaskDirectory | null>(null);

export function useTaskHome(taskId: string | null): TaskHome | null {
  const directory = useContext(TaskEnvironmentContext);
  return taskId === null ? null : (directory?.byTask.get(taskId) ?? null);
}
