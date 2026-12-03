import type { Query, QueryCache } from "@tanstack/react-query";
import {
  getTaskContextsResponseSchema,
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const TASK_CONTEXTS_METHOD = "epic.getTaskContexts";

/**
 * One host's word on one task, for one account, each part with when the host
 * gave it (`dataUpdatedAt` of the answer that carried it).
 */
export interface HostTaskRead {
  /** The task's row as the host last found it. */
  readonly row: { readonly at: number; readonly task: ListTaskLight } | null;
  /** Whether the host keeps it only on itself, as the host last said. */
  readonly home: { readonly at: number; readonly local: boolean } | null;
}

/** One host's word on each task, by task id. */
export type HostTaskReads = Readonly<Record<string, HostTaskRead>>;

export const NO_HOST_TASK_READS: HostTaskReads = {};

export function hostTaskReadOf(
  reads: HostTaskReads,
  taskId: string,
): HostTaskRead | undefined {
  return Object.hasOwn(reads, taskId) ? reads[taskId] : undefined;
}

/**
 * Each part of `held` replaced by `next`'s only where `next`'s is newer, so
 * an older answer never replaces a newer one, whichever arrives last; `held`
 * itself when nothing in `next` is newer.
 */
export function newerHostTaskRead(
  held: HostTaskRead | undefined,
  next: HostTaskRead,
): HostTaskRead {
  if (held === undefined) return next;
  const row =
    next.row !== null && (held.row === null || next.row.at > held.row.at)
      ? next.row
      : held.row;
  const home =
    next.home !== null && (held.home === null || next.home.at > held.home.at)
      ? next.home
      : held.home;
  return row === held.row && home === held.home ? held : { row, home };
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

/** Whether `queryKey` is a task-contexts read on `hostId`'s own scope. */
export function isHostTaskContextsKey(
  queryKey: unknown,
  hostId: string,
): boolean {
  if (!Array.isArray(queryKey)) return false;
  const key: readonly unknown[] = queryKey;
  return hostQueryKeys
    .methodScope(hostId, TASK_CONTEXTS_METHOD)
    .every((part, index) => key[index] === part);
}

/**
 * The cached task-contexts answers of `hostId` for `userId`: entries under
 * the host's own scope (never a client's, which a host with no client does
 * not have), keyed last by the account, with data.
 */
function answersInCache(
  cache: QueryCache,
  hostId: string,
  userId: string,
): readonly Query[] {
  return cache
    .findAll({
      queryKey: hostQueryKeys.methodScope(hostId, TASK_CONTEXTS_METHOD),
    })
    .filter(
      (query) =>
        query.queryKey.at(-1) === userId && query.state.data !== undefined,
    );
}

/** Changes whenever what {@link hostTaskReadsFromCache} reads does. */
export function hostTaskReadsCacheKey(
  cache: QueryCache,
  hostId: string | null,
  userId: string | null,
): string {
  if (hostId === null || userId === null) return "";
  return JSON.stringify([
    hostId,
    userId,
    ...answersInCache(cache, hostId, userId).map((query) => [
      query.queryHash,
      query.state.dataUpdatedAt,
    ]),
  ]);
}

/**
 * The newest word `hostId` gave `userId` on each task, across every answer
 * the query cache still holds, the mounted read's included: a batch that
 * answered later wins over one that answered earlier, whichever is mounted.
 */
export function hostTaskReadsFromCache(
  cache: QueryCache,
  hostId: string | null,
  userId: string | null,
): HostTaskReads {
  if (hostId === null || userId === null) return NO_HOST_TASK_READS;
  const reads: Record<string, HostTaskRead> = {};
  for (const query of answersInCache(cache, hostId, userId)) {
    const parsed = getTaskContextsResponseSchema.safeParse(query.state.data);
    if (!parsed.success) continue;
    const at = query.state.dataUpdatedAt;
    const rows = foundTaskContextRows(parsed.data);
    const homes = taskContextHomeAnswers(
      parsed.data.tasks,
      parsed.data.localHomedTaskIds,
    );
    const taskIds = new Set([...rows.keys(), ...(homes?.keys() ?? [])]);
    for (const taskId of taskIds) {
      const task = rows.get(taskId);
      const local = homes?.get(taskId);
      reads[taskId] = newerHostTaskRead(hostTaskReadOf(reads, taskId), {
        row: task === undefined ? null : { at, task },
        home: local === undefined ? null : { at, local },
      });
    }
  }
  return reads;
}
