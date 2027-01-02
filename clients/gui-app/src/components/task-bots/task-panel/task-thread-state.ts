import { compareNewestStarted } from "@/components/task-bots/chat-rows";
import type { BuyingOffer } from "@/lib/buying/buying-offer";
import { SYSTEM_ACTOR_ID } from "@/lib/identity/person-identity";
import type { ThreadReadState } from "@/stores/task-bots/thread-read-store";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import type {
  TaskBotState,
  TaskChatRow,
  TaskChatState,
  TaskThreadSummary,
} from "./task-bots-model";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";

type ReadState = Pick<ThreadReadState, "byChatId">;

/**
 * Whether a thread is one of "My threads": the signed-in person started it,
 * by its record. A record that names `"system"` says no person did. A record
 * that says nothing about who started it (made before the field, a copy from
 * another computer, a thread still being made) counts as the person's when
 * it is theirs (`ownedByViewer`). While the person is not known yet
 * (`viewerId` null) no thread is theirs.
 */
export function inMyThreads(
  thread: TaskThreadSummary,
  viewerId: string | null,
): boolean {
  return startedByViewer(thread.chat, viewerId);
}

export function startedByViewer(
  chat: Pick<TaskChatRow, "starterUserId" | "ownedByViewer">,
  viewerId: string | null,
): boolean {
  if (viewerId === null) return false;
  const starter = chat.starterUserId;
  if (starter === null) return chat.ownedByViewer;
  if (starter === SYSTEM_ACTOR_ID) return false;
  return starter === viewerId;
}

export function newestStartedFirst(
  threads: ReadonlyArray<TaskThreadSummary>,
): ReadonlyArray<TaskThreadSummary> {
  return [...threads].sort((left, right) =>
    compareNewestStarted(left.chat, right.chat),
  );
}

/**
 * An approval can be for any tool the bot calls, and the prompt's record does
 * not say which, so its word stays true for all of them.
 */
const NEEDS_YOU_ASK: Readonly<Record<NeedsYouReason, string>> = {
  approval: "approve an action",
  reply: "a question",
  secret: "approve a secret",
  credits: "add credits",
  sign_in: "sign in again",
  access_ended: "reconnect a service",
  permissions: "allow new permissions",
  approved: "finish adding it",
  turned_down: "request turned down",
};

export function needsYouAsk(
  reason: NeedsYouReason,
  offer: BuyingOffer,
): string {
  return reason === "credits" && offer !== "link"
    ? "out of credits"
    : NEEDS_YOU_ASK[reason];
}

/** An activity's word, and when it was, where it says when. */
export interface BotActivityParts {
  readonly word: string;
  readonly detail: string | null;
}

/** Whether another mark already says all a resting "Idle" would. */
export function idleIsSaid(
  activity: BotActivityParts,
  otherMark: boolean,
): boolean {
  return otherMark && activity.word === "Idle";
}

/**
 * A bot's activity on its row, in two parts: "Working" or "Waiting" while it
 * or anything under it works, else its resting word, "Replied" or "Idle",
 * with when. No count: the bot's chat shows its workers.
 */
export function botActivityParts(
  state: TaskBotState,
  bot: TaskChatRow,
  unread: boolean,
  now: number,
): BotActivityParts {
  if (state.activity === "working") return { word: "Working", detail: null };
  if (state.activity === "waiting") return { word: "Waiting", detail: null };
  return {
    word: unread ? "Replied" : "Idle",
    detail: panelTimeLabel(bot.updatedAt, now),
  };
}

/**
 * A bot's state as the selected Tasks-list row's slot says it, in two parts:
 * the state's word, and what follows it (when, what it asks, how many
 * workers); `null` where the word stands alone.
 */
export function botStateParts(
  state: TaskChatState,
  bot: TaskChatRow,
  reader: { readonly readState: ReadState; readonly offer: BuyingOffer },
  now: number,
): { readonly word: string; readonly detail: string | null } {
  if (state.kind === "needs-you") {
    return {
      word: "Needs you",
      detail: needsYouAsk(state.reason, reader.offer),
    };
  }
  if (state.kind === "working") {
    if (state.agents === 0) return { word: "Working", detail: null };
    return { word: "Working", detail: agentCountWords(state.agents) };
  }
  // The classic failure carries no time of its own.
  if (state.kind === "failed") return { word: "Failed", detail: null };
  return {
    word: botReplied(reader.readState, bot) ? "Replied" : "Idle",
    detail: panelTimeLabel(bot.updatedAt, now),
  };
}

export function agentCountWords(count: number): string {
  return `${String(count)} ${count === 1 ? "worker" : "workers"}`;
}

/**
 * The hover card's activity for a bot, in two parts: "Working" or "Waiting",
 * else "Idle", or "Replied" with when. Its Needs you and Failed labels follow
 * it.
 */
export function botCardActivityParts(
  state: TaskBotState,
  bot: TaskChatRow,
  readState: ReadState,
  now: number,
): BotActivityParts {
  if (state.activity === "working") return { word: "Working", detail: null };
  if (state.activity === "waiting") return { word: "Waiting", detail: null };
  if (!botReplied(readState, bot)) return { word: "Idle", detail: null };
  return { word: "Replied", detail: panelTimeLabel(bot.updatedAt, now) };
}

/** {@link botCardActivityParts} as one string: "Replied · 3:42 PM". */
export function botStateWord(
  state: TaskBotState,
  bot: TaskChatRow,
  readState: ReadState,
  now: number,
): string {
  const { word, detail } = botCardActivityParts(state, bot, readState, now);
  return detail === null ? word : `${word} · ${detail}`;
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
