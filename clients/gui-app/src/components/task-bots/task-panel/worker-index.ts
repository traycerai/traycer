import { threadListedUnderBot, threadWritten } from "../chat-authority";
import { compareNewestStarted } from "../chat-rows";
import {
  awaitsParentKind,
  censusOf,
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
  readonly children: ReadonlyMap<string, readonly PanelWorker[]>;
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

function recordedChats(
  chats: readonly TaskChatRow[],
  uncheckedChatIds: readonly string[],
) {
  const census = censusOf({
    chatIds: chats.map((chat) => chat.id),
    uncheckedChatIds,
  });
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
          isSettledBot(record, census) &&
          (chat.archivedAt === null || !awaitsParentKind(record))
        )
          bots.set(chat.id, chat);
        break;
      case "thread":
        if (
          !chat.pendingMove &&
          (chat.archivedAt !== null || threadWritten(chat))
        )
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
  uncheckedChatIds: readonly string[],
): WorkerIndex {
  const { bots, threads, pending } = recordedChats(chats, uncheckedChatIds);
  const roots = eligibleRoots(bots, threads);
  const workers = new Map<string, PanelWorker>();
  const byFailureKey = new Map<string, PanelWorker>();
  const children = new Map<string, PanelWorker[]>();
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
      append(children, parent.id, worker);
      append(blocks, bot.id, chat);
      if (!archived) {
        liveCount.set(parent.id, (liveCount.get(parent.id) ?? 0) + 1);
        if (chat.hostId !== null)
          byFailureKey.set(chatFailureKey(chat.hostId, chat.id), worker);
      }
      queue.push(chat);
    }
  }
  for (const list of children.values()) list.sort(compareWorkers);
  return { workers, children, blocks, byFailureKey, liveCount };
}

export type WorkerPriority = "failed" | "asking";
export interface WorkerOrder {
  readonly priority: ReadonlyMap<string, WorkerPriority>;
  readonly changed: ReadonlyMap<string, readonly PanelWorker[]>;
}

/** Only parents with urgent workers differ from the structural order. */
export function orderWorkers(
  index: WorkerIndex,
  failures: ReadonlyMap<string, boolean>,
  needs: ReadonlyMap<string, unknown>,
  previous: WorkerOrder | null,
): WorkerOrder {
  const priority = workerPriorities(index, failures, needs);
  const changed = new Map(previous?.changed);
  const dirty = new Set<string>();
  for (const id of new Set([
    ...priority.keys(),
    ...(previous?.priority.keys() ?? []),
  ])) {
    if (priority.get(id) === previous?.priority.get(id)) continue;
    const worker = index.workers.get(id);
    if (worker) dirty.add(worker.parentId);
  }
  if (previous && !dirty.size) return previous;
  const ranks = { failed: 0, asking: 1, normal: 2 };
  const rank = (worker: PanelWorker) =>
    ranks[priority.get(worker.chat.id) ?? "normal"];
  for (const id of dirty) {
    const list = index.children.get(id) ?? [];
    changed.set(
      id,
      list.toSorted((a, b) => rank(a) - rank(b)),
    );
  }
  return { priority, changed };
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
  const states = new Map<string, Urgency>(order.priority);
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
