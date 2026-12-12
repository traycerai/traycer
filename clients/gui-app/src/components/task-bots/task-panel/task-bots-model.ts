import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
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
  /** See {@link ChatProjection.pendingMove}. */
  readonly pendingMove: boolean;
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

export type TaskBotState =
  | { readonly kind: "needs-you"; readonly reason: NeedsYouReason }
  | { readonly kind: "working"; readonly agents: number }
  /**
   * Its chat or a thread shows the classic per-chat failure: an unread
   * failed turn, or an unread app-local failure.
   */
  | { readonly kind: "failed" }
  | { readonly kind: "idle" };

export interface TaskThreadSummary {
  readonly chat: TaskChatRow;
  readonly botId: string;
  readonly working: boolean;
  readonly needsYou: boolean;
}

export interface TaskBotSummary {
  readonly chat: TaskChatRow;
  readonly state: TaskBotState;
  /** Newest first. */
  readonly threads: ReadonlyArray<TaskThreadSummary>;
  /** The bot's archived threads that were used, which Restore brings back. */
  readonly archivedThreadIds: ReadonlyArray<string>;
}

export function taskChatRowOf(chat: ChatProjection): TaskChatRow {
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
    pendingMove: chat.pendingMove,
  };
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
  const archivedThreadIds = archivedThreadIdsByBot(input.chats);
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
      !threadIds.has(thread.id)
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
    summaries.push({
      chat,
      state: botState(
        { id: chat.id, agentIds: subtreeOf(chat.id) },
        threads.map((thread) => thread.run),
        { ...input, failedIds },
      ),
      threads: threads.map((thread) => thread.summary),
      archivedThreadIds: archivedThreadIds.get(chat.id) ?? [],
    });
  }
  return summaries;
}

/**
 * `bots` with each bot's threads cut to those someone has written in. A thread
 * is made untitled and its first message titles it, so one with no title that
 * did not branch from a message (`anchoredIds`) has nothing in it yet. Its
 * agents have already counted toward its bot's state.
 */
export function writtenThreadsOnly(
  bots: ReadonlyArray<TaskBotSummary>,
  anchoredIds: ReadonlySet<string>,
): ReadonlyArray<TaskBotSummary> {
  return bots.map((bot) => ({
    ...bot,
    threads: bot.threads.filter(
      (thread) =>
        thread.chat.title.length > 0 || anchoredIds.has(thread.chat.id),
    ),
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
  readonly state: TaskBotState;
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
    const list = threadIdsByBot.get(chat.threadOf);
    if (list === undefined) threadIdsByBot.set(chat.threadOf, [chat.id]);
    else list.push(chat.id);
  }
  const stateOf = (chat: TaskChatRow): TaskBotState =>
    agentStateOf(chat, input);
  return input.bots.map(({ chat: bot }) => {
    const agents: TaskAgentRow[] = [];
    const seen = new Set<string>([bot.id]);
    const visit = (parentId: string, depth: number): void => {
      for (const id of children.get(parentId) ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const chat = byId.get(id);
        if (chat === undefined || chat.archivedAt !== null) continue;
        agents.push({ chat, depth, state: stateOf(chat) });
        visit(id, depth + 1);
      }
    };
    for (const rootId of [bot.id, ...(threadIdsByBot.get(bot.id) ?? [])]) {
      visit(rootId, 0);
    }
    return { bot, agents };
  });
}

/** An agent's own state: needs you, else working, else failed, else idle. */
function agentStateOf(
  chat: TaskChatRow,
  input: {
    readonly activity: EpicAgentActivity;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
    readonly failures: ReadonlyMap<string, boolean>;
  },
): TaskBotState {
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
  /** Its archived agents, which Restore brings back with it. */
  readonly agents: ReadonlyArray<BotGroupMember>;
}

/**
 * Whether anyone wrote in an archived chat. A bot added to a task or a thread
 * is made untitled and its first message titles it, so one with no title was
 * never used and is not offered for restore.
 */
function restorable(chat: TaskChatRow): boolean {
  return chat.title.length > 0;
}

/** Whether the archive contains a bot the person can see. */
export function hasArchivedTaskBots(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): boolean {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
    uncheckedChatIds: input.uncheckedChatIds,
  });
  return input.chats.some((chat) => isArchivedBot(chat, census));
}

function isArchivedBot(chat: TaskChatRow, census: TaskChatCensus): boolean {
  return (
    chat.archivedAt !== null &&
    restorable(chat) &&
    !chat.pendingMove &&
    roleOf(chat, census) === "bot"
  );
}

/** The task's archived bots that were used, most recently archived first. */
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
  const threadIdsByBot = archivedThreadIdsByBot(input.chats);
  const archived: { readonly chat: TaskChatRow; readonly at: number }[] = [];
  for (const chat of input.chats) {
    // A pending move remains in the census, but is not offered as a bot.
    if (!isArchivedBot(chat, census) || chat.archivedAt === null) continue;
    archived.push({ chat, at: chat.archivedAt });
  }
  const archivedIds = new Set(archived.map(({ chat }) => chat.id));
  const agentsByBot = archivedAgentsByBot(input.chats, census, archivedIds);
  return archived
    .sort((left, right) => right.at - left.at)
    .map(({ chat }) => ({
      chat,
      threadIds: threadIdsByBot.get(chat.id) ?? [],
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
  const threads = input.chats.filter(
    (chat) =>
      chat.threadOf === input.botId && roleOf(chat, census) === "thread",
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

/** Each bot's archived threads that were used, by the bot's id. */
function archivedThreadIdsByBot(
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const byBot = new Map<string, string[]>();
  for (const chat of chats) {
    if (chat.threadOf === null || chat.archivedAt === null) continue;
    if (!restorable(chat)) continue;
    const list = byBot.get(chat.threadOf);
    if (list === undefined) byBot.set(chat.threadOf, [chat.id]);
    else list.push(chat.id);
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
 * A bot's state across its own chat and its threads: it needs the person
 * when any of them or their agents does, its own chat first, and works while
 * any of them does. Each working agent counts once, wherever it runs. Resting,
 * it has failed while its chat or a thread shows the classic failure.
 */
function botState(
  bot: BotRun,
  threads: ReadonlyArray<BotRun>,
  input: {
    readonly activity: EpicAgentActivity;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
    readonly failedIds: ReadonlySet<string>;
  },
): TaskBotState {
  const runs = [bot, ...threads];
  for (const run of runs) {
    for (const id of [run.id, ...run.agentIds]) {
      const reason = input.needsYou.get(id);
      if (reason !== undefined) return { kind: "needs-you", reason };
    }
  }
  const agents = new Set(
    runs
      .flatMap((run) => run.agentIds)
      .filter((id) => input.activity.working.has(id)),
  ).size;
  if (agents > 0 || runs.some((run) => input.activity.working.has(run.id))) {
    return { kind: "working", agents };
  }
  if (runs.some((run) => input.failedIds.has(run.id)))
    return { kind: "failed" };
  return { kind: "idle" };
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
