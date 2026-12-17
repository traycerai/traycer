import { createContext } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import type {
  TaskBotSummary,
  TaskChatMarks,
  TaskChatRow,
} from "./task-panel/task-bots-model";

/**
 * The one mark a bot's or a thread's tab wears on its mascot or its thread
 * glyph: `failed`, else a question (`reply`) or a permission or secret
 * (`approval`) waiting on the person, else `working` while a reply is
 * produced. `null` is no mark.
 */
export type BotTabMark = "failed" | "reply" | "approval" | "working";

/**
 * A bot's or a thread's tab mark, with the host its row reads the chat's
 * powers under and the account that owns the chat.
 */
export interface BotTabState {
  readonly mark: BotTabMark;
  readonly hostId: string | null;
  readonly ownerUserId: string | null;
}

/**
 * Each marked bot and thread of a task by its chat id; a chat with no mark is
 * absent.
 */
export type BotTabStates = ReadonlyMap<string, BotTabState>;

const NEEDS_YOU_MARK: Readonly<Record<NeedsYouReason, BotTabMark>> = {
  reply: "reply",
  approval: "approval",
  secret: "approval",
};

/**
 * The one mark of the three a bot's or a thread's row shows side by side
 * (Failed, Needs you, Working) that its tab wears, first match wins. Waiting
 * and idle get none.
 */
export function botTabMark(state: TaskChatMarks): BotTabMark | null {
  if (state.failed) return "failed";
  if (state.needsYou !== null) return NEEDS_YOU_MARK[state.needsYou];
  if (state.activity === "working") return "working";
  return null;
}

/**
 * The marks of a task's bots and threads, from the summaries their Bots panel
 * rows read, every thread included, written in or not. Each chat's mark is
 * read from its own row's marks, a failure on another host than the tab's
 * included, so a tab never disagrees with its row.
 */
export function botTabStates(
  bots: ReadonlyArray<TaskBotSummary>,
): BotTabStates {
  const states = new Map<string, BotTabState>();
  const add = (chat: TaskChatRow, state: TaskChatMarks): void => {
    const mark = botTabMark(state);
    if (mark === null) return;
    states.set(chat.id, {
      mark,
      hostId: chat.hostId,
      ownerUserId: chat.userId,
    });
  };
  for (const bot of bots) {
    add(bot.chat, bot.state);
    for (const thread of bot.threads) add(thread.chat, thread.state);
  }
  return states;
}

export function sameBotTabState(
  left: BotTabState | null,
  right: BotTabState | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.mark === right.mark &&
    left.hostId === right.hostId &&
    left.ownerUserId === right.ownerUserId
  );
}

const NO_BOT_TAB_STATES: BotTabStates = new Map();

export function createBotTabStatesStore(): StoreApi<BotTabStates> {
  return createStore<BotTabStates>()(() => NO_BOT_TAB_STATES);
}

/**
 * The marks of the open task's bots and threads for its desktop canvas's tab
 * strips; `null` outside one, where a bot's or a thread's tab wears no mark.
 */
export const BotTabStatesContext = createContext<StoreApi<BotTabStates> | null>(
  null,
);
