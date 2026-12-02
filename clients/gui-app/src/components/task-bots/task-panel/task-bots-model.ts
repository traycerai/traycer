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
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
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
}

/** A terminal agent, which can start agents of its own. */
export interface TaskAgentLink {
  readonly id: string;
  readonly parentId: string | null;
}

/** A terminal agent, with what archiving or restoring it needs. */
export interface TaskTerminalAgentRow extends TaskAgentLink {
  readonly title: string;
  readonly hostId: string;
  readonly archivedAt: number | null;
}

/** One chat or terminal agent that goes with a bot, and the host it is on. */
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
  /** Its last turn failed, at `at`, and nothing has run since. */
  | { readonly kind: "stopped"; readonly at: number }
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
 * Each chat of the task whose last turn failed, and when it failed.
 *
 * The host files a row for every turn that ends: a failure as a row of its
 * own, a completion as the agent's one latest row. So a chat's newest
 * agent-stopped row is the outcome of its last turn, and only an errored one
 * is kept.
 */
export function stoppedAtByChat(
  rows: ReadonlyArray<MergedNotificationRow>,
  taskId: string,
): ReadonlyMap<string, number> {
  const newest = new Map<string, MergedNotificationRow>();
  for (const row of rows) {
    if (row.hostKind !== "agent.stopped") continue;
    const payload = row.payload;
    if (payload?.kind !== "chat" || payload.epicId !== taskId) continue;
    const chatId = payload.chatId;
    if (chatId === undefined) continue;
    const seen = newest.get(chatId);
    if (seen === undefined || row.createdAt > seen.createdAt) {
      newest.set(chatId, row);
    }
  }
  const stoppedAt = new Map<string, number>();
  for (const [chatId, row] of newest) {
    if (row.outcome === "errored") stoppedAt.set(chatId, row.createdAt);
  }
  return stoppedAt;
}

/**
 * The task's bots, in the order they were added, each with its state and the
 * threads branched from it.
 *
 * A bot's agents are the agent chats and terminal agents under it. A thread's
 * agents are that thread's, and show on the thread's row as well as in its
 * bot's state; a chat a person started under another chat is a bot of its
 * own, not one of its agents.
 */
export function summarizeTaskBots(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly terminalAgents: ReadonlyArray<TaskAgentLink>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly activity: EpicAgentActivity;
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /** {@link stoppedAtByChat} of the task. */
  readonly stoppedAt: ReadonlyMap<string, number>;
}): ReadonlyArray<TaskBotSummary> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    terminalAgentIds: input.terminalAgents.map((agent) => agent.id),
    artifactIds: input.artifactIds,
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
    input.terminalAgents,
  );
  const subtreeOf = (rootId: string): ReadonlyArray<string> =>
    agentSubtree(rootId, children);
  const bots = botsForPane(
    input.chats.map((chat) => classifiableChat(chat)),
    census,
  );
  const archivedThreadIds = archivedThreadIdsByBot(input.chats);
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
        input,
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

/** The task's archived bots that were used, most recently archived first. */
export function archivedTaskBots(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly terminalAgents: ReadonlyArray<TaskTerminalAgentRow>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
}): ReadonlyArray<ArchivedTaskBot> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    terminalAgentIds: input.terminalAgents.map((agent) => agent.id),
    artifactIds: input.artifactIds,
  });
  const threadIdsByBot = archivedThreadIdsByBot(input.chats);
  const archived: { readonly chat: TaskChatRow; readonly at: number }[] = [];
  for (const chat of input.chats) {
    if (chat.archivedAt === null || !restorable(chat)) continue;
    if (roleOf(chat, census) !== "bot") continue;
    archived.push({ chat, at: chat.archivedAt });
  }
  return archived
    .sort((left, right) => right.at - left.at)
    .map(({ chat }) => ({
      chat,
      threadIds: threadIdsByBot.get(chat.id) ?? [],
      agents: botGroup({ ...input, botId: chat.id, archived: true }).agents,
    }));
}

/**
 * A bot's threads and the agents started under it or under one of its
 * threads (the subtree {@link summarizeTaskBots} counts as the bot's agents):
 * the archived ones when `archived` is true, else the ones that are not.
 */
export function botGroup(input: {
  readonly botId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly terminalAgents: ReadonlyArray<TaskTerminalAgentRow>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly archived: boolean;
}): BotGroup {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    terminalAgentIds: input.terminalAgents.map((agent) => agent.id),
    artifactIds: input.artifactIds,
  });
  const threads = input.chats.filter(
    (chat) =>
      chat.threadOf === input.botId && roleOf(chat, census) === "thread",
  );
  const children = childrenByParent(
    input.chats.filter((chat) => roleOf(chat, census) === "agent"),
    input.terminalAgents,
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
    agents: [
      ...input.chats.filter(
        (chat) => agentIds.has(chat.id) && inState(chat.archivedAt),
      ),
      ...input.terminalAgents.filter(
        (agent) => agentIds.has(agent.id) && inState(agent.archivedAt),
      ),
    ].map(member),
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
 * it has stopped when the last turn of its chat or of a thread failed.
 */
function botState(
  bot: BotRun,
  threads: ReadonlyArray<BotRun>,
  input: {
    readonly activity: EpicAgentActivity;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
    readonly stoppedAt: ReadonlyMap<string, number>;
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
  const stops = runs.flatMap((run) => {
    const at = input.stoppedAt.get(run.id);
    return at === undefined ? [] : [at];
  });
  if (stops.length > 0) return { kind: "stopped", at: Math.max(...stops) };
  return { kind: "idle" };
}

function roleOf(chat: TaskChatRow, census: TaskChatCensus): TaskChatRole {
  return classifyTaskChat(classifiableChat(chat), census);
}

function childrenByParent(
  chats: ReadonlyArray<TaskChatRow>,
  agents: ReadonlyArray<TaskAgentLink>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const children = new Map<string, string[]>();
  const add = (parentId: string | null, id: string): void => {
    if (parentId === null) return;
    const list = children.get(parentId);
    if (list === undefined) children.set(parentId, [id]);
    else list.push(id);
  };
  for (const chat of chats) add(chat.parentId, chat.id);
  for (const agent of agents) add(agent.parentId, agent.id);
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
