import {
  chatRow,
  taskPanelChatList,
  threadParentId,
} from "@/components/task-bots/chat-rows";
import {
  botsForPane,
  classifiableChat,
  settledTaskChatRole,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import { displayTitle } from "@/lib/display-title";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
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
   * Every other chat the box may mention: the task's workers, and any bot or
   * thread the two lists above leave out (an archived one, a thread not yet
   * written in). Root search finds these by name, so no chat is offered twice
   * and none stops being mentionable for want of a list.
   */
  readonly unlisted: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * The `unlisted` chats that are workers as the palette's Workers page reads
   * them: neither a bot nor a thread.
   */
  readonly workers: ReadonlyArray<EpicChatMentionEntry>;
}

export const NO_TASK_BOT_MENTION_ENTRIES: TaskBotMentionEntries = {
  bots: [],
  threads: [],
  unlisted: [],
  workers: [],
};

export type TaskChatsState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
>;

/**
 * The open task's chats, for the @-menu's Bots, Threads and Workers
 * categories. Every row is the same chat mention - the host resolves it as a
 * chat - named the way the task panel names it.
 *
 * `currentChatId` is the chat whose composer the menu belongs to: its own bot
 * is not offered to it, and neither is the chat itself. `null` where there is
 * no chat yet (a new task or a new conversation).
 */
export function taskBotMentionEntries(input: {
  readonly state: TaskChatsState;
  readonly epicId: string;
  readonly epicTitle: string;
  readonly currentChatId: string | null;
}): TaskBotMentionEntries {
  const { state, epicId, epicTitle, currentChatId } = input;
  if (state.chats.allIds.length === 0) return NO_TASK_BOT_MENTION_ENTRIES;
  const census = taskChatCensus(state);
  const rows = state.chats.allIds.flatMap((id) => {
    const chat = chatRow(state.chats.byId, id);
    return chat === null ? [] : [chat];
  });
  const botRows = botsForPane(
    rows.map((chat) => classifiableChat(chat)),
    census,
  ).flatMap((bot) => {
    const chat = chatRow(state.chats.byId, bot.id);
    return chat === null ? [] : [chat];
  });
  const bots = botRows
    .filter((bot) => chatMentionableInBox(state, bot.id, currentChatId))
    .map((bot) =>
      chatMentionEntry(bot, {
        epicId,
        epicTitle,
        label: displayTitle(bot.title, "bot"),
        description: epicTitle,
      }),
    );
  const threads = botRows.flatMap((bot) =>
    rows
      .filter(
        (chat) =>
          chatMentionableInBox(state, chat.id, currentChatId) &&
          threadParentId(chat) === bot.id &&
          taskPanelChatList(state, chat.id) === "threads" &&
          threadWasWritten(chat),
      )
      .toSorted(newestFirst)
      .map((thread) =>
        chatMentionEntry(thread, {
          epicId,
          epicTitle,
          // A thread with no title yet is named by its anchor message in the
          // panel, which this list does not read: it shows the panel's own
          // fallback until its first message titles it.
          label: threadDisplayTitle(thread.title, null),
          description: displayTitle(bot.title, "bot"),
        }),
      ),
  );
  const listed = new Set([...bots, ...threads].map((entry) => entry.chatId));
  const unlisted = rows.flatMap((chat) => {
    if (
      listed.has(chat.id) ||
      !chatMentionableInBox(state, chat.id, currentChatId)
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
  return {
    bots,
    threads,
    unlisted: unlisted.map(({ entry }) => entry),
    workers: unlisted
      .filter(({ kind }) => kind !== "bot" && kind !== "thread")
      .map(({ entry }) => entry),
  };
}

/**
 * One chat of the open task as the @-menu's row for it, for a chat dragged
 * onto a message box: a bot named as the Bots category names it, a thread as
 * the Threads category does, any other chat as the Workers category does.
 * `null` where the menu of `currentChatId`'s box offers no such bot or
 * thread: the chat itself, and the box's own bot.
 */
export function taskChatMentionEntry(input: {
  readonly state: TaskChatsState;
  readonly epicId: string;
  readonly epicTitle: string;
  readonly chatId: string;
  readonly currentChatId: string | null;
}): EpicChatMentionEntry | null {
  const { state, epicId, epicTitle, chatId, currentChatId } = input;
  if (!chatMentionableInBox(state, chatId, currentChatId)) return null;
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
 * the task but the box's own chat and the bot that chat belongs to (a
 * thread's or a worker's bot). Every @-menu category (Bots, Threads, Workers,
 * root search) and a drop onto the box ask this one rule. `null` is a box
 * with no chat yet, which may mention any.
 */
export function chatMentionableInBox(
  state: TaskChatsState,
  chatId: string,
  currentChatId: string | null,
): boolean {
  if (currentChatId === null) return true;
  if (chatId === currentChatId) return false;
  return (
    owningBotId(state.chats.byId, currentChatId, taskChatCensus(state)) !==
    chatId
  );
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
 * The Bots tab lists a thread someone has written in: one is made untitled
 * and its first message titles it, unless it branched from a message.
 */
function threadWasWritten(chat: ChatProjection): boolean {
  return chat.title.length > 0 || (chat.anchorMessageId ?? "").length > 0;
}

function newestFirst(left: ChatProjection, right: ChatProjection): number {
  if (right.updatedAt !== left.updatedAt)
    return right.updatedAt - left.updatedAt;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

/**
 * A chat of the open task as an @-mention row: the chat mention the host
 * resolves (`chat:<taskId>/<chatId>`), under the name the row shows. The
 * Bots, Threads and Workers categories all insert this one mention.
 */
export function chatMentionEntry(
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
