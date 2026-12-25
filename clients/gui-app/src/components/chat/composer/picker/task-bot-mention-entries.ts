import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";

import {
  chatRow,
  taskPanelBotsAndThreads,
  threadParentId,
} from "@/components/task-bots/chat-rows";
import {
  classifiableChat,
  settledTaskChatRole,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import {
  chatSearchCensus,
  chatSearchSlice,
  heldChatIsRow,
  isBotByCensusAlone,
  titleContains,
  type ChatSearchSlice,
} from "@/lib/bots-in-tasks/chat-search-slice";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import { displayTitle } from "@/lib/display-title";
import { chatProjectionFromAnswer } from "@/stores/epics/open-epic/projection-helpers";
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
  const bots: EpicChatMentionEntry[] = [];
  const threads: EpicChatMentionEntry[] = [];
  // Each thread follows its bot in the list, and names it as its description
  // even where the box may not mention the bot itself.
  let botTitle = "";
  for (const { chat, kind, title } of taskPanelBotsAndThreads(state)) {
    if (kind === "bot") botTitle = title;
    if (!chatMentionableInBox(chat.id, currentChatId)) continue;
    const entry = chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: title,
      description: kind === "bot" ? epicTitle : botTitle,
    });
    if (kind === "bot") bots.push(entry);
    else threads.push(entry);
  }
  const census = taskChatCensus(state);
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
  return namedChatMentionEntry({
    state,
    chat,
    census: taskChatCensus(state),
    epicId,
    epicTitle,
  });
}

/** Which of the @-menu's chat rows a title search is asked for. */
export type ChatMentionSearchList = "root" | ChatSearchSlice;

/** The open task's chats as the @-menu read them when it opened. */
export interface HeldTaskChats {
  readonly state: TaskChatCensusState;
  readonly epicTitle: string;
  readonly entries: TaskBotMentionEntries;
}

/**
 * A title search's rows as the @-menu's chat rows under `list`, in the order
 * the host answered them, read against the chats the menu opened with.
 *
 * A row the task holds is the row the held lists build for it, marked
 * archived as the row is, when the held chat is the row's chat; a held chat
 * of another owner or host under the same id is left out, since its mention
 * would name the held one. Root offers every chat the box may mention, and a
 * category only the chats it lists that the wire's role rules also place
 * there.
 *
 * A chat the task does not hold is offered at root, and under Workers when
 * the wire's role rules place it there, when it is the viewer's own and not
 * still converting, named as a held chat is. A teammate's is left out until
 * the task holds it.
 *
 * Bots ends with the held bots no host names as bots
 * ({@link isBotByCensusAlone}), matched here by the same rule, less any whose
 * row now states its kind. Root needs no such rows: it asks for every role, so
 * the host names them there.
 *
 * `chatMentionableInBox` applies to them as it does to the held rows.
 */
export function chatTitleMentionHits(input: {
  readonly held: HeldTaskChats;
  /** The text the host answered for. */
  readonly text: string;
  readonly rows: ReadonlyArray<ChatRecordSummaryV116>;
  readonly list: ChatMentionSearchList;
  readonly viewerUserId: string;
  readonly epicId: string;
  readonly currentChatId: string | null;
}): ReadonlyArray<EpicChatMentionEntry> {
  const { held, rows, list, viewerUserId, currentChatId } = input;
  const { state } = held;
  const listed = new Map(
    listedEntries(held.entries, list).map((entry) => [entry.chatId, entry]),
  );
  const census = chatSearchCensus(state, rows);
  const named = rows.flatMap((row): EpicChatMentionEntry[] => {
    const chat = chatProjectionFromAnswer(row, viewerUserId);
    if (
      !chatMentionableInBox(chat.id, currentChatId) ||
      (list !== "root" && chatSearchSlice(classifiableChat(chat)) !== list)
    ) {
      return [];
    }
    const heldChat = chatRow(state.chats.byId, row.chatId);
    if (heldChat !== null) {
      const entry = listed.get(row.chatId);
      const same = heldChatIsRow(
        { ownerUserId: heldChat.userId, hostId: heldChat.hostId },
        row,
      );
      if (entry === undefined || !same) return [];
      return [{ ...entry, archived: chat.archivedAt !== null }];
    }
    if (list === "bots" || list === "threads") return [];
    if (!chat.ownedByViewer || chat.pendingMove) return [];
    return [
      namedChatMentionEntry({
        state,
        chat,
        census,
        epicId: input.epicId,
        epicTitle: held.epicTitle,
      }),
    ];
  });
  if (list !== "bots") return named;
  const placed = new Set(named.map((entry) => entry.chatId));
  return [
    ...named,
    ...censusBotEntries(held, input.text).filter(
      (entry) => !placed.has(entry.chatId),
    ),
  ];
}

/** The held bots only the task's census reads as bots whose title contains `text`. */
function censusBotEntries(
  held: HeldTaskChats,
  text: string,
): ReadonlyArray<EpicChatMentionEntry> {
  const census = taskChatCensus(held.state);
  return held.entries.bots.filter((entry) => {
    const chat = chatRow(held.state.chats.byId, entry.chatId);
    return (
      chat !== null &&
      isBotByCensusAlone(classifiableChat(chat), census) &&
      titleContains(chat.title, text)
    );
  });
}

function listedEntries(
  held: TaskBotMentionEntries,
  list: ChatMentionSearchList,
): ReadonlyArray<EpicChatMentionEntry> {
  switch (list) {
    case "root":
      return [...held.bots, ...held.threads, ...held.unlisted];
    case "bots":
      return held.bots;
    case "threads":
      return held.threads;
    case "workers":
      return held.workers;
  }
}

/**
 * `chat` named as its category names it: a bot as Bots does, a thread whose
 * bot the task holds as Threads does, any other chat as Workers does.
 */
function namedChatMentionEntry(input: {
  readonly state: TaskChatCensusState;
  readonly chat: ChatProjection;
  readonly census: TaskChatCensus;
  readonly epicId: string;
  readonly epicTitle: string;
}): EpicChatMentionEntry {
  const { state, chat, epicId, epicTitle } = input;
  const kind = chatTitleKind(chat, input.census);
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
      label: displayTitle(chat.title, "thread"),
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
