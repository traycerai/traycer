import {
  isThreadFollowed,
  isThreadUnread,
  type ThreadReadState,
} from "@/stores/task-bots/thread-read-store";
import type {
  TaskBotState,
  TaskChatRow,
  TaskThreadSummary,
} from "./task-bots-model";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";

type ReadState = Pick<ThreadReadState, "byChatId">;

export function threadUnread(
  state: ReadState,
  thread: TaskThreadSummary,
): boolean {
  return isThreadUnread(state, thread.chat);
}

/** Whether a thread is one of "My threads": followed, until it is unfollowed. */
export function inMyThreads(
  state: ReadState,
  thread: TaskThreadSummary,
): boolean {
  return isThreadFollowed(state, thread.chat, thread.chat.ownedByViewer);
}

/** Threads in the order a list shows them: unread first, then newest. */
export function unreadFirst(
  state: ReadState,
  threads: ReadonlyArray<TaskThreadSummary>,
): ReadonlyArray<TaskThreadSummary> {
  const unread = (thread: TaskThreadSummary): number =>
    isThreadUnread(state, thread.chat) ? 1 : 0;
  return [...threads].sort(
    (left, right) =>
      unread(right) - unread(left) ||
      right.chat.updatedAt - left.chat.updatedAt,
  );
}

/**
 * An approval can be for any tool the bot calls, and the prompt's record does
 * not say which, so its word stays true for all of them.
 */
const NEEDS_YOU_ASK = {
  approval: "approve an action",
  reply: "answer a question",
  secret: "approve a secret",
} as const;

/** The bot row's second line. */
export function botStateLine(
  state: TaskBotState,
  bot: TaskChatRow,
  readState: ReadState,
  now: number,
): string {
  const { word, detail } = botStateParts(state, bot, readState, now);
  return detail === null ? word : `${word} · ${detail}`;
}

/**
 * A bot's state line in its two parts: the state's word, and what follows
 * it (when, or what it asks); `null` where the word stands alone.
 */
export function botStateParts(
  state: TaskBotState,
  bot: TaskChatRow,
  readState: ReadState,
  now: number,
): { readonly word: string; readonly detail: string | null } {
  if (state.kind === "needs-you") {
    return { word: "Needs you", detail: NEEDS_YOU_ASK[state.reason] };
  }
  if (state.kind === "working") {
    if (state.agents === 0) return { word: "Working", detail: null };
    return { word: "Working", detail: agentCountWords(state.agents) };
  }
  if (state.kind === "stopped") {
    return { word: "Stopped", detail: panelTimeLabel(state.at, now) };
  }
  return {
    word: botReplied(readState, bot) ? "Replied" : "Idle",
    detail: panelTimeLabel(bot.updatedAt, now),
  };
}

export function agentCountWords(count: number): string {
  return `${String(count)} ${count === 1 ? "agent" : "agents"}`;
}

/** The hover card's word for a bot. */
export function botStateWord(
  state: TaskBotState,
  bot: TaskChatRow,
  readState: ReadState,
  now: number,
): string {
  if (state.kind === "needs-you") return "Needs you";
  if (state.kind === "working") return "Working";
  if (state.kind === "stopped") {
    return `Stopped · ${panelTimeLabel(state.at, now)}`;
  }
  if (!botReplied(readState, bot)) return "Idle";
  return `Replied · ${panelTimeLabel(bot.updatedAt, now)}`;
}

/**
 * A bot has replied when it moved since the person last looked at it. A bot
 * never looked at on this device reads as idle rather than as a reply.
 */
function botReplied(readState: ReadState, bot: TaskChatRow): boolean {
  const entry = Object.hasOwn(readState.byChatId, bot.id)
    ? readState.byChatId[bot.id]
    : undefined;
  return (
    entry !== undefined &&
    entry.lastSeenAt > 0 &&
    bot.updatedAt > entry.lastSeenAt
  );
}

/**
 * A row's time: the clock today, the day otherwise. `now` comes from the
 * caller's sampled clock, never read during render.
 */
export function panelTimeLabel(at: number, now: number): string {
  const day = courierDayLabel(at, now);
  return day === "Today" ? courierClockLabel(at) : day;
}
