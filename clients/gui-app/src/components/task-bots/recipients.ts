import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  chatRow,
  taskPanelChatList,
  threadParentId,
} from "@/components/task-bots/chat-rows";
import { botsForPane, classifiableChat } from "@/lib/bots-in-tasks";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * A chat a person can send something to: a bot the task panel lists, or a
 * thread it lists under one. A worker's chat has no message box, so it is
 * never one; nor is an archived chat or one the panel lists nowhere.
 */
export interface Recipient {
  readonly chatId: string;
  readonly kind: "bot" | "thread";
  /** As the task panel names it. */
  readonly title: string;
  /** A bot's saved look for its mascot; `null` for a thread. */
  readonly appearance: ChatAppearance | null;
  /**
   * False for a chat on another computer than the source: its agent cannot
   * read the source there, so it is shown but never sent to.
   */
  readonly canReceive: boolean;
}

/**
 * The task's recipients in the task panel's order: each bot in the order it
 * was added, followed by its threads, newest first.
 *
 * `sourceHostId` is the computer the content lives on, or `null` when it
 * lives on none in particular (an artifact is on every computer serving the
 * task). A chat bound to another computer cannot receive it; one with no
 * recorded computer adopts the tab's when opened, so it can. A bot that
 * cannot receive is listed alone, without its threads, and a thread that
 * cannot receive is left out.
 */
export function taskRecipients(
  state: TaskChatCensusState,
  sourceHostId: string | null,
): ReadonlyArray<Recipient> {
  const chats = state.chats.allIds.flatMap((id) => {
    const chat = chatRow(state.chats.byId, id);
    return chat === null ? [] : [chat];
  });
  const threadsByBot = new Map<string, ChatProjection[]>();
  for (const chat of chats) {
    const botId = threadParentId(chat);
    if (botId === null || recipientKind(state, chat) !== "thread") continue;
    const threads = threadsByBot.get(botId);
    if (threads === undefined) threadsByBot.set(botId, [chat]);
    else threads.push(chat);
  }
  const canReceive = (chat: ChatProjection): boolean =>
    sourceHostId === null ||
    chat.hostId === null ||
    chat.hostId === sourceHostId;
  return botsForPane(
    chats.map((chat) => classifiableChat(chat)),
    taskChatCensus(state),
  ).flatMap(({ id }) => {
    const bot = state.chats.byId[id];
    const botRecipient: Recipient = {
      chatId: bot.id,
      kind: "bot",
      title: displayTitle(bot.title, "bot"),
      appearance: bot.appearance ?? null,
      canReceive: canReceive(bot),
    };
    if (!botRecipient.canReceive) return [botRecipient];
    const threads = (threadsByBot.get(bot.id) ?? [])
      .filter(canReceive)
      .toSorted(newestFirst)
      .map((thread): Recipient => ({
        chatId: thread.id,
        kind: "thread",
        // The panel names an untitled thread by its anchor message, which
        // is not read here; it shows the panel's own fallback until its
        // first message titles it.
        title: threadDisplayTitle(thread.title, null),
        appearance: null,
        canReceive: true,
      }));
    return [botRecipient, ...threads];
  });
}

/**
 * The bot behind a chat: the nearest recipient above it in its parent chain,
 * a worker's bot or thread, a thread's bot. `null` when nothing above it is a
 * recipient.
 */
export function botBehindChat(
  state: TaskChatCensusState,
  chatId: string,
): string | null {
  const seen = new Set<string>([chatId]);
  let chat = chatRow(state.chats.byId, chatId);
  while (chat !== null) {
    const aboveId = threadParentId(chat) ?? chat.parentId;
    if (aboveId === null || seen.has(aboveId)) return null;
    seen.add(aboveId);
    chat = chatRow(state.chats.byId, aboveId);
    if (chat !== null && recipientKind(state, chat) !== null) return aboveId;
  }
  return null;
}

/**
 * The first of `preferredChatIds` that can receive, else the first recipient
 * that can, which is always a bot. `null` when none can receive.
 */
export function preferredRecipient(
  recipients: ReadonlyArray<Recipient>,
  preferredChatIds: ReadonlyArray<string | null>,
): Recipient | null {
  const receiving = recipients.filter((recipient) => recipient.canReceive);
  for (const chatId of preferredChatIds) {
    const preferred = receiving.find(
      (recipient) => recipient.chatId === chatId,
    );
    if (preferred !== undefined) return preferred;
  }
  return receiving.at(0) ?? null;
}

/**
 * Whether the task panel lists a chat as a bot, or as a thread under one. The
 * panel lists a thread someone has written in: one is made untitled and its
 * first message titles it, unless it branched from a message.
 */
function recipientKind(
  state: TaskChatCensusState,
  chat: ChatProjection,
): Recipient["kind"] | null {
  switch (taskPanelChatList(state, chat.id)) {
    case "bots":
      return "bot";
    case "threads":
      return chat.title.length > 0 || (chat.anchorMessageId ?? "").length > 0
        ? "thread"
        : null;
    case "agents":
    case null:
      return null;
  }
}

function newestFirst(left: ChatProjection, right: ChatProjection): number {
  if (right.updatedAt !== left.updatedAt)
    return right.updatedAt - left.updatedAt;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}
