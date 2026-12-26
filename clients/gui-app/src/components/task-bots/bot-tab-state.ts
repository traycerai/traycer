import { createContext } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import type {
  TaskBotActivity,
  TaskBotState,
  TaskBotSummary,
} from "./task-panel/task-bots-model";

/**
 * The one mark a bot's tab wears on its mascot: `failed`, else a question
 * (`reply`) or anything else (`approval`) waiting on the person,
 * else `working` while a reply is produced. `null` is no mark.
 */
export type BotTabMark = "failed" | "reply" | "approval" | "working";

/**
 * A bot's tab mark, with the host its row reads the bot's powers under and
 * the account that owns the bot's chat.
 */
export interface BotTabState {
  readonly mark: BotTabMark;
  readonly hostId: string | null;
  readonly ownerUserId: string | null;
}

/** Each marked bot of a task by its chat id; a bot with no mark is absent. */
export type BotTabStates = ReadonlyMap<string, BotTabState>;

const NEEDS_YOU_MARK: Readonly<Record<NeedsYouReason, BotTabMark>> = {
  reply: "reply",
  approval: "approval",
  secret: "approval",
  credits: "approval",
  sign_in: "approval",
  access_ended: "approval",
  permissions: "approval",
  removed: "approval",
  approved: "approval",
  turned_down: "approval",
};

/**
 * The one mark of the three a bot's row shows side by side (Failed, Needs
 * you, Working) that its tab wears, first match wins. Waiting and idle get
 * none.
 */
export function botTabMark(state: TaskBotState): BotTabMark | null {
  if (state.failed) return "failed";
  if (state.needsYou !== null) return NEEDS_YOU_MARK[state.needsYou];
  if (state.activity === "working") return "working";
  return null;
}

/**
 * The marks of a task's bots, from the summaries its Bots panel rows read.
 * A bot's mark is its row's aggregate, a failure on another host than the
 * tab's included (`failedHostIds`), so a tab never disagrees with its row.
 */
export function botTabStates(
  bots: ReadonlyArray<TaskBotSummary>,
): BotTabStates {
  const states = new Map<string, BotTabState>();
  for (const bot of bots) {
    const mark = botTabMark(bot.state);
    if (mark === null) continue;
    states.set(bot.chat.id, {
      mark,
      hostId: bot.chat.hostId,
      ownerUserId: bot.chat.userId,
    });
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
 * The marks of the open task's bots for its desktop canvas's tab strips;
 * `null` outside one, where a bot's tab wears no mark.
 */
export const BotTabStatesContext = createContext<StoreApi<BotTabStates> | null>(
  null,
);

/**
 * A thread's rolled-up status for its desktop canvas tab, with the host and
 * owner its row reads under. `activity` and `workerFailedHostIds` come from
 * child workers alone so the thread's own awareness or terminal-failure state
 * cannot be distorted by merging with its own indicator, and a host-bound
 * thread tab shows a child-worker failure only for its own host.
 */
export interface ThreadTabState {
  readonly activity: TaskBotActivity;
  readonly needsYou: NeedsYouReason | null;
  readonly workerFailedHostIds: ReadonlyArray<string>;
  readonly hostId: string | null;
  readonly ownerUserId: string | null;
}

/** Each thread with child-worker activity, a prompt, or a child-worker failure by chat id. */
export type ThreadTabStates = ReadonlyMap<string, ThreadTabState>;

/**
 * The rolled-up states of a task's threads, from the summaries its Bots panel
 * rows read, so a thread's desktop canvas tab reflects child workers just as
 * its side-panel row does. `activity` and `workerFailedHostIds` are read from
 * child workers alone so the thread's own awareness cannot override its
 * session's running state, its own terminal failure is not promoted to
 * non-terminal, and cross-host worker failures stay scoped to the worker's
 * host; threads with idle workers, no prompt, and no worker failure are
 * omitted.
 */
export function threadTabStates(
  bots: ReadonlyArray<TaskBotSummary>,
): ThreadTabStates {
  const states = new Map<string, ThreadTabState>();
  for (const bot of bots) {
    for (const thread of bot.threads) {
      if (
        thread.workerActivity === "idle" &&
        thread.needsYou === null &&
        thread.workerFailedHostIds.length === 0
      ) {
        continue;
      }
      states.set(thread.chat.id, {
        activity: thread.workerActivity,
        needsYou: thread.needsYou,
        workerFailedHostIds: thread.workerFailedHostIds,
        hostId: thread.chat.hostId,
        ownerUserId: thread.chat.userId,
      });
    }
  }
  return states;
}

function sameHostIds(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((hostId, index) => hostId === right[index]);
}

export function sameThreadTabState(
  left: ThreadTabState | null,
  right: ThreadTabState | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.activity === right.activity &&
    left.needsYou === right.needsYou &&
    sameHostIds(left.workerFailedHostIds, right.workerFailedHostIds) &&
    left.hostId === right.hostId &&
    left.ownerUserId === right.ownerUserId
  );
}

const NO_THREAD_TAB_STATES: ThreadTabStates = new Map();

export function createThreadTabStatesStore(): StoreApi<ThreadTabStates> {
  return createStore<ThreadTabStates>()(() => NO_THREAD_TAB_STATES);
}

/**
 * The rolled-up states of the open task's threads for its desktop canvas's tab
 * strips; `null` outside one, where a thread tab reads only its own chat id.
 */
export const ThreadTabStatesContext =
  createContext<StoreApi<ThreadTabStates> | null>(null);
