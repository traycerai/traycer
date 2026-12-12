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

const SPACE: JsonContent = { type: "text", text: " " };

/**
 * `content` with `mention` and a space after it at its end: in its last
 * paragraph, a space apart from the word before it, or in a new paragraph
 * after a quote or a code block. `null` when the draft already ends with the
 * same chat's chip, so a second press adds nothing.
 */
export function appendMentionToDraftContent(
  content: JsonContent,
  mention: JsonContent,
): JsonContent | null {
  const blocks = content.content ?? [];
  const last = blocks.at(-1);
  if (last?.type !== "paragraph") {
    return {
      ...content,
      content: [...blocks, { type: "paragraph", content: [mention, SPACE] }],
    };
  }
  const inline = last.content ?? [];
  const trimmed = withoutTrailingBlankText(inline);
  const end = trimmed.at(-1);
  if (end !== undefined && sameChatMention(end, mention)) return null;
  const gap = needsGapBefore(inline) ? [SPACE] : [];
  return {
    ...content,
    content: [
      ...blocks.slice(0, -1),
      { ...last, content: [...inline, ...gap, mention, SPACE] },
    ],
  };
}

/**
 * The caret at the end of `content`'s last paragraph, as editor positions: a
 * draft written with it opens with the caret after what was appended, also
 * where nothing focuses the editor and moves the caret there.
 */
export function draftEndSelection(content: JsonContent): {
  readonly from: number;
  readonly to: number;
} {
  const size = (content.content ?? []).reduce(
    (sum, node) => sum + editorNodeSize(node),
    0,
  );
  const end = Math.max(0, size - 1);
  return { from: end, to: end };
}

/**
 * The composer's blocks that hold content even when they hold none yet. Any
 * other node without content is a leaf (a chip, a line break, an attachment).
 */
const CONTAINER_NODES: ReadonlySet<string> = new Set([
  "paragraph",
  "blockquote",
  "sourcedQuote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "attachmentGroup",
]);

function editorNodeSize(node: JsonContent): number {
  if (node.type === "text") return (node.text ?? "").length;
  const children = node.content;
  if (children === undefined || children.length === 0) {
    return CONTAINER_NODES.has(node.type ?? "") ? 2 : 1;
  }
  return 2 + children.reduce((sum, child) => sum + editorNodeSize(child), 0);
}

function withoutTrailingBlankText(
  inline: ReadonlyArray<JsonContent>,
): ReadonlyArray<JsonContent> {
  let end = inline.length;
  while (end > 0 && isBlankText(inline[end - 1])) end -= 1;
  return inline.slice(0, end);
}

function isBlankText(node: JsonContent): boolean {
  return node.type === "text" && (node.text ?? "").trim().length === 0;
}

/** Whether the line's last word would touch a chip put right after it. */
function needsGapBefore(inline: ReadonlyArray<JsonContent>): boolean {
  const end = inline.at(-1);
  if (end === undefined || end.type === "hardBreak") return false;
  if (end.type !== "text") return true;
  return !/\s$/.test(end.text ?? "");
}

function sameChatMention(node: JsonContent, mention: JsonContent): boolean {
  if (node.type !== "mention") return false;
  const left = node.attrs ?? {};
  const right = mention.attrs ?? {};
  return (
    left.contextType === right.contextType &&
    left.epicId === right.epicId &&
    left.chatId === right.chatId
  );
}
