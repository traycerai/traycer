import {
  foundTaskContextRows,
  taskContextHomeAnswers,
} from "@/lib/epics/host-task-reads";
import {
  withHistoryRowPeer,
  withHistorySyncPending,
  type HistoryListedTask,
} from "@/lib/history-composition/history-row-peer";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import { call, type Remote } from "./rpc";

export interface TaskContexts {
  readonly rows: ReadonlyMap<string, HistoryListedTask>;
  /** The computer's word on each task it could decide, found or not. */
  readonly results: ReadonlyMap<string, TaskContextResult>;
  /** Whether the computer keeps the task only on itself, for each it said. */
  readonly local: ReadonlyMap<string, boolean>;
  /** Tasks whose owning environment the computer could state. */
  readonly ownerAnswered: ReadonlySet<string>;
}

export const NO_TASK_CONTEXTS: TaskContexts = {
  rows: new Map(),
  results: new Map(),
  local: new Map(),
  ownerAnswered: new Set(),
};

/** The tasks with these ids, wherever they are kept. */
export async function readTaskContexts(
  remote: Remote,
  taskIds: readonly string[],
  signal: AbortSignal,
): Promise<TaskContexts> {
  const asked: string[][] = [];
  for (let from = 0; from < taskIds.length; from += GET_TASK_CONTEXTS_MAX_IDS)
    asked.push(taskIds.slice(from, from + GET_TASK_CONTEXTS_MAX_IDS));
  const answers = await Promise.all(
    asked.map((ids) =>
      call(remote, "epic.getTaskContexts", { taskIds: ids }, signal),
    ),
  );
  const rows = new Map<string, HistoryListedTask>();
  const results = new Map<string, TaskContextResult>();
  const local = new Map<string, boolean>();
  const ownerAnswered = new Set<string>();
  for (const answer of answers) {
    const pending = new Set(answer.syncPendingTaskIds);
    for (const [taskId, result] of Object.entries(answer.tasks))
      results.set(taskId, result);
    for (const [taskId, row] of foundTaskContextRows(answer)) {
      rows.set(
        taskId,
        withHistorySyncPending(withHistoryRowPeer(row, remote.hostId), pending),
      );
      if (answer.ownerEnvironmentIdByTaskId !== undefined)
        ownerAnswered.add(taskId);
    }
    for (const [taskId, isLocal] of taskContextHomeAnswers(
      answer.tasks,
      answer.localHomedTaskIds,
    ) ?? [])
      local.set(taskId, isLocal);
  }
  return { rows, results, local, ownerAnswered };
}
