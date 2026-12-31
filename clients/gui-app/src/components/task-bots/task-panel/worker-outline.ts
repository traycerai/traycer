import type { ThreadLine } from "./thread-display-rows";
import type { PanelWorker, WorkerIndex, WorkerOrder } from "./worker-index";

export const WORKER_STEP = 50;
export interface WorkerPage {
  readonly open: boolean;
  readonly limit: number;
  readonly extra: string | null;
}
export type WorkerPages = ReadonlyMap<string, WorkerPage>;
export interface WorkerProjection {
  readonly index: WorkerIndex;
  readonly order: WorkerOrder;
  readonly pages: WorkerPages;
  readonly held: ReadonlyMap<string, PanelWorker>;
  readonly showArchived: boolean;
}

export function heldWorkers(
  index: WorkerIndex,
  front: PanelWorker | undefined,
  showArchived: boolean,
) {
  const held = new Map<string, PanelWorker>();
  let worker = front;
  if (worker?.archived && !showArchived) return held;
  while (worker) {
    held.set(worker.parentId, worker);
    worker = index.workers.get(worker.parentId);
  }
  return held;
}

export interface WorkerFold {
  readonly botId: string;
  readonly id: string;
  readonly held: boolean;
  readonly open: boolean;
  readonly first: string;
  readonly initial: boolean;
}

export type ThreadEntry<T> =
  | { kind: "thread"; depth: number; id: string | null; thread: T }
  | { kind: "divider"; depth: 1 };
type Entry<T> =
  | ThreadEntry<T>
  | { kind: "worker"; worker: PanelWorker; depth: number }
  | {
      kind: "more";
      parentId: string;
      count: number;
      page: WorkerPage;
      depth: number;
      added: () => readonly string[];
    };
export type OutlineLine<T> = Entry<T> & ThreadLine;

function branch<T>(
  input: WorkerProjection,
  id: string,
  depth: number,
  group: { botId: string; folds: Map<string, WorkerFold> },
): Entry<T>[] {
  const { botId, folds } = group;
  const { index, order, pages, held, showArchived } = input;
  const ordered = order.changed.get(id) ?? index.children.get(id);
  if (!ordered) return [];
  const total = showArchived ? ordered.length : (index.liveCount.get(id) ?? 0);
  if (!total) return [];
  const initial = id === botId && total <= WORKER_STEP;
  const stored = pages.get(id) ?? {
    open: initial,
    limit: WORKER_STEP,
    extra: null,
  };
  const extra = held.get(id)?.chat.id;
  const open = stored.open || extra !== undefined;
  folds.set(id, {
    botId,
    id,
    initial,
    held: extra !== undefined,
    open,
    first: ordered[0],
  });
  if (!open) return [];
  const { listed, bonus } = pageOf(ordered, total, stored, extra);
  const lines: Entry<T>[] = [];
  for (const workerId of listed) {
    const worker = index.workers.get(workerId);
    if (worker) lines.push({ kind: "worker", depth, worker });
  }
  const count = Math.min(total - listed.length, WORKER_STEP);
  if (count > 0) {
    const page = {
      open: stored.open,
      limit: stored.limit + count,
      extra: bonus,
    };
    const added = () =>
      ordered
        .slice(stored.limit, Math.min(total, page.limit + 1))
        .filter((w) => w !== extra && w !== listed[stored.limit])
        .slice(0, count);
    lines.push({ kind: "more", depth, parentId: id, count, page, added });
  }
  return lines;
}

/** Merge each run of preordered threads with its parent's direct workers before deciding which rails continue. */
export function workerOutline<T>(
  botId: string,
  threads: readonly ThreadEntry<T>[],
  input: WorkerProjection,
) {
  const folds = new Map<string, WorkerFold>();
  const lines: OutlineLine<T>[] = [];
  const stack: {
    entry: Entry<T>;
    rails: readonly number[];
    first: boolean;
    last: boolean;
  }[] = [];
  const children = new Map<ThreadEntry<T>, ThreadEntry<T>[]>();
  const levels: ThreadEntry<T>[][] = [[]];
  for (const thread of threads) {
    levels[thread.depth - 1].push(thread);
    if (thread.kind === "divider") continue;
    const below: ThreadEntry<T>[] = [];
    children.set(thread, below);
    levels[thread.depth] = below;
  }
  function descend(
    id: string | null,
    depth: number,
    rails: readonly number[],
    nested: readonly ThreadEntry<T>[],
  ) {
    const siblings: Entry<T>[] = [...nested];
    if (id !== null)
      siblings.push(...branch<T>(input, id, depth, { botId, folds }));
    for (let i = siblings.length - 1; i >= 0; i--)
      stack.push({
        entry: siblings[i],
        rails,
        first: i === 0,
        last: i === siblings.length - 1,
      });
  }
  descend(botId, 1, [], levels[0]);
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { entry, rails, first, last } = item;
    lines.push({
      ...entry,
      startsAtParent: first,
      rails: entry.kind === "divider" ? [1] : rails,
    });
    if (entry.kind === "thread" || entry.kind === "worker") {
      descend(
        entry.kind === "thread" ? entry.id : entry.worker.chat.id,
        entry.depth + 1,
        last ? rails : [...rails, entry.depth],
        entry.kind === "thread" ? (children.get(entry) ?? []) : [],
      );
    }
  }
  return { folds, lines };
}

function pageOf(
  ordered: readonly string[],
  total: number,
  stored: WorkerPage,
  extra: string | undefined,
) {
  const listed = ordered.slice(0, Math.min(stored.limit, total));
  // A held worker outside the page is free. Keep that extra place if the
  // next page reaches it, for as long as it is the held worker.
  const outside = extra !== undefined && !listed.includes(extra);
  const bonus = extra !== undefined && (outside || stored.extra === extra);
  if (extra && bonus) {
    if (outside) listed.push(extra);
    else if (listed.length < total) listed.push(ordered[listed.length]);
  }
  return { listed, bonus: bonus ? extra : null };
}
