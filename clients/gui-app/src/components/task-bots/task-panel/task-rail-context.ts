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

/**
 * Whether a list is drawn under a header that already names it and carries
 * its count and add control: the desktop column's panel header does, the
 * phone drawer's tab row does not.
 */
export const ListNamedByPanelHeaderContext = createContext(false);

/**
 * Whether the column's Bots list shows search results in place of the list,
 * which the list reports and its header reads: the header's count is the
 * list's, so it steps aside while the results stand in for the list.
 */
export interface TaskBotsSearching {
  readonly searching: boolean;
  readonly setSearching: (searching: boolean) => void;
}

export const TaskBotsSearchingContext = createContext<TaskBotsSearching | null>(
  null,
);

/**
 * The element a task panel list scrolls in, for a list drawn as a window of
 * its rows (the Bots list with its workers). `null` until it mounts.
 */
export const TaskPanelScrollerContext = createContext<HTMLDivElement | null>(
  null,
);
