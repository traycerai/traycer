import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { TaskKindFacts } from "@traycer/protocol/host/epic/task-kind";

/** What a host's last answer said about one task it serves. */
export interface HostTaskRead {
  /**
   * The task's row, when that answer found it; `null` when it named the task
   * but would not or could not give its row (denied, not found).
   */
  readonly row: ListTaskLight | null;
  /** Whether the host keeps it only on itself; `null` from an answer with no home marker. */
  readonly local: boolean | null;
  /**
   * Whether the answer carried the `@1.6` `ownerEnvironmentIdByTaskId` map.
   * `false` means a pre-`@1.6` peer could not report explicit owners, so an
   * omitted `ownerEnvironmentId` cannot be told apart from a legacy task.
   */
  readonly ownerAnswered: boolean;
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
 * cannot carry activity (`@1.4`), kind and look (`@1.5`), or explicit owner
 * environment (`@1.6`), so they come in sibling maps and are put back on it. A
 * fact the host did not send is left off.
 */
export function foundTaskContextRows(
  data: GetTaskContextsResponse,
): ReadonlyMap<string, ListTaskLight> {
  const rows = new Map<string, ListTaskLight>();
  for (const [taskId, resolution] of Object.entries(data.tasks)) {
    if (!isFoundTaskContext(resolution)) continue;
    const recentAt = data.recentAtByTaskId?.[taskId];
    const ownerEnvironmentId = data.ownerEnvironmentIdByTaskId?.[taskId];
    rows.set(taskId, {
      ...resolution.task,
      ...(recentAt === undefined ? {} : { recentAt }),
      ...(ownerEnvironmentId === undefined ? {} : { ownerEnvironmentId }),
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

/**
 * What `answer` says of each task it names (every id in its `tasks`, found or
 * not); an id it left out (undecided) it says nothing of.
 */
export function hostTaskReadsOf(
  answer: GetTaskContextsResponse | undefined,
): HostTaskReads {
  if (answer === undefined) return NO_HOST_TASK_READS;
  const rows = foundTaskContextRows(answer);
  const homes = taskContextHomeAnswers(answer.tasks, answer.localHomedTaskIds);
  const ownerAnswered = answer.ownerEnvironmentIdByTaskId !== undefined;
  return Object.fromEntries(
    Object.keys(answer.tasks).map((taskId) => [
      taskId,
      {
        row: rows.get(taskId) ?? null,
        local: homes?.get(taskId) ?? null,
        ownerAnswered,
      },
    ]),
  );
}

/**
 * The task list keeps one answer per host and account. Remember the exact
 * request on that answer, including IDs the host left undecided. A cancelled
 * read can restore the previous answer with its own request.
 */
export const taskListRequestByAnswer = new WeakMap<
  GetTaskContextsResponse,
  string
>();

/**
 * The batches of one read as one answer. It marks home only when every batch
 * did: a batch without the marker says nothing about home, and one answer
 * cannot say that of only some of its ids.
 */
export function mergedTaskContexts(
  answers: ReadonlyArray<GetTaskContextsResponse>,
): GetTaskContextsResponse {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  const recentAt: Record<string, number> = {};
  const kinds: Record<string, TaskKindFacts> = {};
  const ownerEnvironments: Record<string, string> = {};
  const localHomed: string[] = [];
  for (const answer of answers) {
    Object.assign(tasks, answer.tasks);
    Object.assign(recentAt, answer.recentAtByTaskId);
    Object.assign(kinds, answer.taskKindByTaskId);
    Object.assign(ownerEnvironments, answer.ownerEnvironmentIdByTaskId);
    localHomed.push(...(answer.localHomedTaskIds ?? []));
  }
  const marked = answers.every(
    (answer) => answer.localHomedTaskIds !== undefined,
  );
  const ownerMarked = answers.every(
    (answer) => answer.ownerEnvironmentIdByTaskId !== undefined,
  );
  return {
    tasks,
    ...(answers.some((answer) => answer.recentAtByTaskId !== undefined)
      ? { recentAtByTaskId: recentAt }
      : {}),
    ...(answers.some((answer) => answer.taskKindByTaskId !== undefined)
      ? { taskKindByTaskId: kinds }
      : {}),
    ...(ownerMarked ? { ownerEnvironmentIdByTaskId: ownerEnvironments } : {}),
    ...(marked ? { localHomedTaskIds: localHomed } : {}),
  };
}
