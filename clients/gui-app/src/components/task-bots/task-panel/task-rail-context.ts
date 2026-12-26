import { useFirstChatPending } from "@/components/epic-canvas/first-chat-pending";
import {
  useNewTaskHandoff,
  useTaskInventoryLoading,
} from "@/stores/epics/use-new-task-handoff";
import { createContext, use } from "react";
import type { TaskBotSummary } from "./task-bots-model";

/**
 * What the task's bots surfaces read, computed once for the whole column: the
 * task's bots, the bot whose tab is in front, and the host serving the task.
 */
export interface TaskRailBots {
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly rowCount: number;
  readonly frontBotId: string | null;
  readonly sessionHostId: string;
}

export type BotListStatus = "pending" | "failed" | "complete";
export const BotListStatusContext = createContext<BotListStatus>("complete");

/** Use the same total and waiting state in the drawer and the column. */
export function useBotListPresentation(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly first: string | undefined;
  readonly rowCount: number;
  readonly hasArchivedRows?: boolean;
}) {
  const { epicId, tabId, first, rowCount, hasArchivedRows } = input;
  // A first Send creates a task with exactly one known bot. The chat
  // handoff can end before either inventory answers. Keep that one count
  // only for the same bot. Never infer a zero or a total for another list.
  const chatPending = useFirstChatPending(epicId, tabId);
  const opening = useNewTaskHandoff(epicId);
  const status = use(BotListStatusContext);
  const incomplete = status !== "complete";
  const onlyBot = first !== undefined && rowCount === 1;
  const waiting = useTaskInventoryLoading(
    first ?? epicId,
    onlyBot && opening?.chatId === first,
    incomplete && onlyBot,
  );
  if (chatPending) return { count: null, pending: true, notice: null };
  const count = incomplete && (waiting || !onlyBot) ? null : rowCount;
  // Archived rows are visible in the archive view but never part of the
  // active bot count. A late active list must not hide them.
  const pending =
    status === "pending" &&
    rowCount === 0 &&
    !hasArchivedRows &&
    opening === null;
  return {
    count,
    pending,
    notice: count === null && !pending && opening === null ? status : null,
  };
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
 * What is typed in a new task's Bots search before its session is open. The
 * panel is drawn anew as the session opens, and the new one starts from it.
 */
export interface TaskBotsSearchDraft {
  /** The text held for `epicId`; empty when it is another task's. */
  readonly read: (epicId: string) => string;
  readonly write: (epicId: string, text: string) => void;
  readonly leave: (epicId: string, input: HTMLInputElement) => void;
  readonly resume: (epicId: string, input: HTMLInputElement) => void;
}

export const TaskBotsSearchDraftContext =
  createContext<TaskBotsSearchDraft | null>(null);

/**
 * The element a task panel list scrolls in, for a list drawn as a window of
 * its rows (the Bots list with its workers). `null` until it mounts.
 */
export const TaskPanelScrollerContext = createContext<HTMLDivElement | null>(
  null,
);
