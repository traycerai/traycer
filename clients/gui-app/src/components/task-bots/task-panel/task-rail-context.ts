import { useFirstChatPending } from "@/components/epic-canvas/first-chat-pending";
import {
  useNewTaskHandoff,
  useTaskInventoryLoading,
} from "@/stores/epics/use-new-task-handoff";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { createContext, use } from "react";
import type { TaskBotSummary } from "./task-bots-model";

/**
 * What the task's bots surfaces read, computed once for the whole column: the
 * task's bots, the bot whose tab is in front, and the host serving the task.
 */
export interface TaskRailBots {
  readonly shown: boolean;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly rowCount: number;
  /** A carried list keeps its count, without answering a search on the new host. */
  readonly lastCount: number | "carried" | null;
  readonly frontBotId: string | null;
  readonly sessionHostId: string;
}

/**
 * The bots the task's lists draw until its own list is in, as they came ahead
 * of it, and `null` from then on: {@link TaskRailBots.bots} has none until then,
 * so whatever acts on a bot finds the task's own.
 */
export const BotsAheadContext =
  createContext<ReadonlyArray<TaskBotSummary> | null>(null);

export type BotListStatus = "pending" | "failed" | "complete";
export const BotListStatusContext = createContext<BotListStatus>("complete");
export const SidebarArchiveActive = createContext(false);
export const ArchiveRowActionContext = createContext<{
  readonly hold: () => (() => void) | null;
  readonly canSubmit: () => boolean;
} | null>(null);

/**
 * Whether the bots of the task's own list are all it has, so that nobody else
 * needs to answer for them.
 */
export function useOwnBotsAreAll(): boolean {
  return useMaybeEpicStore(
    (state) => state.aloneInTask && state.chatsAhead === null,
    false,
  );
}

/** Use the same total and waiting state in the drawer and the column. */
export function useBotListPresentation(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly first: string | undefined;
  readonly rowCount: number;
  readonly hasContent?: boolean;
}) {
  const { epicId, tabId, first, rowCount, hasContent } = input;
  const alone = useOwnBotsAreAll();
  // A first Send creates a task with exactly one known bot. The chat
  // handoff can end before either inventory answers. Keep that one count
  // only for the same bot. Never infer a zero or a total for another list.
  const chatPending = useFirstChatPending(epicId, tabId);
  const opening = useNewTaskHandoff(epicId);
  const status = use(BotListStatusContext);
  const incomplete = status !== "complete" && !alone;
  const onlyBot = first !== undefined && rowCount === 1;
  const waiting = useTaskInventoryLoading(
    first ?? epicId,
    onlyBot && opening?.chatId === first,
    incomplete && onlyBot,
  );
  const last = use(TaskRailBotsContext)?.lastCount;
  if (chatPending)
    return { count: null, pending: true, failed: false, chatPending };
  const count =
    last === "carried"
      ? rowCount
      : (last ?? (incomplete && (waiting || !onlyBot) ? null : rowCount));
  if (opening !== null)
    return { count, pending: false, failed: false, chatPending };
  return {
    ...botListState(count, status, rowCount > 0 || hasContent === true),
    chatPending,
  };
}

// Archived rows and independent message searches can supply content
// before the active count is known. Only the chat holds them back.
function botListState(
  count: number | null,
  status: BotListStatus,
  hasRows: boolean,
) {
  const pending = status === "pending" && !hasRows && count !== 0;
  // A live host can confirm this list is complete even when the
  // teammate lookup fails. Losing that confirmation drops the count.
  const failed = status === "failed" && count === null;
  return { count, pending, failed };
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
