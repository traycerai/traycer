import { useCallback, useMemo, useSyncExternalStore } from "react";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { openTask } from "../../../../live/directory/task";
import { useTranscript } from "../context";

type Threads = readonly TaskChatRow[];

const NONE: Threads = [];
const NEVER = () => () => undefined;
/** Per bot and message, for as long as the task's chats stay the same. */
const found = new WeakMap<Threads, Map<string, Threads>>();

/** The person's live threads of the bot, by the message each began at. */
export function threadsByAnchor(rows: Threads): ReadonlyMap<string, Threads> {
  const known = found.get(rows);
  if (known !== undefined) return known;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const next = new Map<string, Threads>();
  for (const row of rows) {
    const { anchorMessageId, archivedAt, ownedByViewer, threadOf } = row;
    const bot = threadOf === null ? undefined : byId.get(threadOf);
    if (
      bot === undefined ||
      anchorMessageId === undefined ||
      !ownedByViewer ||
      archivedAt !== null ||
      (row.hostId === null) !== (bot.hostId === null) ||
      !threadListedUnderBot(row, bot)
    )
      continue;
    const key = threadKey(bot.id, anchorMessageId);
    next.set(key, [...(next.get(key) ?? NONE), row]);
  }
  for (const [key, threads] of next)
    next.set(
      key,
      threads.toSorted((a, b) => a.createdAt - b.createdAt),
    );
  found.set(rows, next);
  return next;
}

export function threadKey(botId: string, messageId: string): string {
  return `${botId}\n${messageId}`;
}

/** The person's threads that began at this message of the open chat. */
export function useThreadsAt(messageId: string): Threads {
  const { computer, taskId, chat } = useTranscript();
  const botId =
    chat.kind === "bot"
      ? chat.id
      : chat.kind === "thread"
        ? (chat.threadOf ?? null)
        : null;
  const task = useMemo(
    () =>
      botId === null || computer.remote === null
        ? null
        : openTask(computer, taskId),
    [botId, computer, taskId],
  );
  const read = useCallback(
    () =>
      task === null || botId === null
        ? NONE
        : (threadsByAnchor(task.get().rows).get(threadKey(botId, messageId)) ??
          NONE),
    [botId, messageId, task],
  );
  return useSyncExternalStore(task?.subscribe ?? NEVER, read);
}
