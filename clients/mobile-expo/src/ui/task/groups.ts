import {
  botGroup,
  type BotGroupMember,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatRole,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { displayTitle } from "@/lib/display-title";
import type { ComputerClient } from "../../client";
import type { TaskLive } from "./live";
import { deleteChat, Refusal, setChatArchived, stopChat } from "./writes";

type Named = BotGroupMember & {
  readonly name: string;
  readonly worker: boolean;
};

export interface ArchivePlan {
  readonly bot: Named;
  readonly threads: readonly Named[];
  readonly workers: readonly Named[];
  readonly busy: readonly Named[];
  readonly refused: string | null;
}

const NESTED = "Another bot is under this one.";

export function archivePlan(live: TaskLive, bot: TaskChatRow): ArchivePlan {
  const group = botGroup({
    botId: bot.id,
    chats: live.rows,
    uncheckedChatIds: live.uncheckedChatIds,
    archived: false,
  });
  const self = {
    id: bot.id,
    title: bot.title,
    hostId: bot.hostId,
    name: displayTitle(bot.title, "bot"),
    worker: false,
  };
  const threads = group.threads.map((thread) => ({
    ...thread,
    name: displayTitle(thread.title, "thread"),
    worker: false,
  }));
  const workers = group.agents.map((agent) => ({
    ...agent,
    name: displayTitle(agent.title, "agent"),
    worker: true,
  }));
  return {
    bot: self,
    threads,
    workers,
    busy: [self, ...threads, ...workers].filter((entry) =>
      live.activity.working.has(entry.id),
    ),
    refused: deletePlan(live, bot, true).nested ? NESTED : null,
  };
}

export function archiveWords({ busy, threads, workers }: ArchivePlan): string {
  const counts = [
    ...(threads.length ? [countOf(threads.length, "thread")] : []),
    ...(workers.length ? [countOf(workers.length, "worker")] : []),
  ];
  const back =
    "Nothing is deleted. Show archived in the Bots filter brings it back.";
  if (busy.length) {
    const one = busy.length === 1;
    const subject = busy.every((entry) => entry.worker)
      ? `${busy.length} of its workers`
      : busy.map((entry) => entry.name).join(", ");
    return `${subject} ${one ? "is" : "are"} still working. Archiving stops ${one ? "it" : "them"}. ${back}`;
  }
  return counts.length
    ? `Its ${counts.join(" and ")} ${threads.length + workers.length === 1 ? "is" : "are"} archived with it. ${back}`
    : `It has no threads or workers. ${back}`;
}

/** How long a stopped chat may take to show as idle before archiving goes on. */
const IDLE_WAIT_MS = 10_000;

/**
 * Stops what is working, then archives the workers, the threads and the bot,
 * each step only once the one before it succeeded, so a failure never leaves
 * a chat without its bot. Throws what stopped it.
 */
export async function archiveBot(
  computer: ComputerClient,
  taskId: string,
  plan: ArchivePlan,
  whenIdle: (ids: readonly string[], within: number) => Promise<void>,
): Promise<void> {
  const { bot, busy, threads, workers } = plan;
  const place = (entry: Named) => ({
    taskId,
    chatId: entry.id,
    hostId: entry.hostId ?? bot.hostId,
  });
  const run = async (
    entries: readonly Named[],
    action: (entry: Named) => Promise<unknown>,
  ) => {
    const results = await Promise.allSettled(entries.map(action));
    return entries.filter((_, index) => results[index].status === "rejected");
  };
  const stays = (what: string) =>
    new Refusal(`${what} ${bot.name} stays. Try again.`);
  const running = await run(busy, (entry) =>
    stopChat(computer, place(entry), true),
  );
  if (running.length)
    throw stays(
      `Couldn’t stop ${running.map((entry) => entry.name).join(", ")}.`,
    );
  if (busy.length)
    await whenIdle(
      [bot, ...threads, ...workers].map((entry) => entry.id),
      IDLE_WAIT_MS,
    );
  const archive = (entries: readonly Named[]) =>
    run(entries, (entry) => setChatArchived(computer, place(entry), true));
  const heldWorkers = await archive(workers);
  if (heldWorkers.length)
    throw stays(`Couldn’t archive ${heldWorkers.length} of its workers.`);
  const heldThreads = await archive(threads);
  if (heldThreads.length)
    throw stays(`Couldn’t archive ${heldThreads.length} of its threads.`);
  if ((await archive([bot])).length)
    throw stays(`Couldn’t archive ${bot.name}.`);
}

/** The bot first, then its threads, then its workers: nothing returns without its bot. */
export async function restoreBot(
  computer: ComputerClient,
  taskId: string,
  live: TaskLive,
  bot: TaskChatRow,
): Promise<void> {
  const group = botGroup({
    botId: bot.id,
    chats: live.rows,
    uncheckedChatIds: live.uncheckedChatIds,
    archived: true,
  });
  const restore = (entry: BotGroupMember) =>
    setChatArchived(
      computer,
      { taskId, chatId: entry.id, hostId: entry.hostId ?? bot.hostId },
      false,
    );
  if (bot.archivedAt !== null) await restore(bot);
  await settleAll(group.threads.map(restore), "threads");
  await settleAll(group.agents.map(restore), "workers");
}

async function settleAll(writes: readonly Promise<unknown>[], what: string) {
  const results = await Promise.allSettled(writes);
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length)
    throw new Refusal(`Couldn’t restore ${failed.length} of its ${what}.`);
}

export interface DeletePlan {
  /** Each chat after everything under it, the chat itself last. */
  readonly chats: readonly TaskChatRow[];
  /** Chats under it that stay, and move to the top level. */
  readonly kept: number;
  readonly threads: number;
  readonly workers: number;
  readonly nested: boolean;
  /** Why it cannot be deleted now, or null. */
  readonly refused: string | null;
}

/**
 * What deleting `root` takes with it. A tree that is not plainly the person's
 * own, or in which something is working or moving, is refused. Without
 * `nested`, a thread or worker goes alone; a bot always takes its own chats.
 */
export function deletePlan(
  live: TaskLive,
  root: TaskChatRow,
  nested: boolean,
): DeletePlan {
  const tree = treePlan(live, root);
  if (nested || tree.root === "bot") return tree;
  return {
    ...tree,
    chats: [root],
    kept: tree.chats.length - 1,
    threads: 0,
    workers: 0,
    refused: !root.ownedByViewer
      ? "Only its owner can delete it."
      : root.pendingMove
        ? "It is still being moved."
        : null,
  };
}

function treePlan(
  live: TaskLive,
  root: TaskChatRow,
): DeletePlan & { readonly root: TaskChatRole } {
  const census = censusOf({
    chatIds: live.rows.map((chat) => chat.id),
    uncheckedChatIds: live.uncheckedChatIds,
  });
  const roleOf = (chat: TaskChatRow) =>
    classifyTaskChat(classifiableChat(chat), census);
  const rootRole = roleOf(root);
  const children = new Map<string, TaskChatRow[]>();
  for (const chat of live.rows) {
    const parent = chat.parentId ?? chat.threadOf;
    if (parent === null) continue;
    const list = children.get(parent);
    if (list) list.push(chat);
    else children.set(parent, [chat]);
  }
  const chats: TaskChatRow[] = [];
  const seen = new Set<string>();
  let threads = 0;
  let nested = false;
  let refused: string | null = null;
  const refuse = (reason: string) => {
    refused ??= reason;
  };
  const visit = (chat: TaskChatRow) => {
    if (seen.has(chat.id)) return;
    seen.add(chat.id);
    if (chat !== root) {
      const role = roleOf(chat);
      if (role === "bot") {
        nested = true;
        refuse(
          rootRole === "bot"
            ? NESTED
            : `“${displayTitle(chat.title, "bot")}” is a bot under it.`,
        );
      }
      if (role === "thread") {
        threads++;
        if (rootRole === "bot" && chat.threadOf !== root.id)
          refuse("A thread under it belongs to another bot.");
      }
    }
    if (!chat.ownedByViewer) refuse("Someone else has a chat under it.");
    if (chat.pendingMove)
      refuse(`“${displayTitle(chat.title, "chat")}” is still being moved.`);
    if (live.activity.working.has(chat.id))
      refuse(
        chat === root
          ? "It is still working. Stop it first."
          : `“${displayTitle(chat.title, "chat")}” is still working. Stop it first.`,
      );
    for (const child of children.get(chat.id) ?? []) visit(child);
    chats.push(chat);
  };
  visit(root);
  if (
    rootRole === "bot" &&
    live.rows.some((chat) => chat.threadOf === root.id && !seen.has(chat.id))
  )
    refuse("One of its threads is under another chat.");
  return {
    root: rootRole,
    chats,
    kept: 0,
    threads,
    workers: chats.length - 1 - threads,
    nested,
    refused,
  };
}

export function deleteWords(plan: DeletePlan): string {
  if (plan.kept)
    return `${countOf(plan.kept, "chat")} under it will be kept and moved to the top level. This can’t be undone.`;
  const parts = [
    ...(plan.threads ? [countOf(plan.threads, "thread")] : []),
    ...(plan.workers ? [countOf(plan.workers, "worker")] : []),
  ];
  return (
    (parts.length
      ? `It is deleted for good, with its ${parts.join(" and ")}.`
      : "It is deleted for good.") + " This can’t be undone."
  );
}

/**
 * Deletes from the leaves up. `current` is read again before each delete: a
 * chat that appeared, started working or changed owner meanwhile stops it.
 */
export async function deleteTree(
  computer: ComputerClient,
  taskId: string,
  root: TaskChatRow,
  plan: DeletePlan,
  nested: boolean,
  current: () => TaskLive,
): Promise<void> {
  const gone = new Set<string>();
  const planned = new Set(plan.chats.map((chat) => chat.id));
  for (const chat of plan.chats) {
    const live = current();
    const row = live.rows.find((item) => item.id === root.id);
    if (!row) throw new Refusal("It is no longer in this task.");
    const now = deletePlan(live, row, nested);
    if (now.refused) throw new Refusal(now.refused);
    if (now.chats.some((item) => !planned.has(item.id)))
      throw new Refusal(
        "Its threads or workers changed. Review them and try again.",
      );
    if (gone.has(chat.id)) continue;
    await deleteChat(computer, {
      taskId,
      chatId: chat.id,
      hostId: chat.hostId ?? root.hostId,
    });
    gone.add(chat.id);
  }
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
