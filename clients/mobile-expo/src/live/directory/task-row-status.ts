import type { SideTabLiveAgents } from "@/components/layout/tabs/side-strip/agent-meter";
import {
  NO_LIVE_AGENTS,
  sideTabLiveAgentsOf,
} from "@/components/layout/tabs/side-strip/side-tab-live-agents";
import {
  FLAGGED_FAILURE,
  type TaskFailures,
} from "@/components/layout/tabs/side-strip/task-failures";
import {
  FLAGGED_NEEDS_YOU,
  type NeedsYouReading,
} from "@/components/layout/tabs/side-strip/task-needs-you-counts";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import {
  summarizeTaskBots,
  writtenThreadsOnly,
} from "@/components/task-bots/task-panel/task-bots-model";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  botsForPane,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  notificationIndicatorStateOf,
  selectUnreadLocalFailures,
} from "@/stores/notifications/notification-indicator-state";
import type { NeedsYouPrompt } from "@/stores/task-bots/needs-you-prompts";
import type { ComputerClient } from "../../client";
import { remember, sameFields } from "../remember";
import { activityCoverage, taskActivity, watchActivity } from "./activity";
import { hostDirectory, type HostsSnapshot } from "./hosts";
import { notificationFeed } from "./notifications";
import { watchMarks, type MarksWatch } from "./notifications/marks";
import { createPlane, type Readable } from "./plane";
import { homeOf, linkOf } from "./rpc";
import { openTaskNow, watchOpenTask, type TaskLive } from "./task";
import { promptsOf } from "./task-marks";

export interface TaskRowStatus {
  /** An agent of the task is running. */
  readonly working: boolean;
  readonly agents: SideTabLiveAgents;
  /** A bot wrote to the person and they have not read it. */
  readonly unread: boolean;
  /** `counted` false says only that something waits. */
  readonly needsYou: NeedsYouReading | null;
  /** Counted only while the task is open. */
  readonly failed: TaskFailures | null;
}

const QUIET: TaskRowStatus = {
  working: false,
  agents: NO_LIVE_AGENTS,
  unread: false,
  needsYou: null,
  failed: null,
};
const NO_PROMPTS: readonly NeedsYouPrompt[] = [];
const NO_NEEDS = new Map<string, never>();

/** One grouping of the feed, however many rows read it. */
const promptsByTask = remember((prompts: readonly NeedsYouPrompt[]) =>
  Map.groupBy(prompts, ({ epicId }) => epicId),
);

function isListedBot(chat: ChatProjection, census: TaskChatCensus): boolean {
  return botsForPane([classifiableChat(chat)], census).length > 0;
}

/** Whether the task's panel lists the chat: a bot, or an active thread of one. */
function isConversation(
  chat: ChatProjection,
  { byId }: ChatsSlice,
  census: TaskChatCensus,
): boolean {
  if (isListedBot(chat, census)) return true;
  const record = classifiableChat(chat);
  return (
    record.archivedAt === null &&
    record.threadOf !== null &&
    classifyTaskChat(record, census) === "thread" &&
    Object.hasOwn(byId, record.threadOf) &&
    isListedBot(byId[record.threadOf], census)
  );
}

/** The bot or thread that started a chat, through every worker between them. */
function conversationOf(
  chatId: string,
  { byId }: ChatsSlice,
  census: TaskChatCensus,
): string {
  const seen = new Set<string>();
  let id = chatId;
  while (!seen.has(id) && Object.hasOwn(byId, id)) {
    seen.add(id);
    const chat = byId[id];
    const role = classifyTaskChat(classifiableChat(chat), census);
    if (chat.parentId === null || role !== "agent") return id;
    id = chat.parentId;
  }
  return id;
}

/**
 * How many conversations wait on the person: a bot counts once however many
 * requests it and its workers hold. A chat the task has not placed yet counts
 * as its own.
 */
function waitingConversations(
  prompts: readonly NeedsYouPrompt[],
  task: TaskLive | null,
): number {
  const waiting = new Set<string>();
  const census = task === null ? null : taskChatCensus(task.census);
  for (const [index, { chatId }] of prompts.entries()) {
    if (chatId === null) {
      waiting.add(`request:${String(index)}`);
      continue;
    }
    if (task === null || census === null) {
      waiting.add(chatId);
      continue;
    }
    const { chats } = task.census;
    const id = conversationOf(chatId, chats, census);
    if (Object.hasOwn(chats.byId, id)) {
      if (isConversation(chats.byId[id], chats, census)) waiting.add(id);
    } else if (task.status === "loading") waiting.add(chatId);
  }
  return waiting.size;
}

/** How many of the open task's bots and threads failed unread. */
function failedConversations({ rows, census, failures }: TaskLive): number {
  if (![...failures.values()].includes(true)) return 0;
  const bots = writtenThreadsOnly(
    summarizeTaskBots({
      chats: rows,
      census: taskChatCensus(census),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: NO_NEEDS,
      failures,
    }),
  );
  return bots.reduce(
    (count, bot) =>
      count +
      Number(bot.state.failed) +
      bot.threads.filter((thread) => thread.failed).length,
    0,
  );
}

function failedReading(
  task: TaskLive | null,
  flagged: boolean,
): TaskFailures | null {
  if (task === null) return flagged ? FLAGGED_FAILURE : null;
  const count = failedConversations(task);
  if (task.status === "loading")
    return count > 0 || flagged ? FLAGGED_FAILURE : null;
  return count > 0 ? { count, counted: true } : null;
}

function sameReading(
  left: NeedsYouReading | null,
  right: NeedsYouReading | null,
): boolean {
  return left?.count === right?.count && left?.counted === right?.counted;
}

const knownHostIds = remember(({ status, hosts }: HostsSnapshot) =>
  status === "ready" ? hosts.map(({ hostId }) => hostId) : null,
);

/** What one task in a list says beside its name, live while it is drawn. */
export function taskRowStatus(
  computer: ComputerClient,
  taskId: string,
): Readable<TaskRowStatus> {
  const remote = linkOf(homeOf(computer));
  const feed = notificationFeed(computer);
  const hosts = hostDirectory(computer);
  const failedOf = remember(failedReading);

  function read(marks: MarksWatch, last: TaskRowStatus): TaskRowStatus {
    const task = openTaskNow(computer, taskId);
    const entity = { epicId: taskId };
    const marked = notificationIndicatorStateOf(
      selectUnreadLocalFailures(
        useAppLocalNotificationsStore.getState(),
        entity,
        null,
      ),
      entity,
      null,
      marks.read(),
    );
    const { attention, recent } = feed.get();
    const prompts =
      promptsByTask(promptsOf(attention, recent)).get(taskId) ?? NO_PROMPTS;
    const count = waitingConversations(prompts, task);
    const flagged =
      prompts.length === 0 &&
      (marked.pendingApproval || marked.pendingInterview);
    const needsYou: NeedsYouReading | null =
      count > 0 ? { count, counted: true } : flagged ? FLAGGED_NEEDS_YOU : null;
    const failed = failedOf(task, hasUnreadNonTerminalFailure(marked));
    const agents = sideTabLiveAgentsOf(
      taskActivity(taskId),
      activityCoverage(knownHostIds(hosts.getSnapshot())),
    );
    const next: TaskRowStatus = {
      working: agents.turn + agents.background > 0,
      agents: sameFields(last.agents, agents) ? last.agents : agents,
      unread: marked.unreadDone,
      needsYou: sameReading(last.needsYou, needsYou) ? last.needsYou : needsYou,
      failed: sameReading(last.failed, failed) ? last.failed : failed,
    };
    return sameFields(last, next) ? last : next;
  }

  return createPlane<TaskRowStatus>(QUIET, (plane) => {
    const update = (): void => plane.set(read(marks, plane.get()));
    const marks = watchMarks(taskId, update);
    const stops = [
      marks.stop,
      watchActivity(remote, update),
      feed.subscribe(update),
      useAppLocalNotificationsStore.subscribe(update),
      hosts.subscribe(update),
      watchOpenTask(computer, taskId, update),
    ];
    update();
    return () => {
      for (const stop of stops) stop();
    };
  });
}
