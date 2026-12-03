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
 * One host's whole word on one task, for one account: what the last answer
 * this window received about the task said. A later answer replaces all of
 * it, row and home together.
 */
export interface HostTaskRead {
  /** When this window received the answer: a later one has a larger number. */
  readonly seq: number;
  /**
   * The task's row, when that answer found it; `null` when it named the task
   * but would not or could not give its row (denied, not found).
   */
  readonly row: ListTaskLight | null;
  /** Whether the host keeps it only on itself; `null` from an answer with no home marker. */
  readonly local: boolean | null;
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

/** The later-received of two words on a task. */
export function laterHostTaskRead(
  held: HostTaskRead | undefined,
  next: HostTaskRead | undefined,
): HostTaskRead | undefined {
  if (held === undefined) return next;
  if (next === undefined) return held;
  return next.seq > held.seq ? next : held;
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

// Receipt order, one counter for the window: never the answers' wall-clock
// stamps, which can tie within a millisecond or run backwards.
const answerSeqs = new WeakMap<
  Query,
  { readonly count: number; readonly seq: number }
>();
let lastAnswerSeq = 0;
const sequencedCaches = new WeakSet<QueryCache>();

/** `query`'s current answer's place in receipt order, numbering it on first sight. */
function answerSeqOf(query: Query): number {
  const held = answerSeqs.get(query);
  if (held?.count === query.state.dataUpdateCount) return held.seq;
  lastAnswerSeq += 1;
  answerSeqs.set(query, {
    count: query.state.dataUpdateCount,
    seq: lastAnswerSeq,
  });
  return lastAnswerSeq;
}

/**
 * Numbers every task-contexts answer `cache` receives, as it receives it, so
 * receipt order holds even for answers no reader looked at in between. One
 * listener per cache; an answer that arrived before it is numbered when
 * first read.
 */
export function sequenceTaskContextAnswers(cache: QueryCache): void {
  if (sequencedCaches.has(cache)) return;
  sequencedCaches.add(cache);
  cache.subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const queryKey: unknown = event.query.queryKey;
    if (
      !Array.isArray(queryKey) ||
      !hostQueryKeys.matchesMethodOnAnyHost(queryKey, TASK_CONTEXTS_METHOD)
    ) {
      return;
    }
    const query = cache.get(event.query.queryHash);
    if (query !== undefined) answerSeqOf(query);
  });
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
      answerSeqOf(query),
    ]),
  ]);
}

/**
 * The word `hostId` last gave `userId` on each task, across every answer the
 * query cache still holds, the mounted read's included: the answer received
 * last wins, whichever batch is mounted. An answer speaks for each id in its
 * `tasks` (found or not); an id it left out (undecided) it says nothing of.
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
    const seq = answerSeqOf(query);
    const rows = foundTaskContextRows(parsed.data);
    const homes = taskContextHomeAnswers(
      parsed.data.tasks,
      parsed.data.localHomedTaskIds,
    );
    for (const taskId of Object.keys(parsed.data.tasks)) {
      const read = laterHostTaskRead(hostTaskReadOf(reads, taskId), {
        seq,
        row: rows.get(taskId) ?? null,
        local: homes?.get(taskId) ?? null,
      });
      if (read !== undefined) reads[taskId] = read;
    }
  }
  return reads;
}
