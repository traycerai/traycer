import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatMentionEntry,
  owningBotId,
} from "@/components/chat/composer/picker/task-bot-mention-entries";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatRowOf,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

type TaskChatsState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts"
>;

/** Where a chat that takes no person's message sends them instead. */
export interface MessageBotTargets {
  /** The bot the main button writes to. */
  readonly primary: TaskChatRow;
  /** The task's other bots the person can write to, for the menu. */
  readonly others: ReadonlyArray<TaskChatRow>;
}

/**
 * The bots a person can mention `chatId` to: the task's live bots, in the
 * order they were added, that `writable` admits. The main one is the bot
 * `chatId` belongs to (for an agent under a thread, that thread's bot); when
 * that bot is archived or cannot be written to, the first other bot is.
 * `null` when there is no bot to write to.
 */
export function messageBotTargets(
  state: TaskChatsState,
  chatId: string,
  writable: (bot: TaskChatRow) => boolean,
): MessageBotTargets | null {
  const census = censusOf({
    chatIds: state.chats.allIds,
    artifactIds: taskArtifactIds(state),
  });
  const bots = taskBotRows(state).filter(
    (bot) => bot.id !== chatId && !bot.pendingMove && writable(bot),
  );
  const ownBotId = owningBotId(state.chats.byId, chatId, census);
  const primary = bots.find((bot) => bot.id === ownBotId) ?? bots.at(0);
  if (primary === undefined) return null;
  return {
    primary,
    others: bots.filter((bot) => bot.id !== primary.id),
  };
}

/** The task's live bots, as rows, in the order they were added. */
export function taskBotRows(state: TaskChatsState): ReadonlyArray<TaskChatRow> {
  const census = censusOf({
    chatIds: state.chats.allIds,
    artifactIds: taskArtifactIds(state),
  });
  return botsForPane(
    state.chats.allIds.flatMap((id) => {
      const chat = chatRow(state.chats.byId, id);
      return chat === null ? [] : [classifiableChat(chat)];
    }),
    census,
  ).flatMap((bot) => {
    const chat = chatRow(state.chats.byId, bot.id);
    return chat === null ? [] : [taskChatRowOf(chat)];
  });
}

/**
 * The @-mention chip of the task's chat `chatId`, as the @-menu's Agents
 * category inserts it; `null` for a chat the task does not hold.
 */
export function taskChatMentionNode(
  state: TaskChatsState & Pick<OpenEpicState, "epic">,
  epicId: string,
  chatId: string,
): JsonContent | null {
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null) return null;
  const census = censusOf({
    chatIds: state.chats.allIds,
    artifactIds: taskArtifactIds(state),
  });
  const epicTitle = taskMentionTitleFromRawTitle(state.epic.title);
  const mention = mentionAttachmentFromSuggestion(
    chatMentionEntry(chat, {
      epicId,
      epicTitle,
      label: displayTitle(chat.title, chatTitleKind(chat, census)),
      description: epicTitle,
    }),
  );
  if (mention === null) return null;
  return { type: "mention", attrs: mentionAttrsFromAttachment(mention) };
}
