import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import {
  threadListedUnderBot,
  threadWritten,
} from "@/components/task-bots/chat-authority";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  settledTaskChatRole,
  type TaskChatCensus,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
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
}

/** One chat that goes with a bot, and the host it is on. */
export interface BotGroupMember {
  readonly id: string;
  readonly title: string;
  readonly hostId: string | null;
}

/** A bot's threads and agents, in one archive state. */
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
   * Its chat or a thread shows the classic per-chat failure: an unread
   * failed turn, or an unread app-local failure.
   */
  | { readonly kind: "failed" }
  | { readonly kind: "idle" };

/**
 * What a bot is doing across its own chat, its threads and every worker
 * under them: `working` while any is in a turn, else `waiting` while any
 * works only in the background (a command, a monitor, a timer), else `idle`.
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
   * Why the bot, a thread of it or a worker under them waits on the person:
   * the first prompt in the order the bot's own chat, its workers, then each
   * thread and its workers. `null` when nothing does.
   */
  readonly needsYou: NeedsYouReason | null;
  /**
   * Its own chat, a thread, or a worker under them shows the classic per-chat
   * failure, each read under its own host. The workers are those its chat
   * lists above the box ({@link chatWorkerRows}), not archived.
   */
  readonly failed: boolean;
  /**
   * Its own chat or a thread shows the failure, workers aside: what the
   * selected Tasks-list row reads ({@link botSlotState}).
   */
  readonly ownFailed: boolean;
  /**
   * How many distinct workers under it work, in a turn or in the background.
   * Read by the selected Tasks-list row alone ({@link botSlotState}); a bot's
   * own row shows no count.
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
  readonly working: boolean;
  readonly needsYou: boolean;
}

/** Known authorities must match; legacy rows may not state their identity. */
function hasThreadParent(
  thread: TaskChatRow,
  bot: TaskChatRow | undefined,
): boolean {
  return bot !== undefined && threadListedUnderBot(thread, bot);
}

export interface TaskBotSummary {
  /** The first message is visible while its bot record is on its way. */
  readonly opening?: true;
  readonly chat: TaskChatRow;
  readonly state: TaskBotState;
  /** Newest first. */
  readonly threads: ReadonlyArray<TaskThreadSummary>;
  /** The bot's archived threads, which Restore brings back. */
  readonly archivedThreadIds: ReadonlyArray<string>;
  /**
   * The hosts of the bot's own chat, its threads and its workers that show
   * the failure behind `state.failed`, read over every thread it counts,
   * before the threads nobody has written in are left out of `threads`. A
   * surface bound to one host shows Failed only for a failure under that
   * host.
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
  };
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
 * A bot's agents are the agent chats under it. A thread's
 * agents are that thread's, and show on the thread's row as well as in its
 * bot's state; a chat a person started under another chat is a bot of its
 * own, not one of its agents.
 */
export function summarizeTaskBots(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /**
   * The classic per-chat failure of the task's chats, by `chatFailureKey`
   * of each chat's host and id (`useChatFailures`).
   */
  readonly failures: ReadonlyMap<string, boolean>;
}): ReadonlyArray<TaskBotSummary> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
    uncheckedChatIds: input.uncheckedChatIds,
  });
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
  const bots = botsForPane(
    input.chats.map((chat) => classifiableChat(chat)),
    census,
  );
  const archivedThreads = archivedThreadsByBot(input.chats, census);
  // Read under each chat's own host; a chat with no host shows none.
  const failedIds = new Set(
    input.chats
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
  for (const bot of bots) {
    const chat = byId.get(bot.id);
    if (chat === undefined) continue;
    const threads = (threadsByBot.get(chat.id) ?? [])
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map((thread) => {
        const run: BotRun = { id: thread.id, agentIds: subtreeOf(thread.id) };
        const ids = [run.id, ...run.agentIds];
        const summary: TaskThreadSummary = {
          chat: thread,
          botId: chat.id,
          working: ids.some((id) => input.activity.working.has(id)),
          needsYou: ids.some((id) => input.needsYou.has(id)),
        };
        return { summary, run };
      });
    const runChats = [chat, ...threads.map((thread) => thread.summary.chat)];
    // The workers its chat lists: under it or a thread, any depth, each
    // once, an archived one left out with everything under it.
    const workers = agentsUnder(
      runChats.map((run) => run.id),
      children,
      byId,
    ).map((worker) => worker.chat);
    const failedChats = [...runChats, ...workers].filter((entry) =>
      failedIds.has(entry.id),
    );
    summaries.push({
      chat,
      state: botState(
        { id: chat.id, agentIds: subtreeOf(chat.id) },
        threads.map((thread) => thread.run),
        {
          ...input,
          failedIds,
          workersFailed: workers.some((worker) => failedIds.has(worker.id)),
        },
      ),
      threads: threads.map((thread) => thread.summary),
      archivedThreadIds: (archivedThreads.get(chat.id) ?? []).map(
        (thread) => thread.id,
      ),
      archivedThreads: archivedThreads.get(chat.id) ?? [],
      failedHostIds: [
        ...new Set(
          failedChats.flatMap((entry) =>
            entry.hostId === null ? [] : [entry.hostId],
          ),
        ),
      ],
    });
  }
  return summaries;
}

/**
 * `bots` with each bot's threads cut to those someone has written in
 * (`threadWritten`). Its agents have already counted toward its bot's state.
 */
export function writtenThreadsOnly(
  bots: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskBotSummary> {
  return bots.map((bot) => ({
    ...bot,
    threads: bot.threads.filter((thread) => threadWritten(thread.chat)),
  }));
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
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /** As {@link summarizeTaskBots} takes them, by `chatFailureKey`. */
  readonly failures: ReadonlyMap<string, boolean>;
}): ReadonlyArray<TaskBotAgents> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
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
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): ReadonlyArray<TaskChatRow> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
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
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  readonly failures: ReadonlyMap<string, boolean>;
}): ReadonlyArray<TaskAgentRow> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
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
  readonly threadIds: ReadonlyArray<string>;
  /** The same threads, most recently archived first, each its own row. */
  readonly threads: ReadonlyArray<TaskChatRow>;
  /** Its archived agents, which Restore brings back with it. */
  readonly agents: ReadonlyArray<BotGroupMember>;
}

/**
 * Whether an archived bot is offered for restore: its host states a message
 * was sent in it, or it has a name. A bot is made with no name unless the call
 * that made it gave one, so a bot with neither was never used.
 */
function restorable(chat: TaskChatRow): boolean {
  return chat.firstMessageAt !== null || chat.title.length > 0;
}

/**
 * The task's archived bots that were used, or that have an archived thread
 * listed under them, most recently archived first.
 */
export function archivedTaskBots(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): ReadonlyArray<ArchivedTaskBot> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const threadsByBot = archivedThreadsByBot(input.chats, census);
  const archived: { readonly chat: TaskChatRow; readonly at: number }[] = [];
  for (const chat of input.chats) {
    if (chat.archivedAt === null) continue;
    if (!restorable(chat) && !threadsByBot.has(chat.id)) continue;
    // A terminal agent the host is still converting is no bot yet, archived
    // or not; its id stays in the census above, for its children.
    if (chat.pendingMove || roleOf(chat, census) !== "bot") continue;
    archived.push({ chat, at: chat.archivedAt });
  }
  const archivedIds = new Set(archived.map(({ chat }) => chat.id));
  const agentsByBot = archivedAgentsByBot(input.chats, census, archivedIds);
  return archived
    .sort((left, right) => right.at - left.at)
    .map(({ chat }) => ({
      chat,
      threadIds: (threadsByBot.get(chat.id) ?? []).map((thread) => thread.id),
      threads: threadsByBot.get(chat.id) ?? [],
      agents: agentsByBot.get(chat.id) ?? [],
    }));
}

/** Archived agents retain chat order, including those below live ancestors. */
function archivedAgentsByBot(
  chats: ReadonlyArray<TaskChatRow>,
  census: TaskChatCensus,
  archivedIds: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyArray<BotGroupMember>> {
  const children = childrenByParent(
    chats.filter((chat) => roleOf(chat, census) === "agent"),
  );
  const roots = new Map<string, string>();
  for (const id of archivedIds) roots.set(id, id);
  for (const chat of chats) {
    if (
      chat.threadOf !== null &&
      archivedIds.has(chat.threadOf) &&
      roleOf(chat, census) === "thread"
    ) {
      roots.set(chat.id, chat.threadOf);
    }
  }
  const ownerByAgent = new Map<string, string>();
  for (const [rootId, botId] of roots) {
    const queue = [...(children.get(rootId) ?? [])];
    for (let index = 0; index < queue.length; index += 1) {
      const id = queue[index];
      if (ownerByAgent.has(id)) continue;
      ownerByAgent.set(id, botId);
      queue.push(...(children.get(id) ?? []));
    }
  }
  const agentsByBot = new Map<string, BotGroupMember[]>();
  for (const chat of chats) {
    const botId = ownerByAgent.get(chat.id);
    if (botId === undefined || chat.archivedAt === null) continue;
    const member: BotGroupMember = {
      id: chat.id,
      title: chat.title,
      hostId: chat.hostId,
    };
    const agents = agentsByBot.get(botId);
    if (agents === undefined) agentsByBot.set(botId, [member]);
    else agents.push(member);
  }
  return agentsByBot;
}

/**
 * A bot's threads and the agents started under it or under one of its
 * threads (the subtree {@link summarizeTaskBots} counts as the bot's agents):
 * the archived ones when `archived` is true, else the ones that are not.
 */
export function botGroup(input: {
  readonly botId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly archived: boolean;
}): BotGroup {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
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
  const inState = (archivedAt: number | null): boolean =>
    (archivedAt !== null) === input.archived;
  const member = (row: BotGroupMember): BotGroupMember => ({
    id: row.id,
    title: row.title,
    hostId: row.hostId,
  });
  return {
    threads: threads.filter((thread) => inState(thread.archivedAt)).map(member),
    agents: input.chats
      .filter((chat) => agentIds.has(chat.id) && inState(chat.archivedAt))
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

/** Threads whose bot is not among the task's bots stay out. */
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
 * A bot's state across its own chat, its threads and every worker under
 * them, each mark read on its own: it works while any of them is in a turn,
 * waits while any works only in the background, needs the person when any
 * of them does (its own chat first), and has failed while its own chat, a
 * thread or a worker it lists shows the classic failure, whatever it is
 * doing. Its own chat and threads alone are kept apart as `ownFailed`.
 */
function botState(
  bot: BotRun,
  threads: ReadonlyArray<BotRun>,
  input: {
    readonly activity: EpicAgentActivity;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
    readonly failedIds: ReadonlySet<string>;
    /** Whether a worker its chat lists shows the failure. */
    readonly workersFailed: boolean;
  },
): TaskBotState {
  const runs = [bot, ...threads];
  const ids = runs.flatMap((run) => [run.id, ...run.agentIds]);
  let needsYou: NeedsYouReason | null = null;
  for (const id of ids) {
    const reason = input.needsYou.get(id);
    if (reason !== undefined) {
      needsYou = reason;
      break;
    }
  }
  const activity = runActivity(ids, input.activity);
  // Each working worker counts once, wherever it runs.
  const activeWorkers = new Set(
    runs
      .flatMap((run) => run.agentIds)
      .filter((id) => input.activity.working.has(id)),
  ).size;
  const ownFailed = runs.some((run) => input.failedIds.has(run.id));
  return {
    activity,
    needsYou,
    failed: ownFailed || input.workersFailed,
    ownFailed,
    activeWorkers,
  };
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
