import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { TaskKindFacts } from "@traycer/protocol/host/epic/task-kind";

/**
 * Default stale window for the title/context readers of
 * `epic.getTaskContexts`. Most callers render a Task title next to an id,
 * so a fetch per mount buys nothing. History explicitly refetches its mounted
 * batches while reconciling an off-page activity key. This default is much
 * longer than the existence reconciler's window
 * (`epic-tab-existence-reconciler.tsx`), which checks destructive existence.
 * A rename still lands promptly:
 * the epic's own Y.Doc drives every surface that shows a live title, and this
 * batch only backfills ids no cloud-tasks page has cached.
 */
export const TASK_CONTEXT_TITLE_STALE_TIME_MS = 5 * 60_000;

export function isTaskContextsResponse(
  value: unknown,
): value is GetTaskContextsResponse {
  return (
    value !== null &&
    typeof value === "object" &&
    "tasks" in value &&
    value.tasks !== null &&
    typeof value.tasks === "object"
  );
}

/** A found arm alone does not establish which task its optional fields describe. */
export function foundForTask(
  row: TaskContextResult | undefined,
  taskId: string,
): row is Extract<TaskContextResult, { status: "found" }> {
  return isFoundTaskContext(row) && row.task.epic?.light?.id === taskId;
}

/** What a host's last answer said about one task it serves. */
export interface HostTaskRead {
  /**
   * The task's row, when that answer found it; `null` when it named the task
   * but would not or could not give its row (denied, not found).
   */
  readonly row: ListTaskLight | null;
  /** Whether the host keeps it only on itself; `null` from an answer with no home marker. */
  readonly local: boolean | null;
}

/** One host's last answer, by task id. */
export type HostTaskReads = Readonly<Record<string, HostTaskRead>>;

export const NO_HOST_TASK_READS: HostTaskReads = {};

export function hostTaskReadOf(
  reads: HostTaskReads,
  taskId: string,
): HostTaskRead | undefined {
  return Object.hasOwn(reads, taskId) ? reads[taskId] : undefined;
}

/**
 * The rows one answer found, each as a list row reads it: the frozen row
 * cannot carry activity (`@1.4`) or kind and look (`@1.5`), so they come in
 * sibling maps and are put back on it. A fact the host did not send is left
 * off.
 */
export function foundTaskContextRows(
  data: GetTaskContextsResponse,
): ReadonlyMap<string, ListTaskLight> {
  const rows = new Map<string, ListTaskLight>();
  for (const [taskId, resolution] of Object.entries(data.tasks)) {
    if (!isFoundTaskContext(resolution)) continue;
    const recentAt = data.recentAtByTaskId?.[taskId];
    rows.set(taskId, {
      ...resolution.task,
      ...(recentAt === undefined ? {} : { recentAt }),
      ...data.taskKindByTaskId?.[taskId],
    });
  }
  return rows;
}

/**
 * What one `epic.getTaskContexts` answer says about where its tasks live: for
 * each id in `tasks`, whether the host keeps it only on its computer. `null`
 * for an answer with no home marker (an older host or negotiation), which
 * says nothing about any id. An id the host could not decide is not in
 * `tasks`, so it has no entry.
 */
export function taskContextHomeAnswers(
  tasks: Readonly<Record<string, unknown>>,
  localHomedTaskIds: ReadonlyArray<string> | undefined,
): ReadonlyMap<string, boolean> | null {
  if (localHomedTaskIds === undefined) return null;
  const local = new Set(localHomedTaskIds);
  return new Map(
    Object.keys(tasks).map((taskId) => [taskId, local.has(taskId)]),
  );
}

// A list may retain an unmarked answer from an older peer while a newer
// peer supplies explicit home answers for tasks added later.
export type TaskListContexts = GetTaskContextsResponse & {
  readonly homesByTask?: ReadonlyMap<string, boolean>;
};

/**
 * What `answer` says of each task it names (every id in its `tasks`, found or
 * not); an id it left out (undecided) it says nothing of.
 */
export function hostTaskReadsOf(
  answer: TaskListContexts | undefined,
): HostTaskReads {
  if (answer === undefined) return NO_HOST_TASK_READS;
  const rows = foundTaskContextRows(answer);
  const homes =
    answer.homesByTask ??
    taskContextHomeAnswers(answer.tasks, answer.localHomedTaskIds);
  return Object.fromEntries(
    Object.keys(answer.tasks).map((taskId) => [
      taskId,
      { row: rows.get(taskId) ?? null, local: homes?.get(taskId) ?? null },
    ]),
  );
}

/** Only the list combines independently aged answers from this host. */
export function mergedTaskContexts(
  answers: ReadonlyArray<GetTaskContextsResponse>,
): TaskListContexts {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  const recentAt: Record<string, number> = {};
  const kinds: Record<string, TaskKindFacts> = {};
  const localHomed: string[] = [];
  for (const answer of answers) {
    Object.assign(tasks, answer.tasks);
    Object.assign(recentAt, answer.recentAtByTaskId);
    Object.assign(kinds, answer.taskKindByTaskId);
    localHomed.push(...(answer.localHomedTaskIds ?? []));
  }
  const marked = answers.every(
    (answer) => answer.localHomedTaskIds !== undefined,
  );
  // The wire's optional array can only express all-or-none support.
  // Keep mixed support in the list projection, leaving an unmarked
  // task unknown rather than treating it as cloud-homed.
  const homesByTask = new Map<string, boolean>();
  if (!marked) {
    for (const answer of answers) {
      const homes = taskContextHomeAnswers(
        answer.tasks,
        answer.localHomedTaskIds,
      );
      if (homes !== null) {
        for (const [id, local] of homes) homesByTask.set(id, local);
      }
    }
  }
  return {
    tasks,
    ...(homesByTask.size > 0 ? { homesByTask } : {}),
    ...(answers.some((answer) => answer.recentAtByTaskId !== undefined)
      ? { recentAtByTaskId: recentAt }
      : {}),
    ...(answers.some((answer) => answer.taskKindByTaskId !== undefined)
      ? { taskKindByTaskId: kinds }
      : {}),
    ...(marked ? { localHomedTaskIds: localHomed } : {}),
  };
}
