import type { QueryClient } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { removeDeletedEpicsFromCloudTasksResponse } from "@/lib/cloud-epic-tasks-query/response-patches";

interface HistoryDeletes {
  sequence: number;
  readonly byUser: Map<
    string,
    { sequence: number; tasks: Map<string, number> }
  >;
}

const deletesByClient = new WeakMap<QueryClient, HistoryDeletes>();
const pageReadSequence = new WeakMap<
  ListTasksResponse,
  { client: QueryClient; sequence: number }
>();

function deletesFor(client: QueryClient): HistoryDeletes {
  let deletes = deletesByClient.get(client);
  if (deletes === undefined) {
    deletes = { sequence: 0, byUser: new Map() };
    deletesByClient.set(client, deletes);
  }
  return deletes;
}

export function historyReadSequence(client: QueryClient): number {
  return deletesFor(client).sequence;
}

export function recordAmbiguousHistoryDelete(
  client: QueryClient,
  userId: string,
  taskId: string,
): void {
  const deletes = deletesFor(client);
  deletes.sequence += 1;
  let user = deletes.byUser.get(userId);
  if (user === undefined) {
    user = { sequence: 0, tasks: new Map() };
    deletes.byUser.set(userId, user);
  }
  user.sequence = deletes.sequence;
  user.tasks.set(taskId, deletes.sequence);
}

export function admitHistoryRead(
  client: QueryClient,
  userId: string,
  sequence: number,
  page: ListTasksResponse,
): ListTasksResponse {
  const deleteTimes = deletesFor(client).byUser.get(userId)?.tasks;
  const deleted = new Set<string>();
  if (deleteTimes !== undefined) {
    for (const task of page.tasks) {
      const taskId = task.epic?.light?.id;
      if (taskId !== undefined && (deleteTimes.get(taskId) ?? 0) > sequence) {
        deleted.add(taskId);
      }
    }
  }
  if (deleted.size === 0) {
    pageReadSequence.set(page, { client, sequence });
    return page;
  }
  // A sibling's same-id local task is independent. The scoped permanent
  // ledger already removes local rows from the computer that lost the task.
  const cloudRows = page.tasks.filter((task) => task.home !== "local");
  const cloudPage = removeDeletedEpicsFromCloudTasksResponse(
    { ...page, tasks: cloudRows },
    deleted,
    userId,
  );
  const keptCloudRows = new Set(cloudPage.tasks);
  const tasks = page.tasks.filter(
    (task) => task.home === "local" || keptCloudRows.has(task),
  );
  const admitted =
    tasks.length === page.tasks.length
      ? page
      : { ...page, tasks, facets: cloudPage.facets };
  pageReadSequence.set(admitted, { client, sequence });
  return admitted;
}

export function admitHistoryWrite(
  userId: string,
  page: ListTasksResponse,
): ListTasksResponse {
  const read = pageReadSequence.get(page);
  return read === undefined
    ? page
    : admitHistoryRead(read.client, userId, read.sequence, page);
}

export function historyReadCrossedDelete(
  userId: string,
  page: ListTasksResponse,
): boolean {
  const read = pageReadSequence.get(page);
  if (read === undefined) return false;
  const user = deletesFor(read.client).byUser.get(userId);
  return user !== undefined && user.sequence > read.sequence;
}
