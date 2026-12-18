import type { ChatRecordSummaryV112 } from "@traycer/protocol/host/epic/chat-records";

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
  type ChatSearchSlice,
} from "@/lib/bots-in-tasks/chat-search-slice";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import { displayTitle } from "@/lib/display-title";
import { chatProjectionFromRecord } from "@/stores/epics/open-epic/projection-helpers";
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
 * `currentChatId` is the chat whose composer the menu belongs to: its own bot
 * is not offered to it, and neither is the chat itself. `null` where there is
 * no chat yet (a new task or a new conversation).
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
    if (!chatMentionableInBox(state, chat.id, currentChatId)) continue;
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
  readonly state: TaskChatCensusState;
  readonly epicId: string;
  readonly epicTitle: string;
  readonly chatId: string;
  readonly currentChatId: string | null;
}): EpicChatMentionEntry | null {
  const { state, epicId, epicTitle, chatId, currentChatId } = input;
  if (!chatMentionableInBox(state, chatId, currentChatId)) return null;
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
 * The box's own chat is never offered, nor any bot it descends from as far
 * as the held chats and the search's own rows together show its ancestry
 * (see `possibleOwningBotIds`). A bot reached only through a chat neither
 * shows can still be offered.
 */
export function chatTitleMentionHits(input: {
  readonly held: HeldTaskChats;
  readonly rows: ReadonlyArray<ChatRecordSummaryV112>;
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
  const read = rows.map((row) => ({
    row,
    chat: chatProjectionFromRecord(row, viewerUserId, viewerUserId),
  }));
  const boxBots =
    currentChatId === null
      ? NO_CHAT_IDS
      : possibleOwningBotIds(
          currentChatId,
          [
            state.chats.byId,
            Object.fromEntries(read.map(({ chat }) => [chat.id, chat])),
          ],
          census,
        );
  return read.flatMap(({ row, chat }): EpicChatMentionEntry[] => {
    if (
      chat.id === currentChatId ||
      boxBots.has(chat.id) ||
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
  state: TaskChatCensusState,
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
 * Every bot `chatId` can belong to by any reading of `sources`, as far as they
 * show its ancestry: a parent no source holds ends the walk there. A chat
 * names its parent, and the box its chat, by id alone, and two sources can
 * read one id as two chats, so each step of the walk follows every source's
 * reading: leaving out each bot found offers the box none of the bots these
 * sources show it may belong to, whichever reading is the box's.
 */
function possibleOwningBotIds(
  chatId: string,
  sources: ReadonlyArray<Readonly<Record<string, ChatProjection>>>,
  census: TaskChatCensus,
): ReadonlySet<string> {
  const bots = new Set<string>();
  const seen = new Set<string>();
  const pending = [chatId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    for (const chats of sources) {
      const chat = chatRow(chats, id);
      if (chat === null) continue;
      const threadOf = threadParentId(chat);
      if (threadOf !== null) bots.add(threadOf);
      else if (settledTaskChatRole(classifiableChat(chat), census) === "bot") {
        bots.add(chat.id);
      } else if (chat.parentId !== null) pending.push(chat.parentId);
    }
  }
  return bots;
}

const NO_CHAT_IDS: ReadonlySet<string> = new Set();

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
