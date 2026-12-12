import type { QueryClient } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";

interface HistoryDeletes {
  sequence: number;
  readonly byUser: Map<string, number>;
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
): void {
  const deletes = deletesFor(client);
  deletes.sequence += 1;
  deletes.byUser.set(userId, deletes.sequence);
}

export function trackHistoryRead(
  client: QueryClient,
  sequence: number,
  page: ListTasksResponse,
): ListTasksResponse {
  pageReadSequence.set(page, { client, sequence });
  return page;
}

export function historyReadCrossedDelete(
  userId: string,
  page: ListTasksResponse,
): boolean {
  const read = pageReadSequence.get(page);
  if (read === undefined) return false;
  const sequence = deletesFor(read.client).byUser.get(userId);
  return sequence !== undefined && sequence > read.sequence;
}
