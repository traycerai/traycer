import { sameChatIdentity } from "@/components/task-bots/chat-authority";
import { compareNewestStarted } from "@/components/task-bots/chat-rows";
import type { TaskChatRow } from "./task-bots-model";

/** Where a thread row sits under its bot, and the lines that join it there. */
export interface ThreadLine {
  /** 1 directly under the bot, 2 under one of its threads, and so on. */
  readonly depth: number;
  /**
   * Whether it is the first row under its parent, the bot or a thread, so its
   * elbow starts at the parent's row rather than running on from the row above.
   */
  readonly startsAtParent: boolean;
  /**
   * The levels, from 1 to `depth - 1`, whose line runs past this row: the
   * row's ancestor at that depth has a later sibling further down.
   */
  readonly rails: ReadonlyArray<number>;
}

/**
 * A thread as the tree reads it: its chat's id, the host and owner that hold
 * it (`null` where not known), when it was started, and the thread it was
 * started from.
 */
export interface ThreadTreeNode {
  readonly chat: Pick<
    TaskChatRow,
    "id" | "hostId" | "userId" | "createdAt" | "originThreadId"
  >;
}

/** One of a bot's thread rows, in the order the Bots list draws them. */
export interface ThreadDisplayRow<T> extends ThreadLine {
  readonly thread: T;
}

/** A thread's display parent when that is its bot ({@link threadDisplayParents}). */
export const BOT_PARENT = -1;

/** `threads`, in their order, each directly under the bot. */
function flatThreadRows<T>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<ThreadDisplayRow<T>> {
  return threads.map((thread, index) => ({
    thread,
    depth: 1,
    startsAtParent: index === 0,
    rails: [],
  }));
}

/**
 * A bot's shown threads (after the My threads filter), or one teammate's
 * threads of one of their bots, as a tree: each one
 * under the thread it was started from when that thread is in `threads` and
 * can be the chat the child names (no known host or owner of the two differs),
 * else directly under the bot. A thread whose chain of sources runs into a
 * loop, itself included, goes under the bot. Siblings come newest first by the
 * newest start anywhere in their branch, then by id; each thread's own threads
 * follow it directly. Every thread is returned once. With no origin among
 * `threads`, that is their own order ({@link flatThreadRows}).
 *
 * `inOrder`, when given, has the last word on each run of siblings, at every
 * depth: it is handed them in the order above and returns them in the order
 * to draw. `null` draws the order above.
 */
export function threadDisplayRows<T extends ThreadTreeNode>(
  threads: ReadonlyArray<T>,
  inOrder: ((siblings: ReadonlyArray<T>) => ReadonlyArray<T>) | null,
): ReadonlyArray<ThreadDisplayRow<T>> {
  if (threads.every(({ chat }) => (chat.originThreadId ?? null) === null)) {
    return flatThreadRows(inOrder === null ? threads : inOrder(threads));
  }
  const parent = threadDisplayParents(threads);
  const children = new Map<number, number[]>();
  parent.forEach((of, index) => {
    const list = children.get(of);
    if (list === undefined) children.set(of, [index]);
    else list.push(index);
  });
  // Parents before their children, so a branch's newest start can be carried
  // up from the bottom.
  const order: number[] = [...(children.get(BOT_PARENT) ?? [])];
  for (let at = 0; at < order.length; at += 1) {
    for (const child of children.get(order[at]) ?? []) order.push(child);
  }
  const newest = threads.map((thread) => thread.chat.createdAt);
  for (let at = order.length - 1; at >= 0; at -= 1) {
    const of = parent[order[at]];
    if (of !== BOT_PARENT) newest[of] = Math.max(newest[of], newest[order[at]]);
  }
  const branchKey = (index: number) => ({
    id: threads[index].chat.id,
    createdAt: newest[index],
  });
  for (const [of, list] of children) {
    list.sort((left, right) =>
      compareNewestStarted(branchKey(left), branchKey(right)),
    );
    if (inOrder !== null)
      children.set(of, indexesInOrder(list, threads, inOrder));
  }
  const rows: ThreadDisplayRow<T>[] = [];
  const stack: StackEntry[] = [];
  pushSiblings(stack, children.get(BOT_PARENT) ?? [], 1, []);
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    rows.push({
      thread: threads[entry.index],
      depth: entry.depth,
      startsAtParent: entry.first,
      rails: entry.rails,
    });
    pushSiblings(
      stack,
      children.get(entry.index) ?? [],
      entry.depth + 1,
      entry.last ? entry.rails : [...entry.rails, entry.depth],
    );
  }
  return rows;
}

/** `siblings`, indexes into `threads`, in the order `inOrder` puts them. */
function indexesInOrder<T>(
  siblings: ReadonlyArray<number>,
  threads: ReadonlyArray<T>,
  inOrder: (siblings: ReadonlyArray<T>) => ReadonlyArray<T>,
): number[] {
  // One object listed twice keeps both of its places.
  const places = new Map<T, number[]>();
  for (const index of siblings) {
    const same = places.get(threads[index]);
    if (same === undefined) places.set(threads[index], [index]);
    else same.push(index);
  }
  return inOrder(siblings.map((index) => threads[index])).flatMap((thread) => {
    const index = places.get(thread)?.shift();
    return index === undefined ? [] : [index];
  });
}

/**
 * Each of `threads`' display parent, by index, or {@link BOT_PARENT}: the
 * thread it was started from when that thread is in `threads` and can be the
 * chat it names (no known host or owner of the two differs) and following
 * sources from it ends at the bot, else the bot. The first of two threads
 * with one id is the one named. The Bots list and a thread's header path
 * both place a thread by this.
 */
export function threadDisplayParents(
  threads: ReadonlyArray<ThreadTreeNode>,
): ReadonlyArray<number> {
  const indexById = new Map<string, number>();
  threads.forEach((thread, index) => {
    if (!indexById.has(thread.chat.id)) indexById.set(thread.chat.id, index);
  });
  // The id a thread names is read on its own host and owner.
  const origin = threads.map(({ chat }) => {
    const id = chat.originThreadId ?? null;
    if (id === null) return BOT_PARENT;
    const source = indexById.get(id);
    return source !== undefined &&
      sameChatIdentity(
        { id, hostId: chat.hostId, userId: chat.userId },
        threads[source].chat,
      )
      ? source
      : BOT_PARENT;
  });
  return parentsReachingBot(origin);
}

/**
 * Each thread's display parent: its source, when following sources from it
 * ends at the bot, else the bot.
 */
function parentsReachingBot(origin: ReadonlyArray<number>): number[] {
  const reaches: (boolean | undefined)[] = origin.map(() => undefined);
  origin.forEach((_source, start) => {
    const path: number[] = [];
    const onPath = new Set<number>();
    let at = start;
    while (at !== BOT_PARENT && reaches[at] === undefined && !onPath.has(at)) {
      path.push(at);
      onPath.add(at);
      at = origin[at];
    }
    const result = at === BOT_PARENT || reaches[at] === true;
    for (const index of path) reaches[index] = result;
  });
  return origin.map((source, index) =>
    reaches[index] === true ? source : BOT_PARENT,
  );
}

interface StackEntry {
  readonly index: number;
  readonly depth: number;
  readonly first: boolean;
  /** Whether no sibling follows it. */
  readonly last: boolean;
  readonly rails: ReadonlyArray<number>;
}

/** Puts `siblings` on `stack` so that they pop off its top in order. */
function pushSiblings(
  stack: StackEntry[],
  siblings: ReadonlyArray<number>,
  depth: number,
  rails: ReadonlyArray<number>,
): void {
  for (let position = siblings.length - 1; position >= 0; position -= 1) {
    stack.push({
      index: siblings[position],
      depth,
      first: position === 0,
      last: position === siblings.length - 1,
      rails,
    });
  }
}
