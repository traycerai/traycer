import { threadListedUnderBot, threadWritten } from "../chat-authority";
import { compareNewestStarted } from "../chat-rows";
import {
  awaitsParentKind,
  type TaskChatCensus,
  classifiableChat,
  classifyTaskChat,
  isSettledBot,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { archivedBotWasUsed, type TaskChatRow } from "./task-bots-model";

export interface PanelWorker {
  readonly chat: TaskChatRow;
  readonly bot: TaskChatRow;
  readonly root: TaskChatRow;
  readonly parentId: string;
  readonly archived: boolean;
}

export interface WorkerIndex {
  readonly workers: ReadonlyMap<string, PanelWorker>;
  readonly children: ReadonlyMap<string, readonly string[]>;
  readonly liveCount: ReadonlyMap<string, number>;
  readonly byFailureKey: ReadonlyMap<string, PanelWorker>;
  readonly blocks: ReadonlyMap<string, readonly TaskChatRow[]>;
}

function append<T>(map: Map<string, T[]>, id: string, value: T) {
  const list = map.get(id);
  if (list) list.push(value);
  else map.set(id, [value]);
}

function compareWorkers(a: PanelWorker, b: PanelWorker) {
  if (a.archived !== b.archived) return a.archived ? 1 : -1;
  if (!a.archived) return compareNewestStarted(a.chat, b.chat);
  return (
    (b.chat.archivedAt ?? b.chat.updatedAt) -
      (a.chat.archivedAt ?? a.chat.updatedAt) ||
    a.chat.id.localeCompare(b.chat.id)
  );
}

function recordedChats(chats: readonly TaskChatRow[], census: TaskChatCensus) {
  const bots = new Map<string, TaskChatRow>();
  const threads: TaskChatRow[] = [];
  const pending = new Map<string, TaskChatRow[]>();
  for (const chat of chats) {
    const record = classifiableChat(chat);
    switch (classifyTaskChat(record, census)) {
      case "agent":
        if (chat.parentId !== null) append(pending, chat.parentId, chat);
        break;
      case "bot":
        if (
          chat.ownedByViewer &&
          (chat.archivedAt === null
            ? isSettledBot(record, census)
            : !chat.pendingMove && !awaitsParentKind(record))
        )
          bots.set(chat.id, chat);
        break;
      case "thread":
        if (chat.archivedAt === null ? threadWritten(chat) : !chat.pendingMove)
          threads.push(chat);
        break;
    }
  }
  return { bots, threads, pending };
}

function eligibleRoots(
  bots: Map<string, TaskChatRow>,
  threads: readonly TaskChatRow[],
) {
  const withThreads = new Set<string>();
  for (const thread of threads) {
    const bot =
      thread.threadOf === null ? undefined : bots.get(thread.threadOf);
    if (bot && thread.archivedAt !== null && threadListedUnderBot(thread, bot))
      withThreads.add(bot.id);
  }
  for (const bot of bots.values()) {
    if (
      bot.archivedAt !== null &&
      !archivedBotWasUsed(bot) &&
      !withThreads.has(bot.id)
    )
      bots.delete(bot.id);
  }
  const roots = new Map(bots);
  for (const thread of threads) {
    const bot =
      thread.threadOf === null ? undefined : bots.get(thread.threadOf);
    if (
      bot &&
      threadListedUnderBot(thread, bot) &&
      (bot.archivedAt === null || thread.archivedAt !== null)
    )
      roots.set(thread.id, bot);
  }
  return roots;
}

/** Start only at recorded roots. Walking outwards preserves parentage through archives and leaves disconnected cycles out. */
export function indexWorkers(
  chats: readonly TaskChatRow[],
  census: TaskChatCensus,
  previous: WorkerIndex | null,
): WorkerIndex {
  const { bots, threads, pending } = recordedChats(chats, census);
  const roots = eligibleRoots(bots, threads);
  const workers = new Map<string, PanelWorker>();
  const byFailureKey = new Map<string, PanelWorker>();
  const groups = new Map<string, PanelWorker[]>();
  const liveCount = new Map<string, number>();
  const blocks = new Map<string, TaskChatRow[]>();
  const queue = [...bots.values(), ...threads];
  for (const parent of queue) {
    const above = workers.get(parent.id);
    const bot = above?.bot ?? roots.get(parent.id);
    if (!bot) continue;
    for (const chat of pending.get(parent.id) ?? []) {
      if (workers.has(chat.id)) continue;
      const archived = above?.archived === true || chat.archivedAt !== null;
      const worker = {
        chat,
        bot,
        root: above?.root ?? parent,
        parentId: parent.id,
        archived,
      };
      workers.set(chat.id, worker);
      append(groups, parent.id, worker);
      append(blocks, bot.id, chat);
      if (!archived) {
        liveCount.set(parent.id, (liveCount.get(parent.id) ?? 0) + 1);
        if (chat.hostId !== null)
          byFailureKey.set(chatFailureKey(chat.hostId, chat.id), worker);
      }
      queue.push(chat);
    }
  }
  const children = siblingOrder(groups, previous);
  return { workers, children, blocks, byFailureKey, liveCount };
}

function siblingOrder(
  groups: ReadonlyMap<string, PanelWorker[]>,
  previous: WorkerIndex | null,
) {
  // A title or activity edit needs fresh records, but not a new sibling order.
  const children = new Map<string, readonly string[]>();
  for (const [parent, list] of groups) {
    const prior = previous?.children.get(parent);
    if (
      prior?.length === list.length &&
      list.every((worker) => {
        const old = previous?.workers.get(worker.chat.id);
        return old?.parentId === parent && compareWorkers(old, worker) === 0;
      })
    ) {
      children.set(parent, prior);
    } else {
      children.set(
        parent,
        list.sort(compareWorkers).map((worker) => worker.chat.id),
      );
    }
  }
  return children;
}

export type WorkerPriority = "failed" | "asking";
export interface WorkerOrder {
  readonly base: WorkerIndex["children"];
  readonly own: ReadonlyMap<string, WorkerPriority>;
  readonly priority: ReadonlyMap<string, WorkerPriority>;
  readonly changed: ReadonlyMap<string, readonly string[]>;
}

// A worker carries the highest urgency in its branch even while expanded.
// Only its own state contributes to the counts on its ancestors.
function branchPriorities(
  index: WorkerIndex,
  own: ReadonlyMap<string, WorkerPriority>,
) {
  const priority = new Map<string, WorkerPriority>();
  for (const [id, state] of own) {
    let worker = index.workers.get(id);
    while (worker) {
      const known = priority.get(worker.chat.id);
      if (known === "failed" || known === state) break;
      priority.set(worker.chat.id, state);
      worker = index.workers.get(worker.parentId);
    }
  }
  return priority;
}

function urgentParents(
  index: WorkerIndex,
  priority: ReadonlyMap<string, WorkerPriority>,
  previous: WorkerOrder | null,
) {
  const dirty = new Set<string>();
  const urgent = new Set<string>();
  for (const [id, state] of priority) {
    const worker = index.workers.get(id);
    if (!worker) continue;
    urgent.add(worker.parentId);
    if (previous?.priority.get(id) !== state) dirty.add(worker.parentId);
  }
  if (previous) {
    for (const id of previous.priority.keys()) {
      if (priority.has(id)) continue;
      const worker = index.workers.get(id);
      if (worker) dirty.add(worker.parentId);
    }
  }
  return { dirty, urgent };
}

/** Only parents with urgent workers differ from the structural order. */
export function orderWorkers(
  index: WorkerIndex,
  failures: ReadonlyMap<string, boolean>,
  needs: ReadonlyMap<string, unknown>,
  previous: WorkerOrder | null,
): WorkerOrder {
  const own = workerPriorities(index, failures, needs);
  if (
    previous?.base === index.children &&
    own.size === previous.own.size &&
    Array.from(own).every(([id, state]) => previous.own.get(id) === state)
  )
    return previous;
  const priority = branchPriorities(index, own);
  const { dirty, urgent } = urgentParents(index, priority, previous);
  const base = index.children;
  const changed = new Map<string, readonly string[]>();
  const ranks = { failed: 0, asking: 1, normal: 2 };
  const rank = (id: string) => ranks[priority.get(id) ?? "normal"];
  for (const id of urgent) {
    const list = base.get(id);
    if (!list) continue;
    const prior = previous?.changed.get(id);
    if (prior && previous?.base.get(id) === list && !dirty.has(id))
      changed.set(id, prior);
    else
      changed.set(
        id,
        list.toSorted((a, b) => rank(a) - rank(b)),
      );
  }
  return { base, own, priority, changed };
}

export interface WorkerCounts {
  failed: number;
  asking: number;
  working: number;
}

type Urgency = WorkerPriority | "working";
export interface WorkerSummary {
  readonly states: ReadonlyMap<string, Urgency>;
  readonly counts: ReadonlyMap<string, WorkerCounts>;
}

/** Workers are indexed parents first, so a deep chain can be counted in one reverse pass. */
function initialCounts(
  index: WorkerIndex,
  states: ReadonlyMap<string, Urgency>,
) {
  const counts = new Map<string, WorkerCounts>();
  if (!states.size) return counts;
  for (const { chat, parentId } of Array.from(
    index.workers.values(),
  ).reverse()) {
    const own = states.get(chat.id);
    const nested = counts.get(chat.id);
    if (!own && !nested) continue;
    const count = counts.get(parentId) ?? { failed: 0, asking: 0, working: 0 };
    if (own) count[own]++;
    if (nested) {
      count.failed += nested.failed;
      count.asking += nested.asking;
      count.working += nested.working;
    }
    counts.set(parentId, count);
  }
  return counts;
}

/** Carry only changes up to their root. Most recorded workers are idle. */
export function workerSummary(
  index: WorkerIndex,
  order: WorkerOrder,
  turn: ReadonlySet<string>,
  previous: WorkerSummary | null,
): WorkerSummary {
  const states = new Map<string, Urgency>(order.own);
  for (const id of turn) {
    if (!states.has(id) && index.workers.get(id)?.archived === false)
      states.set(id, "working");
  }
  if (!previous) return { states, counts: initialCounts(index, states) };
  const counts = new Map(previous.counts);
  for (const id of new Set([...states.keys(), ...previous.states.keys()])) {
    const before = previous.states.get(id);
    const after = states.get(id);
    if (before === after) continue;
    let worker = index.workers.get(id);
    while (worker) {
      const count = {
        ...(counts.get(worker.parentId) ?? {
          failed: 0,
          asking: 0,
          working: 0,
        }),
      };
      if (before) count[before]--;
      if (after) count[after]++;
      if (!count.failed && !count.asking && !count.working)
        counts.delete(worker.parentId);
      else counts.set(worker.parentId, count);
      worker = index.workers.get(worker.parentId);
    }
  }
  return { states, counts };
}

function workerPriorities(
  index: WorkerIndex,
  failures: ReadonlyMap<string, boolean>,
  needs: ReadonlyMap<string, unknown>,
) {
  const priority = new Map<string, WorkerPriority>();
  for (const id of needs.keys()) {
    if (index.workers.get(id)?.archived === false) priority.set(id, "asking");
  }
  for (const [key, failed] of failures) {
    if (!failed) continue;
    const worker = index.byFailureKey.get(key);
    if (worker) priority.set(worker.chat.id, "failed");
  }
  return priority;
}
