import type { EpicAgentActivity } from "@/lib/agent-activity";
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
  /** Structural archive boundary. A qualifying worker below it still draws live. */
  readonly archived: boolean;
}

export interface WorkerIndex {
  readonly workers: ReadonlyMap<string, PanelWorker>;
  readonly children: ReadonlyMap<string, readonly string[]>;
  readonly slots: ReadonlyMap<string, number>;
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

function archivedRoot(parent: TaskChatRow, bot: TaskChatRow) {
  return parent.archivedAt !== null || bot.archivedAt !== null;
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
      const archived =
        chat.archivedAt !== null ||
        (above ? above.archived : archivedRoot(parent, bot));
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
      if (!archived)
        liveCount.set(parent.id, (liveCount.get(parent.id) ?? 0) + 1);
      if (chat.archivedAt === null && chat.hostId !== null)
        byFailureKey.set(chatFailureKey(chat.hostId, chat.id), worker);
      queue.push(chat);
    }
  }
  const children = siblingOrder(groups, previous);
  const slots = new Map(
    Array.from(children.keys(), (id, i) => [id, i] as const),
  );
  return { workers, children, blocks, byFailureKey, liveCount, slots };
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
        return (
          old?.parentId === parent &&
          compareWorkers(old, worker) === 0 &&
          old.chat.createdAt === worker.chat.createdAt
        );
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

type Urgency = "failed" | "asking" | "working";
export interface WorkerCounts {
  failed: number;
  asking: number;
  working: number;
}

interface Branch {
  counts: WorkerCounts | undefined;
  ordered: readonly string[] | undefined;
  listed: number;
}

// The same index can serve multiple panels. Copy only the path to a changed
// branch, even when an unrelated deep chain has counts at every row.
interface BranchPage {
  readonly pages?: readonly (BranchPage | undefined)[];
  readonly entries?: readonly (Branch | undefined)[];
}

function readBranch(
  page: BranchPage | undefined,
  slot: number,
): Branch | undefined {
  while (slot >= 32 && page) {
    page = page.pages?.[slot % 32];
    slot = Math.floor(slot / 32);
  }
  return page?.entries?.[slot];
}

function writeBranch(
  page: BranchPage,
  slot: number,
  value: Branch,
): BranchPage {
  if (slot < 32) {
    const entries = page.entries?.slice() ?? [];
    entries[slot] = value;
    return { ...page, entries };
  }
  const pages = page.pages?.slice() ?? [];
  const i = slot % 32;
  pages[i] = writeBranch(pages[i] ?? {}, Math.floor(slot / 32), value);
  return { ...page, pages };
}

export interface WorkerOrder {
  readonly index: WorkerIndex;
  readonly states: ReadonlyMap<string, Urgency>;
  readonly branches: BranchPage;
  readonly keptRoots: ReadonlySet<string>;
  readonly dirtyBots: ReadonlySet<string>;
}

function branchAt(order: WorkerOrder, id: string) {
  const slot = order.index.slots.get(id);
  return slot === undefined ? undefined : readBranch(order.branches, slot);
}

export function workerCounts(order: WorkerOrder, id: string) {
  return branchAt(order, id)?.counts;
}

export function workerChildren(
  order: WorkerOrder,
  id: string,
  showArchived: boolean,
) {
  const branch = branchAt(order, id);
  const ids = branch?.ordered ?? order.index.children.get(id);
  if (!ids) return null;
  const total = showArchived
    ? ids.length
    : (branch?.listed ?? order.index.liveCount.get(id) ?? 0);
  return { ids, total };
}

export function workerListed(order: WorkerOrder, worker: PanelWorker) {
  return (
    !worker.archived ||
    order.states.has(worker.chat.id) ||
    !!workerCounts(order, worker.chat.id)
  );
}

function ownState(
  worker: PanelWorker,
  signals: WorkerSignals,
): Urgency | undefined {
  const { chat } = worker;
  if (chat.archivedAt !== null) return undefined;
  if (
    chat.hostId !== null &&
    signals.failures.get(chatFailureKey(chat.hostId, chat.id))
  )
    return "failed";
  if (signals.needs.has(chat.id)) return "asking";
  if (
    signals.activity.turn.has(chat.id) ||
    signals.activity.working.has(chat.id)
  )
    return "working";
  return undefined;
}

interface WorkerSignals {
  readonly needs: ReadonlyMap<string, unknown>;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly activity: EpicAgentActivity;
}

function workerStates(index: WorkerIndex, signals: WorkerSignals) {
  const ids = new Set([
    ...signals.activity.working,
    ...signals.activity.turn,
    ...signals.needs.keys(),
  ]);
  for (const [key, failed] of signals.failures) {
    const worker = failed && index.byFailureKey.get(key);
    if (worker) ids.add(worker.chat.id);
  }
  const states = new Map<string, Urgency>();
  for (const id of ids) {
    const worker = index.workers.get(id);
    const state = worker && ownState(worker, signals);
    if (state) states.set(id, state);
  }
  return states;
}

function rank(own: Urgency | undefined, counts: WorkerCounts | undefined) {
  if (own === "failed" || counts?.failed) return 0;
  if (own === "asking" || counts?.asking) return 1;
  return 2;
}

function emptyCounts(): WorkerCounts {
  return { failed: 0, asking: 0, working: 0 };
}

// Count a worker once, at its own priority. Descendant priority only affects order.
function changedCounts(
  index: WorkerIndex,
  states: ReadonlyMap<string, Urgency>,
  before: WorkerOrder | null,
) {
  const counts = new Map<string, WorkerCounts>();
  const touched = new Set<string>();
  if (!before) {
    if (states.size) {
      for (const [id, worker] of Array.from(index.workers).reverse()) {
        const own = states.get(id);
        const nested = counts.get(id);
        if (!own && !nested) continue;
        touched.add(id);
        const parent = counts.get(worker.parentId) ?? emptyCounts();
        if (own) parent[own]++;
        if (nested) {
          parent.failed += nested.failed;
          parent.asking += nested.asking;
          parent.working += nested.working;
        }
        counts.set(worker.parentId, parent);
      }
    }
    return { counts, touched };
  }
  for (const id of new Set([...states.keys(), ...before.states.keys()])) {
    const prior = before.states.get(id);
    const next = states.get(id);
    if (prior === next) continue;
    let worker = index.workers.get(id);
    while (worker) {
      touched.add(worker.chat.id);
      const parent = worker.parentId;
      const count = counts.get(parent) ?? {
        ...(workerCounts(before, parent) ?? emptyCounts()),
      };
      if (prior) count[prior]--;
      if (next) count[next]++;
      counts.set(parent, count);
      worker = index.workers.get(parent);
    }
  }
  return { counts, touched };
}

function nonempty(counts: WorkerCounts | undefined) {
  return counts && (counts.failed || counts.asking || counts.working)
    ? counts
    : undefined;
}

function siblingGroup(
  worker: PanelWorker,
  state: Urgency | undefined,
  nested: WorkerCounts | undefined,
) {
  return worker.archived && !state && !nested ? 3 : rank(state, nested);
}

function sortBranch(
  index: WorkerIndex,
  id: string,
  group: (worker: PanelWorker) => number,
) {
  const siblings = index.children.get(id) ?? [];
  const rows: { chat: TaskChatRow; category: number }[] = [];
  let listed = 0;
  for (const key of siblings) {
    const worker = index.workers.get(key);
    if (!worker) continue;
    const category = group(worker);
    if (category < 3) listed++;
    rows.push({ chat: worker.chat, category });
  }
  const ordered = rows
    .sort(
      (a, b) =>
        a.category - b.category ||
        (a.category === 3 ? 0 : compareNewestStarted(a.chat, b.chat)),
    )
    .map((row) => row.chat.id);
  return { ordered, listed };
}

function orderBranch(
  index: WorkerIndex,
  id: string,
  group: (worker: PanelWorker) => number,
  previous: WorkerOrder | null,
) {
  const siblings = index.children.get(id);
  if (previous && siblings && previous.index.children.get(id) === siblings) {
    const old = branchAt(previous, id);
    if (
      old?.ordered &&
      siblings.every((key) => {
        const worker = index.workers.get(key);
        return (
          worker &&
          group(worker) ===
            siblingGroup(
              worker,
              previous.states.get(key),
              workerCounts(previous, key),
            )
        );
      })
    )
      return { ordered: old.ordered, listed: old.listed };
  }
  return sortBranch(index, id, group);
}

function affectedBranches(
  index: WorkerIndex,
  states: ReadonlyMap<string, Urgency>,
  changes: {
    touched: ReadonlySet<string>;
    group: (worker: PanelWorker) => number;
  },
  before: WorkerOrder | null,
) {
  const { touched, group } = changes;
  const dirtyBots = new Set<string>();
  const dirtyParents = new Set<string>();
  for (const id of touched) {
    const worker = index.workers.get(id);
    if (!worker) continue;
    const prior = before?.states.get(id);
    const priorGroup = siblingGroup(
      worker,
      prior,
      before ? workerCounts(before, id) : undefined,
    );
    if (priorGroup !== group(worker)) {
      dirtyParents.add(worker.parentId);
      dirtyBots.add(worker.bot.id);
    } else if (worker.archived && (prior !== undefined) !== states.has(id))
      dirtyBots.add(worker.bot.id);
  }
  return { dirtyBots, dirtyParents };
}

// A thread owns the disclosure. Keep its removed bot in the section without
// giving that bot a second count or an empty disclosure.
function keptRoots(
  index: WorkerIndex,
  states: ReadonlyMap<string, Urgency>,
  previous: WorkerOrder | null,
) {
  const kept = new Set<string>();
  for (const id of states.keys()) {
    const worker = index.workers.get(id);
    if (!worker) continue;
    if (worker.root.archivedAt !== null) kept.add(worker.root.id);
    if (worker.bot.archivedAt !== null) kept.add(worker.bot.id);
  }
  const prior = previous?.keptRoots;
  return prior &&
    kept.size === prior.size &&
    [...kept].every((id) => prior.has(id))
    ? prior
    : kept;
}

export function orderWorkers(
  index: WorkerIndex,
  signals: WorkerSignals,
  previous: WorkerOrder | null,
): WorkerOrder {
  const before = previous?.index === index ? previous : null;
  const states = workerStates(index, signals);
  const { counts, touched } = changedCounts(index, states, before);
  if (before && !touched.size) return before;
  const nested = (id: string) => {
    if (counts.has(id)) return nonempty(counts.get(id));
    return before ? workerCounts(before, id) : undefined;
  };
  const group = (worker: PanelWorker) =>
    siblingGroup(worker, states.get(worker.chat.id), nested(worker.chat.id));
  const { dirtyBots, dirtyParents } = affectedBranches(
    index,
    states,
    { touched, group },
    before,
  );
  if (!before && previous) {
    for (const [id, state] of previous.states) {
      const current = index.workers.get(id);
      if (current && state !== states.get(id)) dirtyBots.add(current.bot.id);
    }
  }
  const branches = updateBranches(
    index,
    { counts, dirtyParents, group },
    before,
    previous,
  );
  return {
    index,
    states,
    branches,
    dirtyBots,
    keptRoots: keptRoots(index, states, previous),
  };
}

function updateBranches(
  index: WorkerIndex,
  changes: {
    counts: ReadonlyMap<string, WorkerCounts>;
    dirtyParents: ReadonlySet<string>;
    group: (worker: PanelWorker) => number;
  },
  before: WorkerOrder | null,
  previous: WorkerOrder | null,
) {
  const { counts, dirtyParents, group } = changes;
  let branches: BranchPage = before?.branches ?? {};
  for (const [id, count] of counts) {
    const slot = index.slots.get(id);
    if (slot === undefined) continue;
    const old = before && readBranch(before.branches, slot);
    const sorted = dirtyParents.has(id)
      ? orderBranch(index, id, group, previous)
      : {
          ordered: old?.ordered,
          listed: old?.listed ?? index.liveCount.get(id) ?? 0,
        };
    branches = writeBranch(branches, slot, {
      counts: nonempty(count),
      ...sorted,
    });
  }
  return branches;
}
