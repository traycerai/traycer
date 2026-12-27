import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  ChatKind,
  ChatParentKind,
} from "@traycer/protocol/host/epic/chat-records";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import {
  threadListedUnderBot,
  threadStandsUnderWorker,
  threadWritten,
} from "@/components/task-bots/chat-authority";
import {
  awaitsParentKind,
  botsForPane,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  isSettledBot,
  settledTaskChatRole,
  type TaskChatCensus,
  type TaskChatRole,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import type { NeedsYouPrompt } from "@/stores/task-bots/needs-you-prompts";

/** One chat of a task, from the open task's store or its record list. */
export interface TaskChatRow {
  readonly id: string;
  readonly title: string;
  readonly parentId: string | null;
  readonly threadOf: string | null;
  readonly chatKind: ChatKind | null;
  /** What `parentId` names, `unconfirmed` where no row stated it. */
  readonly parentKind: ChatParentKind;
  readonly appearance: ChatAppearance | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt: number | null;
  readonly ownedByViewer: boolean;
  readonly hostId: string | null;
  readonly userId: string | null;
  /**
   * Who the chat's record says started it (`"system"` when no person did);
   * `null` where the record says nothing: a record made before the field, a
   * copy from another computer, a chat still being made.
   */
  readonly starterUserId: string | null;
  /** See {@link ChatProjection.pendingMove}. */
  readonly pendingMove: boolean;
  /** See {@link ChatProjection.firstMessageAt}. */
  readonly firstMessageAt?: number | null | undefined;
  /** The message a thread branched from; absent on every other chat. */
  readonly anchorMessageId?: string | undefined;
  /**
   * The chat id of the thread this thread was started from, which the Bots
   * list draws it under and its header path names; `null` or absent when it
   * was not started from one.
   */
  readonly originThreadId?: string | null | undefined;
}

/** One chat that goes with a bot, and the host it is on. */
export interface BotGroupMember {
  readonly id: string;
  readonly title: string;
  readonly hostId: string | null;
}

/** A bot's threads and agents that are not archived. */
export interface BotGroup {
  readonly threads: ReadonlyArray<BotGroupMember>;
  /** Started under the bot or under one of its threads, at any depth. */
  readonly agents: ReadonlyArray<BotGroupMember>;
}

/**
 * One chat's state as a single winner: needs you, else working (in a turn or
 * in the background), else failed, else idle. An agent's own state on its
 * row, and how the selected Tasks-list row reads a bot ({@link botSlotState}).
 */
export type TaskChatState =
  | { readonly kind: "needs-you"; readonly reason: NeedsYouReason }
  | { readonly kind: "working"; readonly agents: number }
  /**
   * Its own chat shows the classic per-chat failure: an unread failed turn,
   * or an unread app-local failure.
   */
  | { readonly kind: "failed" }
  | { readonly kind: "idle" };

/**
 * What a bot is doing across its own chat and the workers under it (threads
 * and their workers stay on their own rows): `working` while any is in a turn,
 * else `waiting` while any works only in the background (a command, a monitor,
 * a timer), else `idle`.
 */
export type TaskBotActivity = "working" | "waiting" | "idle";

/**
 * A bot's state as three marks read together, each independent of the
 * others: what it is doing, whether it needs the person, and whether a
 * failure is unread.
 */
export interface TaskBotState {
  readonly activity: TaskBotActivity;
  /**
   * Why the bot or a worker under it waits on the person: the first prompt in
   * the order the bot's own chat, then its workers. `null` when nothing does.
   */
  readonly needsYou: NeedsYouReason | null;
  /**
   * Its own chat or a worker under it shows the classic per-chat failure, each
   * read under its own host. Archived workers are left out.
   */
  readonly failed: boolean;
  /**
   * Its own chat shows the failure, workers aside: what the selected
   * Tasks-list row reads ({@link botSlotState}).
   */
  readonly ownFailed: boolean;
  /**
   * How many distinct workers directly under it work, in a turn or in the
   * background. Read by the selected Tasks-list row alone ({@link botSlotState});
   * a bot's own row shows no count.
   */
  readonly activeWorkers: number;
}

/**
 * A bot's state as the selected Tasks-list row's slots read it, one winner in
 * the order they always have: needs you, else working (in a turn or in the
 * background, with its workers' count), else failed, else idle.
 */
export function botSlotState(state: TaskBotState): TaskChatState {
  if (state.needsYou !== null) {
    return { kind: "needs-you", reason: state.needsYou };
  }
  if (state.activity !== "idle") {
    return { kind: "working", agents: state.activeWorkers };
  }
  if (state.ownFailed) return { kind: "failed" };
  return { kind: "idle" };
}

export interface TaskThreadSummary {
  readonly chat: TaskChatRow;
  readonly botId: string;
  readonly activity: TaskBotActivity;
  /** Activity across child workers under this thread alone (excluding the thread itself). */
  readonly workerActivity: TaskBotActivity;
  readonly needsYou: NeedsYouReason | null;
  /** The thread or a non-archived worker under it has an unread failure. */
  readonly failed: boolean;
  /**
   * The hosts of non-archived child workers under this thread that show a
   * failure (excluding the thread itself). A host-bound thread tab shows a
   * child-worker failure only when its own host is listed here.
   */
  readonly workerFailedHostIds: ReadonlyArray<string>;
  /**
   * The hosts of the thread and its workers that show the failure behind
   * `failed`. A surface bound to one host shows Failed only for a failure
   * under that host.
   */
  readonly failedHostIds: ReadonlyArray<string>;
}

/** Known owners must match; legacy rows may not state one. */
function hasThreadParent(
  thread: TaskChatRow,
  bot: TaskChatRow | undefined,
): boolean {
  return bot !== undefined && threadListedUnderBot(thread, bot);
}

export interface TaskBotSummary {
  /** The first message is visible while its bot record is on its way. */
  readonly opening?: true;
  readonly ordinaryTeamChat?: true;
  readonly chat: TaskChatRow;
  readonly state: TaskBotState;
  /** Newest first. */
  readonly threads: ReadonlyArray<TaskThreadSummary>;
  /**
   * The hosts of the bot's own chat and its direct workers that show the
   * failure behind `state.failed`. A surface bound to one host shows Failed
   * only for a failure under that host.
   */
  readonly failedHostIds: ReadonlyArray<string>;
  /**
   * The bot's archived threads, most recently archived first, each listed as
   * its own row while the panel shows what was archived.
   */
  readonly archivedThreads: ReadonlyArray<TaskChatRow>;
}

/**
 * The open task's row for `chat`, its starter read from the task's record
 * starters (`OpenEpicState.chatRecordStarters`).
 */
export function taskChatRowOf(
  chat: ChatProjection,
  starters: Readonly<Record<string, string>>,
): TaskChatRow {
  return {
    id: chat.id,
    title: chat.title,
    parentId: chat.parentId,
    threadOf: nonEmpty(chat.threadOf),
    chatKind: chat.chatKind ?? null,
    parentKind: chat.parentKind ?? "unconfirmed",
    appearance: chat.appearance,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    archivedAt: chat.archivedAt,
    ownedByViewer: chat.ownedByViewer,
    hostId: chat.hostId,
    userId: chat.userId,
    starterUserId: recordedStarter(starters, chat.userId, chat.hostId, chat.id),
    pendingMove: chat.pendingMove,
    firstMessageAt: chat.firstMessageAt,
    anchorMessageId: chat.anchorMessageId,
    originThreadId: threadOriginOf(chat),
  };
}

/**
 * The id of the thread `chat` was started from; `null` when it was not
 * started from one. The only place the app reads where that is stored: the
 * projection's `originThreadId` (`chatProjectionFromRecord`), for the Bots
 * list and a thread's header path.
 */
function threadOriginOf(chat: ChatProjection): string | null {
  return chat.originThreadId ?? null;
}

/** The starter the task's records hold for an owner's chat; `null` for none. */
export function recordedStarter(
  starters: Readonly<Record<string, string>>,
  ownerUserId: string | null,
  originHostId: string | null,
  chatId: string,
): string | null {
  if (
    ownerUserId === null ||
    ownerUserId.length === 0 ||
    originHostId === null ||
    originHostId.length === 0
  ) {
    return null;
  }
  const key = chatRecordKey(ownerUserId, originHostId, chatId);
  return Object.hasOwn(starters, key) ? starters[key] : null;
}

/** Each chat of the task with a prompt waiting on the person, and why. */
export function needsYouByChat(
  prompts: ReadonlyArray<NeedsYouPrompt>,
  taskId: string,
): ReadonlyMap<string, NeedsYouReason> {
  const byChat = new Map<string, NeedsYouReason>();
  for (const prompt of prompts) {
    if (prompt.epicId !== taskId) continue;
    if (prompt.chatId === null || byChat.has(prompt.chatId)) continue;
    byChat.set(prompt.chatId, prompt.reason);
  }
  return byChat;
}

/**
 * The task's bots, in the order they were added, each with its state and the
 * threads branched from it.
 *
 * A bot's agents are the agent chats under it. A thread's agents are that
 * thread's, and stay on the thread's own summary rather than aggregating up to
 * its bot; a chat a person started under another chat is a bot of its own, not
 * one of its agents.
 */
export function summarizeTaskBots(
  input: TaskBotsInput,
): ReadonlyArray<TaskBotSummary> {
  return summarize(
    input,
    botsForPane(
      input.chats.map((chat) => classifiableChat(chat)),
      input.census,
    ).map(({ id }) => id),
  );
}

/**
 * The workers that still have threads from when they were bots, read as
 * {@link summarizeTaskBots} reads a bot, each with those threads.
 */
export function summarizeWorkersWithThreads(
  input: TaskBotsInput,
): ReadonlyArray<TaskBotSummary> {
  const { chats, census } = input;
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  const workerIds = chats.flatMap((thread) => {
    const parent =
      thread.threadOf === null ? undefined : byId.get(thread.threadOf);
    return parent !== undefined &&
      settledTaskChatRole(classifiableChat(thread), census) === "thread" &&
      threadStandsUnderWorker(thread, parent, census)
      ? [parent.id]
      : [];
  });
  return workerIds.length === 0
    ? NO_WORKERS
    : summarize(input, [...new Set(workerIds)]);
}

const NO_WORKERS: ReadonlyArray<TaskBotSummary> = [];

interface TaskBotsInput {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly census: TaskChatCensus;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /**
   * The classic per-chat failure of the task's chats, by `chatFailureKey`
   * of each chat's host and id (`useChatFailures`).
   */
  readonly failures: ReadonlyMap<string, boolean>;
}

/** Each of `headIds`, a bot or a worker with threads, as its rows read it. */
function summarize(
  input: TaskBotsInput,
  headIds: ReadonlyArray<string>,
): ReadonlyArray<TaskBotSummary> {
  const { census } = input;
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const roles = new Map(
    input.chats.map((chat) => [chat.id, roleOf(chat, census)]),
  );
  const threadIds = new Set(
    input.chats
      .filter((chat) => roles.get(chat.id) === "thread")
      .map((chat) => chat.id),
  );
  const children = childrenByParent(
    input.chats.filter((chat) => roles.get(chat.id) === "agent"),
  );
  const subtreeOf = (rootId: string): ReadonlyArray<string> =>
    agentSubtree(rootId, children);
  const archivedThreads = archivedThreadsByBot(input.chats, census);
  // Read under each chat's own host; a chat with no host shows none. No key is
  // built while nothing failed: every agent start or stop comes through here.
  const anyFailed = [...input.failures.values()].includes(true);
  const failedIds = new Set(
    (anyFailed ? input.chats : [])
      .filter(
        (chat) =>
          chat.hostId !== null &&
          input.failures.get(chatFailureKey(chat.hostId, chat.id)) === true,
      )
      .map((chat) => chat.id),
  );
  const threadsByBot = new Map<string, TaskChatRow[]>();
  for (const thread of input.chats) {
    if (
      thread.threadOf === null ||
      thread.archivedAt !== null ||
      !threadIds.has(thread.id) ||
      !hasThreadParent(thread, byId.get(thread.threadOf))
    ) {
      continue;
    }
    const list = threadsByBot.get(thread.threadOf);
    if (list === undefined) threadsByBot.set(thread.threadOf, [thread]);
    else list.push(thread);
  }
  const summaries: TaskBotSummary[] = [];
  for (const headId of headIds) {
    const chat = byId.get(headId);
    if (chat === undefined) continue;
    const threads = (threadsByBot.get(chat.id) ?? [])
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map((thread): TaskThreadSummary => {
        const agentIds = subtreeOf(thread.id);
        const ids = [thread.id, ...agentIds];
        const threadWorkers = agentsUnder([thread.id], children, byId).map(
          (worker) => worker.chat,
        );
        const threadFailedWorkers = threadWorkers.filter((entry) =>
          failedIds.has(entry.id),
        );
        const threadFailedChats = failedIds.has(thread.id)
          ? [thread, ...threadFailedWorkers]
          : threadFailedWorkers;
        return {
          chat: thread,
          botId: chat.id,
          activity: runActivity(ids, input.activity),
          workerActivity: runActivity(agentIds, input.activity),
          needsYou: firstNeedsYou(ids, input.needsYou),
          failed: threadFailedChats.length > 0,
          workerFailedHostIds: uniqueHostIds(threadFailedWorkers),
          failedHostIds: uniqueHostIds(threadFailedChats),
        };
      });
    // Only the bot's own workers (not those under a thread), any depth, each
    // once, an archived one left out with everything under it.
    const workers = agentsUnder([chat.id], children, byId).map(
      (worker) => worker.chat,
    );
    const failedChats = [chat, ...workers].filter((entry) =>
      failedIds.has(entry.id),
    );
    summaries.push({
      ...(census.ordinaryTeamChatIds?.has(chat.id)
        ? { ordinaryTeamChat: true }
        : {}),
      chat,
      state: botState(
        { id: chat.id, agentIds: subtreeOf(chat.id) },
        {
          ...input,
          failedIds,
          workersFailed: workers.some((worker) => failedIds.has(worker.id)),
        },
      ),
      threads,
      archivedThreads: archivedThreads.get(chat.id) ?? [],
      failedHostIds: uniqueHostIds(failedChats),
    });
  }
  return summaries;
}

/**
 * `bots` with each bot's threads cut to those someone has written in
 * (`threadWritten`).
 */
export function writtenThreadsOnly(
  bots: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskBotSummary> {
  return bots.map((bot) => ({
    ...bot,
    threads: bot.threads.filter((thread) => threadWritten(thread.chat)),
  }));
}

/**
 * `bots` with `next` in the place of `held`, the same chat's earlier row. A
 * title, a look and the time of the last change only show on the chat's own
 * line. `null` when the change can move more than that line, so the bots have
 * to be derived again.
 */
export function summariesWithRow(
  bots: ReadonlyArray<TaskBotSummary>,
  held: TaskChatRow,
  next: TaskChatRow,
): ReadonlyArray<TaskBotSummary> | null {
  const { title, appearance, updatedAt } = held;
  const line = { ...next, title, appearance, updatedAt };
  if (keepHeldValues(held, line) !== held) return null;
  const lists = (bot: TaskBotSummary): boolean =>
    bot.chat.id === next.id || bot.chat.id === next.threadOf;
  const listing = bots.filter(lists);
  if (listing.length === 0) return bots;
  if (listing.some((bot) => movesThread(bot.threads, held, next))) return null;
  const inPlace = (chat: TaskChatRow): TaskChatRow =>
    chat.id === next.id ? next : chat;
  return bots.map((bot) =>
    lists(bot)
      ? {
          ...bot,
          chat: inPlace(bot.chat),
          threads: bot.threads.map((thread) =>
            thread.chat.id === next.id ? { ...thread, chat: next } : thread,
          ),
          archivedThreads: bot.archivedThreads.map(inPlace),
        }
      : bot,
  );
}

/**
 * Whether `next` can take another place among `threads`, which are listed
 * newest first, and those of the same time in the chats' order.
 */
function movesThread(
  threads: ReadonlyArray<TaskThreadSummary>,
  held: TaskChatRow,
  next: TaskChatRow,
): boolean {
  if (next.updatedAt === held.updatedAt) return false;
  const index = threads.findIndex(({ chat }) => chat.id === next.id);
  if (index === -1) return false;
  return threads.some(({ chat }, at) =>
    at < index
      ? chat.updatedAt <= next.updatedAt
      : at > index && chat.updatedAt >= next.updatedAt,
  );
}

/** One of a bot's agents, as the Agents tab lists it. */
export interface TaskAgentRow {
  readonly chat: TaskChatRow;
  /**
   * How deep it sits under its bot: 0 for one started by the bot or by one of
   * its threads, 1 for one started by such an agent, and so on.
   */
  readonly depth: number;
  /** Its own state; an agent has no agents counted on its row. */
  readonly state: TaskChatState;
}

/** A bot and its agents that are not archived, running or finished. */
export interface TaskBotAgents {
  readonly bot: TaskChatRow;
  /** Depth first, each agent's own agents after it, oldest first among siblings. */
  readonly agents: ReadonlyArray<TaskAgentRow>;
}

/**
 * The agents of each of `bots`, as {@link summarizeTaskBots} counts them: the
 * agent chats started under the bot or under one of its threads, at any depth,
 * by the same reading of each chat's role. An archived agent is left out with
 * everything under it.
 */
export function taskBotAgents(input: {
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /** As {@link summarizeTaskBots} takes them, by `chatFailureKey`. */
  readonly failures: ReadonlyMap<string, boolean>;
}): ReadonlyArray<TaskBotAgents> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const agentRows = input.chats
    .filter((chat) => roleOf(chat, census) === "agent")
    .sort((left, right) => left.createdAt - right.createdAt);
  const children = childrenByParent(agentRows);
  const threadIdsByBot = new Map<string, string[]>();
  for (const chat of input.chats) {
    if (chat.threadOf === null || chat.archivedAt !== null) continue;
    if (roleOf(chat, census) !== "thread") continue;
    if (!hasThreadParent(chat, byId.get(chat.threadOf))) continue;
    const list = threadIdsByBot.get(chat.threadOf);
    if (list === undefined) threadIdsByBot.set(chat.threadOf, [chat.id]);
    else list.push(chat.id);
  }
  return input.bots.map(({ chat: bot }) => ({
    bot,
    agents: agentsUnder(
      [bot.id, ...(threadIdsByBot.get(bot.id) ?? [])],
      children,
      byId,
    ).map(({ chat, depth }) => ({
      chat,
      depth,
      state: agentStateOf(chat, input),
    })),
  }));
}

/**
 * The workers a bot's chat or a thread's lists above its message box: for a
 * bot, the agents started under it or under any of its threads, as
 * {@link taskBotAgents} groups them; for a thread, the agents started under
 * that thread alone. Any depth, each once, an archived agent left out with
 * everything under it. None for an archived chat, or for a chat that is
 * neither a bot nor a thread.
 */
export function chatWorkerRows(input: {
  readonly chatId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): ReadonlyArray<TaskChatRow> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const own = byId.get(input.chatId);
  if (own === undefined || own.archivedAt !== null) return [];
  const role = roleOf(own, census);
  if (role !== "bot" && role !== "thread") return [];
  const rootIds =
    role === "thread"
      ? [own.id]
      : [
          own.id,
          ...input.chats
            .filter(
              (chat) =>
                chat.threadOf === own.id &&
                chat.archivedAt === null &&
                roleOf(chat, census) === "thread",
            )
            .map((chat) => chat.id),
        ];
  const children = childrenByParent(
    input.chats
      .filter((chat) => roleOf(chat, census) === "agent")
      .sort((left, right) => left.createdAt - right.createdAt),
  );
  return agentsUnder(rootIds, children, byId).map(({ chat }) => chat);
}

/** The workers started under one bot or thread row, its threads' workers aside. */
export interface RowWorkers {
  /** Not archived, oldest first, each worker's own workers after it. */
  readonly live: ReadonlyArray<TaskChatRow>;
  /** Archived, or under an archived worker; most recently archived first. */
  readonly archived: ReadonlyArray<TaskChatRow>;
}

/**
 * Each row of `rowIds` (a bot's chat or a thread's) with the workers started
 * under it alone, at any depth, each once. A worker under an archived one is
 * listed as archived with it, as every list of live workers leaves it out.
 */
export function workersByRow(input: {
  readonly rowIds: ReadonlyArray<string>;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): ReadonlyMap<string, RowWorkers> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const children = childrenByParent(
    input.chats
      .filter((chat) => roleOf(chat, census) === "agent")
      .sort((left, right) => left.createdAt - right.createdAt),
  );
  const archivedAtOf = (chat: TaskChatRow): number =>
    chat.archivedAt ?? chat.updatedAt;
  return new Map(
    input.rowIds.map((rowId) => {
      const live: TaskChatRow[] = [];
      const archived: TaskChatRow[] = [];
      const seen = new Set<string>([rowId]);
      const visit = (parentId: string, underArchived: boolean): void => {
        for (const id of children.get(parentId) ?? []) {
          const chat = byId.get(id);
          if (chat === undefined || seen.has(id)) continue;
          seen.add(id);
          const set = underArchived || chat.archivedAt !== null;
          (set ? archived : live).push(chat);
          visit(id, set);
        }
      };
      visit(rowId, false);
      archived.sort(
        (left, right) =>
          archivedAtOf(right) - archivedAtOf(left) ||
          left.id.localeCompare(right.id),
      );
      return [rowId, { live, archived }];
    }),
  );
}

/**
 * The agents under `rootIds`, depth first, each agent's own agents after it:
 * each once, an archived agent left out with everything under it.
 */
function agentsUnder(
  rootIds: ReadonlyArray<string>,
  children: ReadonlyMap<string, ReadonlyArray<string>>,
  byId: ReadonlyMap<string, TaskChatRow>,
): ReadonlyArray<{ readonly chat: TaskChatRow; readonly depth: number }> {
  const found: { readonly chat: TaskChatRow; readonly depth: number }[] = [];
  const seen = new Set<string>(rootIds);
  const visit = (parentId: string, depth: number): void => {
    for (const id of children.get(parentId) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const chat = byId.get(id);
      if (chat === undefined || chat.archivedAt !== null) continue;
      found.push({ chat, depth });
      visit(id, depth + 1);
    }
  };
  for (const rootId of rootIds) visit(rootId, 0);
  return found;
}

/** An agent's own state: needs you, else working, else failed, else idle. */
function agentStateOf(
  chat: TaskChatRow,
  input: {
    readonly activity: EpicAgentActivity;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
    readonly failures: ReadonlyMap<string, boolean>;
  },
): TaskChatState {
  const reason = input.needsYou.get(chat.id);
  if (reason !== undefined) return { kind: "needs-you", reason };
  if (input.activity.working.has(chat.id)) {
    return { kind: "working", agents: 0 };
  }
  if (
    chat.hostId !== null &&
    input.failures.get(chatFailureKey(chat.hostId, chat.id)) === true
  ) {
    return { kind: "failed" };
  }
  return { kind: "idle" };
}

/**
 * The task's agents that are not archived and that no group of `placed`
 * lists: an agent under an archived bot, under an artifact's chat, or whose
 * parent is not among the task's chats. Oldest first, each at depth 0.
 */
export function taskAgentsOutsideBots(input: {
  readonly placed: ReadonlyArray<TaskBotAgents>;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  readonly failures: ReadonlyMap<string, boolean>;
}): ReadonlyArray<TaskAgentRow> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const placed = new Set(
    input.placed.flatMap((group) => group.agents.map((row) => row.chat.id)),
  );
  return input.chats
    .filter(
      (chat) =>
        chat.archivedAt === null &&
        !placed.has(chat.id) &&
        roleOf(chat, census) === "agent",
    )
    .sort((left, right) => left.createdAt - right.createdAt)
    .map((chat) => ({ chat, depth: 0, state: agentStateOf(chat, input) }));
}

/** A removed bot, and the archived threads branched from it. */
export interface ArchivedTaskBot {
  readonly chat: TaskChatRow;
  /** Most recently archived first, each its own row. */
  readonly threads: ReadonlyArray<TaskChatRow>;
}

/**
 * Whether an archived bot is listed: its host states a message
 * was sent in it, or it has a name. A bot is made with no name unless the call
 * that made it gave one, so a bot with neither was never used.
 */
function wasUsed(chat: TaskChatRow): boolean {
  return chat.firstMessageAt !== null || chat.title.length > 0;
}

/**
 * The task's archived bots that were used, or that have an archived thread
 * listed under them, most recently archived first.
 */
export function archivedTaskBots(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): ReadonlyArray<ArchivedTaskBot> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const threadsByBot = archivedThreadsByBot(input.chats, census);
  const archived: { readonly chat: TaskChatRow; readonly at: number }[] = [];
  for (const chat of input.chats) {
    if (chat.archivedAt === null) continue;
    if (!wasUsed(chat) && !threadsByBot.has(chat.id)) continue;
    // A terminal agent the host is still converting is no bot yet, archived
    // or not; its id stays in the census above, for its children. Nor is a
    // chat whose parent's kind is not confirmed yet.
    if (
      chat.pendingMove ||
      awaitsParentKind(classifiableChat(chat)) ||
      roleOf(chat, census) !== "bot"
    )
      continue;
    archived.push({ chat, at: chat.archivedAt });
  }
  return archived
    .sort((left, right) => right.at - left.at)
    .map(({ chat }) => ({
      chat,
      threads: threadsByBot.get(chat.id) ?? [],
    }));
}

/**
 * A bot's threads and the agents started under it or under one of its
 * threads (the subtree {@link summarizeTaskBots} counts as the bot's agents),
 * those that are not archived.
 */
export function botGroup(input: {
  readonly botId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): BotGroup {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const bot = input.chats.find((chat) => chat.id === input.botId);
  const threads = input.chats.filter(
    (chat) =>
      chat.threadOf === input.botId &&
      (bot === undefined || hasThreadParent(chat, bot)) &&
      roleOf(chat, census) === "thread",
  );
  const children = childrenByParent(
    input.chats.filter((chat) => roleOf(chat, census) === "agent"),
  );
  const agentIds = new Set(
    [input.botId, ...threads.map((thread) => thread.id)].flatMap((id) =>
      agentSubtree(id, children),
    ),
  );
  const member = (row: BotGroupMember): BotGroupMember => ({
    id: row.id,
    title: row.title,
    hostId: row.hostId,
  });
  return {
    threads: threads.filter((thread) => thread.archivedAt === null).map(member),
    agents: input.chats
      .filter((chat) => agentIds.has(chat.id) && chat.archivedAt === null)
      .map(member),
  };
}

/**
 * Each bot's archived threads, by the bot's id, most recently archived
 * first: every one, titled or not, as the panel lists them while it shows
 * what was archived. A thread is read as the live list reads one, settled
 * and a thread by its role, so neither an agent that states a parent bot nor
 * a chat the host is still moving is listed.
 */
function archivedThreadsByBot(
  chats: ReadonlyArray<TaskChatRow>,
  census: TaskChatCensus,
): ReadonlyMap<string, ReadonlyArray<TaskChatRow>> {
  const byBot = new Map<string, TaskChatRow[]>();
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  for (const chat of chats) {
    if (chat.threadOf === null || chat.archivedAt === null) continue;
    if (settledTaskChatRole(classifiableChat(chat), census) !== "thread") {
      continue;
    }
    if (!hasThreadParent(chat, byId.get(chat.threadOf))) continue;
    const list = byBot.get(chat.threadOf);
    if (list === undefined) byBot.set(chat.threadOf, [chat]);
    else list.push(chat);
  }
  for (const list of byBot.values()) {
    list.sort(
      (left, right) => (right.archivedAt ?? 0) - (left.archivedAt ?? 0),
    );
  }
  return byBot;
}

/**
 * The threads of the bot `botId` a thread's header path can name, in the
 * order of `chats`: each the Bots list lists under that bot, a written one
 * that is not archived or an archived one, whoever started it, and the
 * thread `threadId` itself. None while the bot is not listed. Where each sits
 * is the list's own rule (`threadDisplayParents`), so an archived thread,
 * which the list draws apart, can still be named above a thread it started.
 */
export function threadPathCandidates(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly census: TaskChatCensus;
  readonly botId: string;
  readonly threadId: string;
}): ReadonlyArray<TaskChatRow> {
  const { census, botId, threadId } = input;
  const bot = input.chats.find((chat) => chat.id === botId);
  if (
    bot === undefined ||
    bot.archivedAt !== null ||
    !isSettledBot(classifiableChat(bot), census)
  ) {
    return [];
  }
  return input.chats.filter((chat) => {
    if (chat.threadOf !== botId || !hasThreadParent(chat, bot)) return false;
    if (chat.id === threadId) return true;
    if (chat.archivedAt !== null) {
      return settledTaskChatRole(classifiableChat(chat), census) === "thread";
    }
    return roleOf(chat, census) === "thread" && threadWritten(chat);
  });
}

/** Threads whose bot is not among `bots` stay out. */
export function threadsOf(
  bots: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskThreadSummary> {
  return bots.flatMap((bot) => bot.threads);
}

/** A chat a bot runs in, its own or a thread, and the agents under it. */
interface BotRun {
  readonly id: string;
  readonly agentIds: ReadonlyArray<string>;
}

/**
 * A bot's state across its own chat and the workers directly under it, each
 * mark read on its own: it works while any of them is in a turn, waits while
 * any works only in the background, needs the person when any of them does
 * (its own chat first), and has failed while its own chat or a worker under it
 * shows the classic failure, whatever it is doing. Its own chat alone is kept
 * apart as `ownFailed`. Threads and their workers are excluded and stay on
 * each {@link TaskThreadSummary}.
 */
function botState(
  bot: BotRun,
  input: {
    readonly activity: EpicAgentActivity;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
    readonly failedIds: ReadonlySet<string>;
    /** Whether a worker under the bot shows the failure. */
    readonly workersFailed: boolean;
  },
): TaskBotState {
  const ids = [bot.id, ...bot.agentIds];
  const needsYou = firstNeedsYou(ids, input.needsYou);
  const activity = runActivity(ids, input.activity);
  const activeWorkers = new Set(
    bot.agentIds.filter((id) => input.activity.working.has(id)),
  ).size;
  const ownFailed = input.failedIds.has(bot.id);
  return {
    activity,
    needsYou,
    failed: ownFailed || input.workersFailed,
    ownFailed,
    activeWorkers,
  };
}

function firstNeedsYou(
  ids: ReadonlyArray<string>,
  needsYou: ReadonlyMap<string, NeedsYouReason>,
): NeedsYouReason | null {
  for (const id of ids) {
    const reason = needsYou.get(id);
    if (reason !== undefined) return reason;
  }
  return null;
}

function uniqueHostIds(
  chats: ReadonlyArray<Pick<TaskChatRow, "hostId">>,
): ReadonlyArray<string> {
  return [
    ...new Set(
      chats.flatMap((entry) => (entry.hostId === null ? [] : [entry.hostId])),
    ),
  ];
}

/** Working while any of `ids` is in a turn, else waiting while any works. */
function runActivity(
  ids: ReadonlyArray<string>,
  activity: EpicAgentActivity,
): TaskBotActivity {
  if (ids.some((id) => activity.turn.has(id))) return "working";
  if (ids.some((id) => activity.working.has(id))) return "waiting";
  return "idle";
}

function roleOf(chat: TaskChatRow, census: TaskChatCensus): TaskChatRole {
  return classifyTaskChat(classifiableChat(chat), census);
}

function childrenByParent(
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const children = new Map<string, string[]>();
  const add = (parentId: string | null, id: string): void => {
    if (parentId === null) return;
    const list = children.get(parentId);
    if (list === undefined) children.set(parentId, [id]);
    else list.push(id);
  };
  for (const chat of chats) add(chat.parentId, chat.id);
  return children;
}

function agentSubtree(
  rootId: string,
  children: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyArray<string> {
  const found: string[] = [];
  const seen = new Set<string>([rootId]);
  const queue = [...(children.get(rootId) ?? [])];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    found.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return found;
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value.length === 0 ? null : value;
}
