import { TRACY_ENTRY_LABEL } from "@/components/layout/tabs/use-tracy-entry";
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
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import type { TeammateTaskBot } from "@/components/task-bots/task-panel/teammate-task-chats";
import type { ThreadsOfOwnBots } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  ownBotRankKey,
  teammateBotRankKey,
  type BotRank,
} from "@/lib/bots-in-tasks/bot-order";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

export interface RankedBotMention {
  readonly entry: EpicChatMentionEntry;
  readonly rank: BotRank;
}

/** The open task's chats as the @-menu's Bots, Threads and Workers rows. */
export interface TaskBotMentionEntries {
  /**
   * As the Bots tab lists them with no order served: live bots of the task's
   * records, then the team's bots only the cloud list has, each in the order
   * they were added.
   */
  readonly bots: ReadonlyArray<EpicChatMentionEntry>;
  /** `bots`, each with where the person's Bots order places it. */
  readonly rankedBots: ReadonlyArray<RankedBotMention>;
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
  rankedBots: [],
  threads: [],
  unlisted: [],
  workers: [],
};

/**
 * The Bots tab's rows it reads from the cloud list: the bots the task's
 * records do not hold, each with all its threads, and the threads of recorded
 * bots the records do not hold.
 */
export interface CloudOnlyTaskChats {
  readonly bots: ReadonlyArray<TeammateTaskBot>;
  readonly threads: ThreadsOfOwnBots;
}

/**
 * The open task's chats, for the @-menu's Bots, Threads and Workers
 * categories. Every row is the same chat mention - the host resolves it as a
 * chat - named the way the task panel names it.
 *
 * `currentChatId` is the chat whose composer the menu belongs to: the chat
 * itself is not offered to it. `null` where there is no chat yet (a new task
 * or a new conversation).
 *
 * Of `cloudOnly`, only a team's chats are offered: a teammate's own computer
 * takes no message from another person's agent, so a mention of a chat there
 * could not be answered. The records list a thread only under a bot they hold,
 * so a recorded thread of any other bot is offered from here.
 */
export function taskBotMentionEntries(input: {
  readonly state: TaskChatCensusState;
  readonly epicId: string;
  readonly epicTitle: string;
  readonly currentChatId: string | null;
  readonly cloudOnly: CloudOnlyTaskChats;
  readonly activeWorkers?: ReadonlyMap<string, number | null>;
}): TaskBotMentionEntries {
  const { state, epicId, epicTitle, currentChatId, cloudOnly, activeWorkers } =
    input;
  if (state.chats.allIds.length === 0 && cloudOnly.bots.length === 0)
    return NO_TASK_BOT_MENTION_ENTRIES;
  const rankedBots: RankedBotMention[] = [];
  const threads: EpicChatMentionEntry[] = [];
  const recorded = taskPanelBotsAndThreads(state);
  const offered = new Set(recorded.map(({ chat }) => chat.id));
  const offerCloudChat = (
    chat: CloudChatSummaryV14,
    naming: {
      readonly label: string;
      readonly description: string;
      readonly cloudRole: "bot" | "thread";
    },
  ): EpicChatMentionEntry | null => {
    const { chatId, ownerUserId } = chat.identity;
    if (
      !ownerUserId.startsWith("env_") ||
      offered.has(chatId) ||
      (chatRow(state.chats.byId, chatId)?.archivedAt ?? null) !== null ||
      !chatMentionableInBox(chatId, currentChatId)
    )
      return null;
    offered.add(chatId);
    return chatMentionEntry(
      {
        id: chatId,
        parentId: chat.threadOf ?? chat.parentChatId,
        updatedAt: chat.metadataUpdatedAt,
        archivedAt: null,
      },
      { epicId, epicTitle, ...naming },
    );
  };
  const addCloudThreads = (
    rows: ReadonlyArray<CloudChatSummaryV14>,
    description: string,
  ): void => {
    for (const chat of rows) {
      const label = displayTitle(chat.title ?? "", "thread");
      const entry = offerCloudChat(chat, {
        label,
        description,
        cloudRole: "thread",
      });
      if (entry !== null) threads.push(entry);
    }
  };
  // Each thread follows its bot in the list, and names it as its description
  // even where the box may not mention the bot itself.
  let bot: { readonly id: string; readonly title: string } | null = null;
  const endBot = (): void => {
    if (bot !== null)
      addCloudThreads(cloudOnly.threads.get(bot.id) ?? [], bot.title);
  };
  for (const { chat, kind, title } of recorded) {
    if (kind === "bot") {
      endBot();
      bot = { id: chat.id, title };
    }
    if (!chatMentionableInBox(chat.id, currentChatId)) continue;
    const entry = chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: title,
      description: kind === "bot" ? epicTitle : (bot?.title ?? ""),
      cloudRole: null,
    });
    if (kind === "bot") {
      rankedBots.push({
        entry,
        rank: { rankKey: ownBotRankKey(chat.id), createdAt: chat.createdAt },
      });
    } else threads.push(entry);
  }
  endBot();
  for (const { chat, threads: ofBot } of cloudOnly.bots) {
    const label = displayTitle(chat.title ?? "", "bot");
    const entry = offerCloudChat(chat, {
      label,
      description: epicTitle,
      cloudRole: "bot",
    });
    if (entry !== null) {
      rankedBots.push({
        entry,
        rank: {
          rankKey: teammateBotRankKey(entry.chatId),
          createdAt: chat.createdAt,
        },
      });
    }
    addCloudThreads(ofBot, label);
  }
  const bots = rankedBots.map(({ entry }) => entry);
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
    if (kind === "agent" && activeWorkers?.has(chat.id) === false) return [];
    const timed =
      kind === "agent" && activeWorkers !== undefined
        ? { ...chat, updatedAt: activeWorkers.get(chat.id) ?? chat.createdAt }
        : chat;
    const entry = chatMentionEntry(timed, {
      epicId,
      epicTitle,
      label: displayTitle(chat.title, kind),
      description: epicTitle,
      cloudRole: null,
    });
    return [{ kind, entry }];
  });
  const workers = unlisted.filter(
    ({ kind }) => kind !== "bot" && kind !== "thread",
  );
  if (activeWorkers !== undefined) {
    workers.sort(
      (a, b) =>
        b.entry.updatedAt - a.entry.updatedAt ||
        a.entry.chatId.localeCompare(b.entry.chatId),
    );
  }
  return {
    bots,
    rankedBots,
    threads,
    unlisted: unlisted.map(({ entry }) => entry),
    workers: workers.map(({ entry }) => entry),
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
  const census = taskChatCensus(state);
  const kind = chatTitleKind(chat, census);
  if (kind === "bot") {
    return chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: displayTitle(chat.title, "bot"),
      description: epicTitle,
      cloudRole: null,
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
      cloudRole: null,
    });
  }
  return chatMentionEntry(chat, {
    epicId,
    epicTitle,
    label: displayTitle(chat.title, kind),
    description: epicTitle,
    cloudRole: null,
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
 * The signed-in person's Tracy as an ordinary chat mention row. Picking her
 * inserts a regular chat mention (`chat:<epicId>/<chatId>`) with no new type.
 */
export function tracyMentionEntry(
  epicId: string,
  chatId: string,
): EpicChatMentionEntry {
  return {
    kind: "epic-chat",
    id: `chat:${epicId}:${chatId}`,
    token: `chat:${epicId}/${chatId}`,
    epicId,
    epicTitle: TRACY_ENTRY_LABEL,
    chatId,
    label: TRACY_ENTRY_LABEL,
    description: "",
    parentId: null,
    updatedAt: 0,
    archived: false,
    cloudRole: null,
  };
}

/**
 * Appends Tracy after the task's own bots, deduplicating by entry/chat id so
 * nothing can list her twice.
 */
export function appendTracyBotEntry(
  bots: ReadonlyArray<EpicChatMentionEntry>,
  tracy: EpicChatMentionEntry | null,
): ReadonlyArray<EpicChatMentionEntry> {
  if (tracy === null) return bots;
  if (
    bots.some((entry) => entry.id === tracy.id || entry.chatId === tracy.chatId)
  ) {
    return bots;
  }
  return [...bots, tracy];
}

/**
 * A chat of the open task as an @-mention row: the chat mention the host
 * resolves (`chat:<taskId>/<chatId>`), under the name the row shows. The
 * Bots, Threads and Workers categories all insert this one mention.
 */
function chatMentionEntry(
  chat: Pick<ChatProjection, "id" | "parentId" | "updatedAt" | "archivedAt">,
  naming: {
    readonly epicId: string;
    readonly epicTitle: string;
    readonly label: string;
    readonly description: string;
    readonly cloudRole: EpicChatMentionEntry["cloudRole"];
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
    cloudRole: naming.cloudRole,
  };
}
