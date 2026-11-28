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

/** How long a followed thread with nothing new stays in "My threads". */
const QUIET_THREAD_MS = 24 * 60 * 60 * 1000;

type ReadState = Pick<ThreadReadState, "byChatId">;

export function threadUnread(
  state: ReadState,
  thread: TaskThreadSummary,
): boolean {
  return isThreadUnread(state, thread.chat);
}

/**
 * Whether a thread is one of "My threads": followed, and either heard from
 * within the last day or still asking for the person.
 */
export function inMyThreads(
  state: ReadState,
  thread: TaskThreadSummary,
  now: number,
): boolean {
  if (!isThreadFollowed(state, thread.chat, thread.chat.ownedByViewer)) {
    return false;
  }
  return (
    thread.needsYou ||
    thread.working ||
    isThreadUnread(state, thread.chat) ||
    now - thread.chat.updatedAt < QUIET_THREAD_MS
  );
}

const NEEDS_YOU_ASK = {
  approval: "approve a command",
  reply: "answer a question",
} as const;

/** The bot row's second line. */
export function botStateLine(
  state: TaskBotState,
  bot: TaskChatRow,
  readState: ReadState,
  now: number,
): string {
  if (state.kind === "needs-you") {
    return `Needs you · ${NEEDS_YOU_ASK[state.reason]}`;
  }
  if (state.kind === "working") {
    if (state.agents === 0) return "Working";
    const noun = state.agents === 1 ? "agent" : "agents";
    return `Working · ${String(state.agents)} ${noun}`;
  }
  const word = botReplied(readState, bot) ? "Replied" : "Idle";
  return `${word} · ${panelTimeLabel(bot.updatedAt, now)}`;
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
