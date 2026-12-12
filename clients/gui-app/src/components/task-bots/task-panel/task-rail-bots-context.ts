import { createContext } from "react";
import type { TaskBotSummary } from "./task-bots-model";

/**
 * What the task's bots surfaces read, computed once for the whole column: the
 * task's bots, the bot whose tab is in front, and the host serving the task.
 */
export interface TaskRailBots {
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly sessionHostId: string;
}

export const TaskRailBotsContext = createContext<TaskRailBots | null>(null);
