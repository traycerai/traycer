import {
  chatRow,
  taskPanelBotsAndThreads,
  taskPanelChatList,
  threadParentId,
} from "@/components/task-bots/chat-rows";
import {
  chatWorkerRows,
  taskChatRowOf,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  classifiableChat,
  settledTaskChatRole,
  taskArtifactIds,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  taskChatCensus,
  uncheckedTaskChatIds,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** The open task's chats as the @-menu's Bots, Threads and Workers rows. */
export interface TaskBotMentionEntries {
  /** As the Bots tab lists them: live bots, in the order they were added. */
  readonly bots: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * As the Bots tab lists them under All threads: grouped under their bot in
   * the Bots tab's order, newest first within a bot.
   */
  readonly threads: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * The Threads category's rows: in a bot's or a thread's box, that bot's
   * `threads`; in a box with no bot, all of them.
   */
  readonly botThreads: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * Every other chat the box may mention: the task's workers, and any bot or
   * thread the two lists above leave out (an archived one, a thread not yet
   * written in). Root search finds these by name, so no chat is offered twice
   * and none stops being mentionable for want of a list.
   */
  readonly unlisted: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * The Workers category's rows. In a bot's or a thread's box, the live
   * workers started by that chat (and, for a bot, by its threads), idle ones
   * included. In a box with no bot, every `unlisted` chat that is neither a
   * bot nor a thread, as the palette's Workers page reads them.
   */
  readonly workers: ReadonlyArray<EpicChatMentionEntry>;
}

export const NO_TASK_BOT_MENTION_ENTRIES: TaskBotMentionEntries = {
  bots: [],
  threads: [],
  botThreads: [],
  unlisted: [],
  workers: [],
};

/**
 * The open task's chats, for the @-menu's Bots, Threads and Workers
 * categories. Every row is the same chat mention - the host resolves it as a
 * chat - named the way the task panel names it.
 *
 * `currentChatId` is the chat whose composer the menu belongs to: the chat
 * itself is not offered to it. `null` where there is no chat yet (a new task
 * or a new conversation).
 */
export function taskBotMentionEntries(input: {
  readonly state: TaskChatCensusState;
  readonly epicId: string;
  readonly epicTitle: string;
  readonly currentChatId: string | null;
}): TaskBotMentionEntries {
  const { state, epicId, epicTitle, currentChatId } = input;
  if (state.chats.allIds.length === 0) return NO_TASK_BOT_MENTION_ENTRIES;
  const census = taskChatCensus(state);
  const boxBotId = boxBotIdOf(state, currentChatId);
  const bots: EpicChatMentionEntry[] = [];
  const threads: EpicChatMentionEntry[] = [];
  const botThreads: EpicChatMentionEntry[] = [];
  // Each thread follows its bot in the list, and names it as its description
  // even where the box may not mention the bot itself.
  let botId = "";
  let botTitle = "";
  for (const { chat, kind, title } of taskPanelBotsAndThreads(state)) {
    if (kind === "bot") {
      botId = chat.id;
      botTitle = title;
    }
    if (!chatMentionableInBox(chat.id, currentChatId)) continue;
    const entry = chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: title,
      description: kind === "bot" ? epicTitle : botTitle,
    });
    if (kind === "bot") {
      bots.push(entry);
      continue;
    }
    threads.push(entry);
    if (boxBotId === null || botId === boxBotId) botThreads.push(entry);
  }
  const listed = new Set([...bots, ...threads].map((entry) => entry.chatId));
  const unlisted = state.chats.allIds.flatMap((id) => {
    const chat = chatRow(state.chats.byId, id);
    if (
      chat === null ||
      listed.has(chat.id) ||
      !chatMentionableInBox(chat.id, currentChatId)
    ) {
      return [];
    }
    const kind = chatTitleKind(chat, census);
    const entry = chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: displayTitle(chat.title, kind),
      description: epicTitle,
    });
    return [{ kind, entry }];
  });
  const boxWorkerIds =
    boxBotId === null || currentChatId === null
      ? null
      : new Set(boxWorkerChatIds(state, currentChatId));
  return {
    bots,
    threads,
    botThreads,
    unlisted: unlisted.map(({ entry }) => entry),
    workers: unlisted
      .filter(({ kind, entry }) =>
        boxWorkerIds === null
          ? kind !== "bot" && kind !== "thread"
          : boxWorkerIds.has(entry.chatId),
      )
      .map(({ entry }) => entry),
  };
}

/**
 * The bot whose threads and workers a box's Threads and Workers list: the
 * box's own chat for a bot the Bots list lists, the bot it lists a thread
 * under for that thread, `null` for any other box.
 */
function boxBotIdOf(
  state: TaskChatCensusState,
  currentChatId: string | null,
): string | null {
  if (currentChatId === null) return null;
  switch (taskPanelChatList(state, currentChatId)) {
    case "bots":
      return currentChatId;
    case "threads": {
      const chat = chatRow(state.chats.byId, currentChatId);
      return chat === null ? null : threadParentId(chat);
    }
    default:
      return null;
  }
}

/**
 * The live workers under `chatId`, gathered as the lists above its box gather
 * them (`chatWorkerRows`): idle ones too, where those lists show only the
 * working, waiting and failed.
 */
function boxWorkerChatIds(
  state: TaskChatCensusState,
  chatId: string,
): ReadonlyArray<string> {
  return chatWorkerRows({
    chatId,
    chats: state.chats.allIds.flatMap((id) => {
      const chat = chatRow(state.chats.byId, id);
      return chat === null ? [] : [taskChatRowOf(chat, {})];
    }),
    artifactIds: taskArtifactIds(state),
    uncheckedChatIds: uncheckedTaskChatIds(state),
  }).map((chat) => chat.id);
}

/**
 * One chat of the open task as the @-menu's row for it, for a chat dragged
 * onto a message box: a bot named as the Bots category names it, a thread as
 * the Threads category does, any other chat as the Workers category does.
 * `null` for the chat of `currentChatId`'s own box, which its menu does not
 * offer.
 */
export function taskChatMentionEntry(input: {
  readonly state: TaskChatCensusState;
  readonly epicId: string;
  readonly epicTitle: string;
  readonly chatId: string;
  readonly currentChatId: string | null;
}): EpicChatMentionEntry | null {
  const { state, epicId, epicTitle, chatId, currentChatId } = input;
  if (!chatMentionableInBox(chatId, currentChatId)) return null;
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null) return null;
  const census = taskChatCensus(state);
  const kind = chatTitleKind(chat, census);
  if (kind === "bot") {
    return chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: displayTitle(chat.title, "bot"),
      description: epicTitle,
    });
  }
  const botId = threadParentId(chat);
  const bot = botId === null ? null : chatRow(state.chats.byId, botId);
  if (kind === "thread" && bot !== null) {
    return chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: threadDisplayTitle(chat.title, null),
      description: displayTitle(bot.title, "bot"),
    });
  }
  return chatMentionEntry(chat, {
    epicId,
    epicTitle,
    label: displayTitle(chat.title, kind),
    description: epicTitle,
  });
}

/**
 * Whether the message box of `currentChatId` may mention `chatId`: any chat of
 * the task but the box's own chat. A thread or a worker may mention the bot it
 * belongs to. Every @-menu category (Bots, Threads, Workers, root search) and
 * a drop onto the box ask this one rule. `null` is a box with no chat yet,
 * which may mention any.
 */
export function chatMentionableInBox(
  chatId: string,
  currentChatId: string | null,
): boolean {
  return chatId !== currentChatId;
}

/**
 * The bot a chat belongs to: the chat itself for a bot, a thread's bot, and
 * for an agent the bot (or thread's bot) it was started under. `null` for a
 * chat in no bot, or whose rows are not all loaded.
 */
export function owningBotId(
  chats: Readonly<Record<string, ChatProjection>>,
  chatId: string,
  census: TaskChatCensus,
): string | null {
  const seen = new Set<string>();
  let id: string | null = chatId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const chat = chatRow(chats, id);
    if (chat === null) return null;
    const threadOf = threadParentId(chat);
    if (threadOf !== null) return threadOf;
    if (settledTaskChatRole(classifiableChat(chat), census) === "bot")
      return chat.id;
    id = chat.parentId;
  }
  return null;
}

/**
 * A chat of the open task as an @-mention row: the chat mention the host
 * resolves (`chat:<taskId>/<chatId>`), under the name the row shows. The
 * Bots, Threads and Workers categories all insert this one mention.
 */
function chatMentionEntry(
  chat: ChatProjection,
  naming: {
    readonly epicId: string;
    readonly epicTitle: string;
    readonly label: string;
    readonly description: string;
  },
): EpicChatMentionEntry {
  return {
    kind: "epic-chat",
    id: `chat:${naming.epicId}:${chat.id}`,
    token: `chat:${naming.epicId}/${chat.id}`,
    epicId: naming.epicId,
    epicTitle: naming.epicTitle,
    chatId: chat.id,
    label: naming.label,
    description: naming.description,
    parentId: chat.parentId,
    updatedAt: chat.updatedAt,
    archived: chat.archivedAt !== null,
  };
}
