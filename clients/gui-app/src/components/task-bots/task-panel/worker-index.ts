import { weakMapMemoize } from "reselect";
import {
  readBranch,
  writeBranch,
  type WorkerCounts,
  type BranchPage,
} from "./worker-branches";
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
import {
  inBotsOrdering,
  type BotsOrdering,
  type OrderingKeys,
} from "@/lib/bots-in-tasks/bots-ordering";
import { displayTitle } from "@/lib/display-title";
import type { SortMode } from "@/lib/epic-sort";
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
  const slots = branchSlots(children.keys(), blocks.keys(), bots);
  return { workers, children, blocks, byFailureKey, liveCount, slots };
}

function branchSlots(
  parents: Iterable<string>,
  botIds: Iterable<string>,
  bots: ReadonlyMap<string, TaskChatRow>,
) {
  const slots = new Map(Array.from(parents, (id, i) => [id, i] as const));
  // A removed bot can have active threads without any direct children.
  for (const id of botIds) {
    const bot = bots.get(id);
    if (bot && bot.archivedAt !== null && !slots.has(id))
      slots.set(id, slots.size);
  }
  return slots;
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
export interface WorkerOrder {
  readonly index: WorkerIndex;
  readonly states: WorkerStates;
  readonly branches: BranchPage;
  readonly keptBots: ReadonlySet<string>;
  readonly dirtyBots: ReadonlySet<string>;
}

function branchAt(order: WorkerOrder, id: string) {
  const slot = order.index.slots.get(id);
  return slot === undefined ? undefined : readBranch(order.branches, slot);
}

export function workerCounts(order: WorkerOrder, id: string) {
  return branchAt(order, id)?.counts;
}

export function keptRoot(order: WorkerOrder, id: string) {
  return order.keptBots.has(id) || workerCounts(order, id) !== undefined;
}

/**
 * The workers directly under `id`, in the order to draw them, and how many
 * of them are listed: the first `total`. Custom (`null`) puts those that
 * need the person first; a sort orders by its field alone.
 */
export function workerChildren(
  order: WorkerOrder,
  id: string,
  showArchived: boolean,
  ordering: BotsOrdering,
) {
  const branch = branchAt(order, id);
  const custom = branch?.ordered ?? order.index.children.get(id);
  if (!custom) return null;
  const listed = branch?.listed ?? order.index.liveCount.get(id) ?? 0;
  const ids =
    ordering === null
      ? custom
      : sortedSiblings(order, { custom, listed }, ordering);
  return { ids, total: showArchived ? ids.length : listed };
}

/** A worker as a sort reads it: its time label shows when it was archived. */
function workerOrderingKeys(worker: PanelWorker | undefined): OrderingKeys {
  if (!worker) return { title: "", createdAt: 0, updatedAt: 0 };
  const { chat } = worker;
  return {
    title: displayTitle(chat.title, "agent"),
    createdAt: chat.createdAt,
    updatedAt: chat.archivedAt ?? chat.updatedAt,
  };
}

/** Each run of siblings as last sorted, kept while what the sort read holds. */
const sortedRuns = new WeakMap<
  readonly string[],
  {
    readonly index: WorkerIndex;
    readonly states: WorkerStates;
    readonly ordering: SortMode;
    readonly listed: number;
    readonly ids: readonly string[];
  }
>();

/**
 * `run.custom` sorted, keeping what a sort does not move: its first
 * `run.listed` stay first, and among those the ones drawn as archived come
 * after the ones drawn live. Ties keep Custom's order.
 */
function sortedSiblings(
  order: WorkerOrder,
  run: { readonly custom: readonly string[]; readonly listed: number },
  ordering: SortMode,
): readonly string[] {
  const { custom, listed } = run;
  const { index, states } = order;
  const kept = sortedRuns.get(custom);
  if (
    kept?.index === index &&
    kept.states === states &&
    kept.ordering === ordering &&
    kept.listed === listed
  )
    return kept.ids;
  const dimmed = (id: string) => {
    const worker = index.workers.get(id);
    return (
      worker !== undefined &&
      worker.archived &&
      workerUrgency(worker, states) === undefined
    );
  };
  const sorted = (ids: readonly string[]) =>
    inBotsOrdering(
      ids,
      (id) => workerOrderingKeys(index.workers.get(id)),
      ordering,
    );
  const head = custom.slice(0, listed);
  const ids = [
    ...sorted(head.filter((id) => !dimmed(id))),
    ...sorted(head.filter(dimmed)),
    ...sorted(custom.slice(listed)),
  ];
  sortedRuns.set(custom, { index, states, ordering, listed, ids });
  return ids;
}

export function workerListed(order: WorkerOrder, worker: PanelWorker) {
  return (
    !worker.archived ||
    workerUrgency(worker, order.states) !== undefined ||
    !!workerCounts(order, worker.chat.id)
  );
}

interface WorkerSignals {
  readonly needs: ReadonlyMap<string, unknown>;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly activity: EpicAgentActivity;
}

interface WorkerStates {
  readonly failed: ReadonlySet<string>;
  readonly needs: ReadonlyMap<string, unknown>;
  readonly working: ReadonlySet<string>;
  readonly turn: ReadonlySet<string>;
}

// The host-keyed snapshot also contains a false entry for every healthy chat.
const failedWorkers = weakMapMemoize(
  (index: WorkerIndex, failures: ReadonlyMap<string, boolean>) => {
    const failed = new Set<string>();
    for (const [key, value] of failures) {
      const worker = value && index.byFailureKey.get(key);
      if (worker) failed.add(worker.chat.id);
    }
    return failed;
  },
);

export function workerUrgency(
  worker: PanelWorker,
  states: WorkerStates,
): Urgency | undefined {
  const { id, archivedAt } = worker.chat;
  if (archivedAt !== null) return undefined;
  if (states.failed.has(id)) return "failed";
  if (states.needs.has(id)) return "asking";
  if (states.turn.has(id) || states.working.has(id)) return "working";
  return undefined;
}

function changedWorkers(before: WorkerStates, next: WorkerStates) {
  const ids = new Set<string>();
  for (const key of ["failed", "needs", "turn", "working"] as const) {
    const a = before[key];
    const b = next[key];
    if (a === b) continue;
    for (const id of a.keys()) if (!b.has(id)) ids.add(id);
    for (const id of b.keys()) if (!a.has(id)) ids.add(id);
  }
  return ids;
}

function rank(own: Urgency | undefined, counts: WorkerCounts | undefined) {
  if (own === "failed" || counts?.failed) return 0;
  if (own === "asking" || counts?.asking) return 1;
  return 2;
}

function emptyCounts(): WorkerCounts {
  return { failed: 0, asking: 0, working: 0 };
}

// Parents precede children in the index, so the first snapshot can fold
// complete subtrees into their parents in one pass.
function addInitialCounts(
  index: WorkerIndex,
  states: WorkerStates,
  {
    counts,
    touched,
  }: { counts: Map<string, WorkerCounts>; touched: Set<string> },
  contribute: (worker: PanelWorker, delta: number) => void,
) {
  if (
    !states.working.size &&
    !states.turn.size &&
    !states.needs.size &&
    !states.failed.size
  )
    return;
  for (const [id, worker] of Array.from(index.workers).reverse()) {
    const own = workerUrgency(worker, states);
    const nested = counts.get(id);
    if (!own && !nested) continue;
    touched.add(id);
    const parent = counts.get(worker.parentId) ?? emptyCounts();
    if (own) {
      parent[own]++;
      contribute(worker, 1);
    }
    if (nested) {
      parent.failed += nested.failed;
      parent.asking += nested.asking;
      parent.working += nested.working;
    }
    counts.set(worker.parentId, parent);
  }
}

// Count a worker once, at its own priority. Descendant priority only affects order.
function changedCounts(
  index: WorkerIndex,
  states: WorkerStates,
  before: WorkerOrder | null,
) {
  const counts = new Map<string, WorkerCounts>();
  const touched = new Set<string>();
  const retained = new Map<string, number>();
  const contribute = (worker: PanelWorker, delta: number) => {
    if (!delta || worker.bot.archivedAt === null) return;
    const id = worker.bot.id;
    const prior = before ? branchAt(before, id)?.retained : undefined;
    retained.set(id, (retained.get(id) ?? prior ?? 0) + delta);
  };
  if (!before) {
    addInitialCounts(index, states, { counts, touched }, contribute);
    return { counts, touched, retained };
  }
  for (const id of changedWorkers(before.states, states)) {
    let worker = index.workers.get(id);
    if (!worker) continue;
    const prior = workerUrgency(worker, before.states);
    const next = workerUrgency(worker, states);
    if (prior === next) continue;
    contribute(worker, Number(!!next) - Number(!!prior));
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
  return { counts, touched, retained };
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
        const prior = previous.index.workers.get(key);
        return (
          worker &&
          prior &&
          group(worker) ===
            siblingGroup(
              prior,
              workerUrgency(prior, previous.states),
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
  states: WorkerStates,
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
    const prior = before ? workerUrgency(worker, before.states) : undefined;
    const priorGroup = siblingGroup(
      worker,
      prior,
      before ? workerCounts(before, id) : undefined,
    );
    if (priorGroup !== group(worker)) {
      dirtyParents.add(worker.parentId);
      dirtyBots.add(worker.bot.id);
    } else if (worker.archived && !!prior !== !!workerUrgency(worker, states))
      dirtyBots.add(worker.bot.id);
  }
  return { dirtyBots, dirtyParents };
}

export function orderWorkers(
  index: WorkerIndex,
  signals: WorkerSignals,
  previous: WorkerOrder | null,
): WorkerOrder {
  const before = previous?.index === index ? previous : null;
  const states: WorkerStates = {
    failed: failedWorkers(index, signals.failures),
    needs: signals.needs,
    working: signals.activity.working,
    turn: signals.activity.turn,
  };
  const { counts, touched, retained } = changedCounts(index, states, before);
  if (before && !touched.size) return before;
  const nested = (id: string) => {
    if (counts.has(id)) return nonempty(counts.get(id));
    return before ? workerCounts(before, id) : undefined;
  };
  const group = (worker: PanelWorker) =>
    siblingGroup(worker, workerUrgency(worker, states), nested(worker.chat.id));
  const { dirtyBots, dirtyParents } = affectedBranches(
    index,
    states,
    { touched, group },
    before,
  );
  if (!before && previous) {
    for (const [id, current] of index.workers) {
      const prior = previous.index.workers.get(id);
      if (
        prior &&
        workerUrgency(prior, previous.states) !== workerUrgency(current, states)
      )
        dirtyBots.add(current.bot.id);
    }
  }
  const { branches, keptBots } = updateBranches(
    index,
    { counts, dirtyParents, group, retained },
    before,
    previous,
  );
  return {
    index,
    states,
    branches,
    dirtyBots,
    keptBots,
  };
}

function updateBranches(
  index: WorkerIndex,
  changes: {
    counts: ReadonlyMap<string, WorkerCounts>;
    retained: ReadonlyMap<string, number>;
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
      retained: old?.retained,
      ...sorted,
    });
  }
  return updateKeptBots(
    index,
    { branches, retained: changes.retained },
    before,
    previous,
  );
}

function updateKeptBots(
  index: WorkerIndex,
  update: { branches: BranchPage; retained: ReadonlyMap<string, number> },
  before: WorkerOrder | null,
  previous: WorkerOrder | null,
) {
  let { branches } = update;
  const membership = before?.keptBots ?? new Set<string>();
  let changed: Set<string> | undefined;
  for (const [id, count] of update.retained) {
    const slot = index.slots.get(id);
    if (slot === undefined) continue;
    const branch = readBranch(branches, slot) ?? {
      counts: undefined,
      listed: 0,
      ordered: undefined,
    };
    branches = writeBranch(branches, slot, { ...branch, retained: count });
    if (membership.has(id) === count > 0) continue;
    changed ??= new Set(membership);
    if (count) changed.add(id);
    else changed.delete(id);
  }
  const keptBots = changed ?? membership;
  if (
    !before &&
    previous &&
    previous.keptBots.size === keptBots.size &&
    [...keptBots].every((id) => previous.keptBots.has(id))
  )
    return { branches, keptBots: previous.keptBots };
  return { branches, keptBots };
}
