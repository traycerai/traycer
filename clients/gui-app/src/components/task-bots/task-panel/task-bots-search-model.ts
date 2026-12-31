import {
  keptRoot,
  workerListed,
  type WorkerIndex,
  type WorkerOrder,
} from "./worker-index";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import { chatSearchMatcher } from "@/components/epic-canvas/sidebar/chat-search-fuzzy";
import { threadWritten } from "@/components/task-bots/chat-authority";
import {
  awaitsParentKind,
  type TaskChatCensus,
  classifiableChat,
  classifyTaskChat,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import type { TeammateTaskBot } from "./teammate-task-chats";
import type { ThreadsOfOwnBots } from "./use-teammate-task-bots";

/** What a search result is, as the Bots panel names and opens it. */
export type TaskSearchSubject =
  | {
      readonly kind: "bot";
      readonly chat: TaskChatRow;
      readonly ordinaryTeamChat?: true;
    }
  | {
      readonly kind: "thread";
      readonly chat: TaskChatRow;
      /** Archived threads stand alone, even when the bot is absent. */
      readonly bot: TaskChatRow | null;
    }
  /** Started under `bot` or under one of its threads, at any depth. */
  | {
      readonly kind: "agent";
      readonly listedWorker?: true;
      readonly chat: TaskChatRow;
      readonly bot: TaskChatRow;
    }
  | { readonly kind: "teammate-bot"; readonly chat: CloudChatSummaryV14 }
  | {
      readonly kind: "teammate-thread";
      readonly chat: CloudChatSummaryV14;
    }
  /**
   * A chat of the task the Bots list has no place for: an artifact's chat, an
   * archived chat, an agent under no listed bot, or one the open task does not
   * hold.
   */
  | {
      readonly kind: "other";
      readonly chatId: string;
      readonly title: string;
      readonly titleKind: ChatTitleKind;
      /** A nested chat of the task that no computer has stated a kind for. */
      readonly unstatedNested: boolean;
    };

/**
 * Which message search a match came from. A bot's and a thread's chats are
 * searched in what the bots view draws (`own-words`): the person's own
 * messages and what the bot sent them, or, on a host that cannot search the
 * bot's replies, the person's own messages alone. Their other text (the
 * bot's hidden prose, tool output, other agents' messages) would land on
 * what the bots view does not draw.
 */
export type TaskSearchMessageSource = "own-words";

export interface TaskSearchMessageHit {
  readonly match: ChatSearchMessageMatch;
  readonly source: TaskSearchMessageSource;
  readonly hostId: string;
}

export interface TaskSearchResult {
  readonly key: string;
  readonly subject: TaskSearchSubject;
  /** Whether the current query matched this chat's title. */
  readonly titleMatched: boolean;
  /** Its matching messages, when its message text matched. */
  readonly message: TaskSearchMessageHit | null;
}

export interface TaskSearchResults {
  /** The task's bots, their threads and their agents, own and teammates'. */
  readonly inBots: ReadonlyArray<TaskSearchResult>;
  readonly other: ReadonlyArray<TaskSearchResult>;
}

const TITLE_KIND_OF_ROLE: Readonly<Record<TaskChatRole, ChatTitleKind>> = {
  bot: "bot",
  thread: "thread",
  agent: "agent",
  "artifact-chat": "chat",
};

/**
 * What a search of the task reads that its query does not change: where each
 * chat sits in the panel, and the titles a query is matched against. A
 * keystroke reuses it, so it walks only the titles, and only the last
 * query's matches where those are all the new query can match.
 */
export interface TaskSearchIndex {
  readonly keys: ReadonlyMap<string, string>;
  readonly unlisted: ReadonlySet<string>;
  readonly hosts: ReadonlyMap<string, readonly string[]>;
  readonly excluded: ReadonlySet<string>;
  readonly incomplete: boolean;
  readonly subjects: ReadonlyMap<string, TaskSearchSubject>;
  /** The listed chats whose title matches `query`, best first. */
  readonly matchTitles: (
    query: string,
    visibility: TitleVisibility,
  ) => ReadonlyArray<{
    readonly key: string;
    readonly subject: TaskSearchSubject;
  }>;
}

function identityKey(
  epicId: string,
  hostId: string,
  owner: string,
  chatId: string,
) {
  return JSON.stringify([epicId, hostId, owner, chatId]);
}

/** The visible rail omits archived bots, their threads and some chats
 * without a listed parent. Read the same authorized records before that
 * grouping. Only a stated bot or thread can supply an unlisted target. */
function unlistedCloudChats(
  input: {
    epicId: string;
    cloudChats: readonly CloudChatSummaryV14[];
    chats: readonly TaskChatRow[];
  },
  known: ReadonlyMap<string, string>,
  excluded: ReadonlySet<string>,
) {
  const records = new Map(input.chats.map((row) => [row.id, row]));
  const rows = new Map<string, CloudChatSummaryV14>();
  let incomplete = false;
  for (const chat of input.cloudChats) {
    const { identity, ownerHostId, chatKind } = chat;
    const { chatId, ownerUserId, taskId } = identity;
    if (taskId !== input.epicId || chatKind === "agent") continue;
    const key = identityKey(taskId, ownerHostId, ownerUserId, chatId);
    if (known.has(key) || excluded.has(key)) continue;
    const held = records.get(chatId);
    if (held?.pendingMove) continue;
    // A different computer for this same owner may be a move. A record
    // on this host under another owner cannot authorize a jump either.
    if (
      !chatKind ||
      held?.userId === ownerUserId ||
      held?.hostId === ownerHostId
    ) {
      incomplete = true;
      continue;
    }
    rows.set(key, chat);
  }
  return { rows, incomplete };
}

interface SearchIndexInput {
  readonly epicId: string;
  readonly cloudChats: readonly CloudChatSummaryV14[];
  readonly viewer: string;
  readonly sessionHostId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly census: TaskChatCensus;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly teammates: ReadonlyArray<TeammateTaskBot>;
  readonly threadsOfOwnBots: ThreadsOfOwnBots;
  readonly workers: WorkerIndex | null;
  readonly includeArchivedTitles: boolean;
}

interface TitleVisibility {
  readonly showArchived: boolean;
  readonly workerOrder: WorkerOrder | null;
}

function searchTitles(input: SearchIndexInput) {
  const { workers } = input;
  const subjects = taskSearchSubjects(input, workers);
  return { subjects, ...titleCandidates(input, subjects) };
}

export function taskSearchIndex(input: SearchIndexInput): TaskSearchIndex {
  const { subjects, candidates, archived } = searchTitles(input);
  const keys = new Map<string, string>();
  const hosts = new Map<string, string[]>();
  const excluded = new Set<string>();
  let incomplete = false;
  const add = (key: string, host: string, owner: string, id: string) => {
    if (
      !host ||
      !owner ||
      host === "pool" ||
      (owner !== input.viewer && !owner.startsWith("env_"))
    ) {
      incomplete = true;
      return;
    }
    const owners = hosts.get(host) ?? [];
    if (!owners.includes(owner)) owners.push(owner);
    hosts.set(host, owners);
    keys.set(identityKey(input.epicId, host, owner, id), key);
  };
  for (const chat of input.chats) {
    const owner = chat.userId ?? (chat.ownedByViewer ? input.viewer : "");
    const host =
      chat.hostId ?? (owner === input.viewer ? input.sessionHostId : "");
    const subject = subjects.get(chat.id);
    if (chat.pendingMove || !subject || !searchedInOwnWords(subject)) {
      excluded.add(identityKey(input.epicId, host, owner, chat.id));
      continue;
    }
    add(chat.id, host, owner, chat.id);
  }
  for (const [key, subject] of candidates) {
    if (subject.kind !== "teammate-bot" && subject.kind !== "teammate-thread")
      continue;
    const { identity, ownerHostId } = subject.chat;
    if (identity.taskId !== input.epicId) continue;
    subjects.set(key, subject);
    add(key, ownerHostId, identity.ownerUserId, identity.chatId);
  }
  const unlisted = new Set<string>();
  const extra = unlistedCloudChats(input, keys, excluded);
  if (extra.incomplete) incomplete = true;
  for (const [key, chat] of extra.rows) {
    const { identity, ownerHostId } = chat;
    subjects.set(key, {
      kind: chat.chatKind === "bot" ? "teammate-bot" : "teammate-thread",
      chat,
    });
    unlisted.add(key);
    add(key, ownerHostId, identity.ownerUserId, identity.chatId);
  }
  const rankTitles = chatSearchMatcher(
    [...candidates].map(([id, subject]) => ({ id, title: titleOf(subject) })),
  );
  // Signals can change eligibility while the query and ranked matches stay put.
  let last: { query: string; rows: readonly { id: string }[] } | null = null;
  return {
    subjects,
    keys,
    hosts,
    excluded,
    unlisted,
    incomplete,
    matchTitles: (query, { workerOrder, showArchived }) => {
      if (last?.query !== query) last = { query, rows: rankTitles(query) };
      return last.rows.flatMap((row) => {
        if (!showArchived && archived.has(row.id)) {
          const worker = input.workers?.workers.get(row.id);
          if (
            !workerOrder ||
            !(worker
              ? workerListed(workerOrder, worker)
              : keptRoot(workerOrder, row.id))
          )
            return [];
        }
        const subject = candidates.get(row.id);
        return subject === undefined ? [] : [{ key: row.id, subject }];
      });
    },
  };
}

/**
 * The task's bots and threads matched by title (from one character) and by
 * message text (the host's answers), each chat once: a chat that matched both keeps its
 * title rank and carries its messages. Title matches come first, best first,
 * then chats that matched by message alone, in the host's order.
 *
 * A message match is kept whatever its chat's state, as the host answers it,
 * from `ownWords`, for a bot or a thread.
 */
export function taskSearchResults(
  index: TaskSearchIndex,
  input: TitleVisibility & {
    readonly query: string;
    /** Matches in what the bots view draws: the person's words and the bot's replies. */
    readonly ownWords: ReadonlyArray<TaskSearchMessageHit>;
  },
): TaskSearchResults & { readonly missing: ReadonlySet<string> } {
  const { subjects } = index;
  // The matcher answers a blank query with every row; a blank query matches
  // no title here.
  const titleMatches =
    input.query.trim().length === 0
      ? []
      : index.matchTitles(input.query, input);
  const hits = new Map<string, TaskSearchMessageHit>();
  const missing = new Set<string>();
  for (const hit of input.ownWords) {
    const { match, hostId } = hit;
    const identity = identityKey(
      match.epicId,
      hostId,
      match.ownerUserId,
      match.chatId,
    );
    if (index.excluded.has(identity) || match.mark?.chatKind === "agent")
      continue;
    const key = index.keys.get(identity);
    // A chat with no record can have been removed or moved. Its mark alone
    // cannot restore a tab or disambiguate this task's live destination.
    if (key === undefined) {
      missing.add(hostId);
      continue;
    }
    if (!hits.has(key)) hits.set(key, hit);
  }
  const results: TaskSearchResult[] = [];
  const listed = new Set<string>();
  for (const { key, subject } of titleMatches) {
    results.push({
      key,
      subject,
      titleMatched: true,
      message: hits.get(key) ?? null,
    });
    listed.add(key);
  }
  for (const [chatId, hit] of hits) {
    if (listed.has(chatId)) continue;
    results.push({
      key: chatId,
      titleMatched: false,
      subject: subjects.get(chatId) ?? {
        kind: "other",
        chatId,
        title: hit.match.title,
        titleKind: "chat",
        unstatedNested: false,
      },
      message: hit,
    });
  }
  const found = results.filter((result) => isSearchable(result.subject));
  const inOther = (result: TaskSearchResult) =>
    result.subject.kind === "other" ||
    index.unlisted.has(result.key) ||
    (input.workerOrder !== null &&
      (result.subject.kind === "bot" || result.subject.kind === "thread") &&
      result.subject.chat.archivedAt !== null &&
      !keptRoot(input.workerOrder, result.key));
  return {
    missing,
    inBots: found.filter((result) => !inOther(result)),
    other: found.filter(inOther),
  };
}

/**
 * Whether the search shows a result: a bot or a thread, the person's or a
 * teammate's, and a nested chat no computer has stated a kind for. Listed workers
 * match by title only. A nested
 * chat with no stated kind reads as a worker by its position alone, yet a
 * person may have written it, and the search can be its only way in.
 */
function isSearchable(subject: TaskSearchSubject): boolean {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "teammate-bot":
    case "teammate-thread":
      return true;
    case "agent":
      return subject.listedWorker === true || subject.chat.chatKind === null;
    case "other":
      return (
        subject.unstatedNested ||
        subject.titleKind === "bot" ||
        subject.titleKind === "thread"
      );
  }
}

/**
 * A bot's or a thread's chat, listed or not: an archived one, or a thread of
 * an archived bot, still draws as a bot's conversation.
 */
function searchedInOwnWords(subject: TaskSearchSubject): boolean {
  switch (subject.kind) {
    case "bot":
    case "thread":
      return true;
    case "other":
      return subject.titleKind === "bot" || subject.titleKind === "thread";
    case "agent":
    case "teammate-bot":
    case "teammate-thread":
      return false;
  }
}

function archivedTitle(chat: TaskChatRow, workers: WorkerIndex | null) {
  const worker = workers?.workers.get(chat.id);
  return chat.archivedAt !== null || worker?.archived;
}

/**
 * The rows the title search reads, by the key their result takes: the
 * person's own chats the panel lists, and their teammates' bots and threads.
 */
function titleCandidates(
  input: SearchIndexInput,
  subjects: ReadonlyMap<string, TaskSearchSubject>,
) {
  const archived = new Set<string>();
  const candidates = new Map<string, TaskSearchSubject>();
  for (const chat of input.chats) {
    const subject = subjects.get(chat.id);
    if (
      !subject ||
      chat.pendingMove ||
      (subject.kind === "thread" &&
        subject.bot !== null &&
        !threadWritten(chat))
    )
      continue;
    if (archivedTitle(chat, input.workers)) {
      if (!input.includeArchivedTitles) continue;
      archived.add(chat.id);
    }
    candidates.set(chat.id, subject);
  }
  const recorded = new Map(input.chats.map((chat) => [chat.id, chat]));
  for (const bot of input.teammates) {
    candidates.set(bot.key, { kind: "teammate-bot", chat: bot.chat });
    for (const thread of bot.threads) {
      // The person's own is among `chats` above once its record has arrived.
      const existing = recorded.get(thread.identity.chatId);
      if (
        existing &&
        existing.hostId === thread.ownerHostId &&
        existing.userId === thread.identity.ownerUserId
      )
        continue;
      candidates.set(`${bot.key}:${thread.identity.chatId}`, {
        kind: "teammate-thread",
        chat: thread,
      });
    }
  }
  for (const threads of input.threadsOfOwnBots.values()) {
    for (const thread of threads) {
      candidates.set(cloudChatRowKey(thread.identity), {
        kind: "teammate-thread",
        chat: thread,
      });
    }
  }
  return { candidates, archived };
}

/** The title a result is matched by: the name its row shows. */
export function titleOf(subject: TaskSearchSubject): string {
  switch (subject.kind) {
    case "bot":
      return displayTitle(subject.chat.title, "bot");
    case "thread":
      return displayTitle(subject.chat.title, "thread");
    case "agent":
      return displayTitle(subject.chat.title, "agent");
    case "teammate-bot":
      return displayTitle(subject.chat.title ?? "", "bot");
    case "teammate-thread":
      return displayTitle(subject.chat.title ?? "", "thread");
    case "other":
      return displayTitle(subject.title, subject.titleKind);
  }
}

/**
 * Where each of the task's chats sits in the Bots panel: a listed bot, a
 * thread of one, an agent under one, or nowhere in it.
 */
function taskSearchSubjects(
  input: {
    readonly chats: ReadonlyArray<TaskChatRow>;
    readonly census: TaskChatCensus;
    readonly bots: ReadonlyArray<TaskBotSummary>;
  },
  workers: WorkerIndex | null,
): Map<string, TaskSearchSubject> {
  const { census } = input;
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const placed = input.chats.map((chat) => {
    const record = classifiableChat(chat);
    // Search waits for the parent kind before treating this chat or its
    // descendants as part of a bot's group, even when the panel knows the parent.
    const role = awaitsParentKind(record)
      ? null
      : classifyTaskChat(record, census);
    return { chat, role };
  });
  const roles = new Map(placed.map(({ chat, role }) => [chat.id, role]));
  const botsById = new Map(input.bots.map((bot) => [bot.chat.id, bot]));
  const listedBotOf = (chat: TaskChatRow): TaskBotSummary | null => {
    const seen = new Set<string>();
    let current: TaskChatRow | undefined = chat;
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      // Under an archived thread or agent, it is in no listed bot's group.
      if (current.archivedAt !== null) return null;
      const role = roles.get(current.id);
      if (role === "bot") return botsById.get(current.id) ?? null;
      if (role === "thread") {
        return current.threadOf === null
          ? null
          : (botsById.get(current.threadOf) ?? null);
      }
      if (role !== "agent" || current.parentId === null) return null;
      current = byId.get(current.parentId);
    }
    return null;
  };
  const subjects = new Map<string, TaskSearchSubject>();
  for (const { chat, role } of placed) {
    // A message may outlive its title match. Resolve its record and powers
    // before either matcher runs, leaving ordinary search untouched.
    if (workers !== null && chat.archivedAt !== null) {
      if (role === "bot") {
        subjects.set(chat.id, { kind: "bot", chat });
        continue;
      }
      if (role === "thread") {
        subjects.set(chat.id, { kind: "thread", chat, bot: null });
        continue;
      }
    }
    const worker = workers?.workers.get(chat.id);
    subjects.set(
      chat.id,
      worker
        ? { kind: "agent", chat, bot: worker.bot, listedWorker: true }
        : subjectOf(chat, role, listedBotOf(chat)),
    );
  }
  return subjects;
}

function subjectOf(
  chat: TaskChatRow,
  role: TaskChatRole | null,
  bot: TaskBotSummary | null,
): TaskSearchSubject {
  if (bot !== null) {
    if (role === "bot") {
      return {
        kind: "bot",
        chat,
        ...(bot.ordinaryTeamChat === true ? { ordinaryTeamChat: true } : {}),
      };
    }
    if (role === "thread") return { kind: "thread", chat, bot: bot.chat };
    if (role === "agent") return { kind: "agent", chat, bot: bot.chat };
  }
  return {
    kind: "other",
    chatId: chat.id,
    title: chat.title,
    unstatedNested: role === "agent" && chat.chatKind === null,
    titleKind: role === null ? "chat" : TITLE_KIND_OF_ROLE[role],
  };
}
