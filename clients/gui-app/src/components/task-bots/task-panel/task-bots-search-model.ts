import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import { matchChatSearchRows } from "@/components/epic-canvas/sidebar/chat-search-fuzzy";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { displayTitle } from "@/lib/display-title";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import type { TeammateTaskBot } from "./teammate-task-chats";

/** What a search result is, as the Bots panel names and opens it. */
export type TaskSearchSubject =
  | { readonly kind: "bot"; readonly chat: TaskChatRow }
  | {
      readonly kind: "thread";
      readonly chat: TaskChatRow;
      readonly bot: TaskChatRow;
    }
  /** Started under `bot` or under one of its threads, at any depth. */
  | {
      readonly kind: "agent";
      readonly chat: TaskChatRow;
      readonly bot: TaskChatRow;
    }
  | { readonly kind: "teammate-bot"; readonly chat: CloudChatSummaryV13 }
  | {
      readonly kind: "teammate-thread";
      readonly chat: CloudChatSummaryV13;
      readonly bot: CloudChatSummaryV13;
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
    };

export interface TaskSearchResult {
  readonly key: string;
  readonly subject: TaskSearchSubject;
  /** Its matching messages, when its message text matched. */
  readonly match: ChatSearchMessageMatch | null;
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
 * The task's chats matched by title (from one character) and by message text
 * (`messages`, the host's answer), each chat once: a chat that matched both
 * keeps its title rank and carries its messages. Title matches come first, best
 * first, then chats that matched by message alone, in the host's order.
 *
 * Titles are read from what the panel lists: chats that are not archived
 * unless `showArchived`, and threads someone has written in. A message match
 * is kept whatever its chat's state, as the host answers it.
 */
export function taskSearchResults(input: {
  readonly query: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  /** `null` for a task whose artifacts are not known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly teammates: ReadonlyArray<TeammateTaskBot>;
  readonly showArchived: boolean;
  readonly messages: ReadonlyArray<ChatSearchMessageMatch>;
}): TaskSearchResults {
  const subjects = taskSearchSubjects(input);
  const candidates = titleCandidates(input, subjects);
  // The matcher answers a blank query with every row; a blank query matches
  // no title here.
  const titleMatches =
    input.query.trim().length === 0
      ? []
      : matchChatSearchRows(
          [...candidates].map(([id, subject]) => ({
            id,
            title: titleOf(subject),
          })),
          input.query,
        );
  const messageByChat = new Map(
    input.messages.map((match) => [match.chatId, match]),
  );
  const results: TaskSearchResult[] = [];
  const listed = new Set<string>();
  for (const row of titleMatches) {
    const subject = candidates.get(row.id);
    if (subject === undefined) continue;
    const ownChat = isOwnSubject(subject);
    results.push({
      key: row.id,
      subject,
      match: ownChat ? (messageByChat.get(row.id) ?? null) : null,
    });
    if (ownChat) listed.add(row.id);
  }
  for (const match of input.messages) {
    if (listed.has(match.chatId)) continue;
    listed.add(match.chatId);
    results.push({
      key: match.chatId,
      subject: subjects.get(match.chatId) ?? {
        kind: "other",
        chatId: match.chatId,
        title: match.title,
        titleKind: "chat",
      },
      match,
    });
  }
  return {
    inBots: results.filter((result) => result.subject.kind !== "other"),
    other: results.filter((result) => result.subject.kind === "other"),
  };
}

/**
 * The rows the title search reads, by the key their result takes: the
 * person's own chats the panel lists, and their teammates' bots and threads.
 */
function titleCandidates(
  input: {
    readonly chats: ReadonlyArray<TaskChatRow>;
    readonly teammates: ReadonlyArray<TeammateTaskBot>;
    readonly showArchived: boolean;
  },
  subjects: ReadonlyMap<string, TaskSearchSubject>,
): ReadonlyMap<string, TaskSearchSubject> {
  const candidates = new Map<string, TaskSearchSubject>();
  for (const chat of input.chats) {
    if (chat.pendingMove) continue;
    if (chat.archivedAt !== null && !input.showArchived) continue;
    const subject = subjects.get(chat.id);
    if (subject === undefined) continue;
    if (subject.kind === "thread" && chat.title.length === 0) continue;
    candidates.set(chat.id, subject);
  }
  for (const bot of input.teammates) {
    candidates.set(bot.key, { kind: "teammate-bot", chat: bot.chat });
    for (const thread of bot.threads) {
      if ((thread.title ?? "").length === 0) continue;
      candidates.set(`${bot.key}:${thread.identity.chatId}`, {
        kind: "teammate-thread",
        chat: thread,
        bot: bot.chat,
      });
    }
  }
  return candidates;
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

function isOwnSubject(subject: TaskSearchSubject): boolean {
  return subject.kind !== "teammate-bot" && subject.kind !== "teammate-thread";
}

/**
 * Where each of the task's chats sits in the Bots panel: a listed bot, a
 * thread of one, an agent under one, or nowhere in it.
 */
function taskSearchSubjects(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReadonlyMap<string, TaskSearchSubject> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    artifactIds: input.artifactIds,
  });
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const placed = input.chats.map((chat) => ({
    chat,
    role: classifyTaskChat(classifiableChat(chat), census),
  }));
  const roles = new Map(placed.map(({ chat, role }) => [chat.id, role]));
  const botsById = new Map(input.bots.map((bot) => [bot.chat.id, bot.chat]));
  const listedBotOf = (chat: TaskChatRow): TaskChatRow | null => {
    const seen = new Set<string>();
    let current: TaskChatRow | undefined = chat;
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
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
    const bot = chat.archivedAt === null ? listedBotOf(chat) : null;
    subjects.set(chat.id, subjectOf(chat, role, bot));
  }
  return subjects;
}

function subjectOf(
  chat: TaskChatRow,
  role: TaskChatRole,
  bot: TaskChatRow | null,
): TaskSearchSubject {
  if (bot !== null) {
    if (role === "bot") return { kind: "bot", chat };
    if (role === "thread") return { kind: "thread", chat, bot };
    if (role === "agent") return { kind: "agent", chat, bot };
  }
  return {
    kind: "other",
    chatId: chat.id,
    title: chat.title,
    titleKind: TITLE_KIND_OF_ROLE[role],
  };
}
