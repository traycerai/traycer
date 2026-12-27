import {
  owningBotId,
  taskChatMentionEntry,
} from "@/components/chat/composer/picker/task-bot-mention-entries";
import { chatRow } from "@/components/task-bots/chat-rows";
import { EMPTY_CHAT_RECORD_STARTERS } from "@/stores/epics/open-epic/chat-record-starters";
import {
  taskChatRowOf,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  botsForPane,
  classifiableChat,
  isSettledBot,
} from "@/lib/bots-in-tasks";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import type { MentionAttachment } from "@/lib/composer/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** A bot's row here is never asked who started it, only a thread's is. */
const BOT_ROW_STARTERS = EMPTY_CHAT_RECORD_STARTERS;

/** Where a chat that takes no person's message sends them instead. */
export interface MessageBotTargets {
  /** The bot the main button writes to. */
  readonly primary: TaskChatRow;
  /** The task's other bots the person can write to, for the menu. */
  readonly others: ReadonlyArray<TaskChatRow>;
}

/**
 * The bots a person can mention `chatId` to: the task's live bots, in the
 * order they were added, that `usable` admits. The main one is the bot
 * `chatId` belongs to (for an agent under a thread, that thread's bot); when
 * that bot is archived or not usable, the first usable one is. `null` when
 * there is none.
 */
export function messageBotTargets(
  state: TaskChatCensusState,
  chatId: string,
  usable: (bot: TaskChatRow) => boolean,
): MessageBotTargets | null {
  const bots = taskBotRows(state).filter(
    (bot) => bot.id !== chatId && !bot.pendingMove && usable(bot),
  );
  const ownBotId = owningBotId(state.chats.byId, chatId, taskChatCensus(state));
  const primary = bots.find((bot) => bot.id === ownBotId) ?? bots.at(0);
  if (primary === undefined) return null;
  return {
    primary,
    others: bots.filter((bot) => bot.id !== primary.id),
  };
}

/**
 * The task's bot `botId` as it is now, while it is a live bot of the task
 * and not on its way to another computer; `null` otherwise, an archived one
 * included. The one row a press reads again, rather than the whole list.
 */
export function currentTaskBot(
  state: TaskChatCensusState,
  botId: string,
): TaskChatRow | null {
  const chat = chatRow(state.chats.byId, botId);
  if (chat === null || chat.archivedAt !== null || chat.pendingMove) {
    return null;
  }
  return isSettledBot(classifiableChat(chat), taskChatCensus(state))
    ? taskChatRowOf(chat, BOT_ROW_STARTERS)
    : null;
}

/** The task's live bots, as rows, in the order they were added. */
export function taskBotRows(
  state: TaskChatCensusState,
): ReadonlyArray<TaskChatRow> {
  return botsForPane(
    state.chats.allIds.flatMap((id) => {
      const chat = chatRow(state.chats.byId, id);
      return chat === null ? [] : [classifiableChat(chat)];
    }),
    taskChatCensus(state),
  ).flatMap((bot) => {
    const chat = chatRow(state.chats.byId, bot.id);
    return chat === null ? [] : [taskChatRowOf(chat, BOT_ROW_STARTERS)];
  });
}

/**
 * The @-mention chip of the task's chat `chatId`, as the @-menu inserts it
 * (`taskChatMentionEntry`); `null` for a chat the task does not hold.
 */
export function taskChatMention(
  state: TaskChatCensusState & Pick<OpenEpicState, "epic">,
  epicId: string,
  chatId: string,
): MentionAttachment | null {
  const entry = taskChatMentionEntry({
    state,
    epicId,
    epicTitle: taskMentionTitleFromRawTitle(state.epic.title),
    chatId,
    currentChatId: null,
  });
  return entry === null ? null : mentionAttachmentFromSuggestion(entry);
}
