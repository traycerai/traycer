import {
  hasThreadHeader,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
import { knownChatOwnerMismatch } from "@/components/task-bots/chat-authority";
import { readChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import {
  openInBotsPaneOnLeft,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** Whose chat a tile shows, as its open-expectation names it. */
export interface ThreadTitleOwner {
  readonly ownerUserId: string | null;
  readonly withheld: boolean;
}

/**
 * The address the tile's open-expectation is filed under: the thread's owning
 * computer when the tile names one, else the host its tab is bound to.
 */
export function threadTitleAddress(
  taskId: string,
  chatId: string,
  sessionHostId: string,
  owner: TileChatOwner,
): {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
} {
  return { epicId: taskId, chatId, hostId: owner.hostId ?? sessionHostId };
}

/**
 * Whether the record is the tile's chat: not while an unconfirmed open
 * withholds the tile, and not when its computer or its owner is known to be
 * another.
 */
export function threadMatchesTile(
  chat: ChatProjection,
  sessionHostId: string,
  owner: TileChatOwner,
  titleOwner: ThreadTitleOwner,
): boolean {
  const tileHostId = owner.hostId ?? sessionHostId;
  return (
    !titleOwner.withheld &&
    (chat.hostId === null || chat.hostId === tileHostId) &&
    (titleOwner.ownerUserId === null ||
      chat.userId === null ||
      titleOwner.ownerUserId === chat.userId)
  );
}

/**
 * The bot of the thread the tile shows, when the task holds that thread as
 * the tile's chat ({@link threadMatchesTile}) and holds its bot with no known
 * owner of the two that differs: the bot the header's bot button opens. `null`
 * otherwise, also when that bot is a worker now.
 */
export function tileThreadBot(
  state: Pick<OpenEpicState, "chats">,
  tile: {
    readonly chatId: string;
    readonly sessionHostId: string;
    readonly owner: TileChatOwner;
  },
  titleOwner: ThreadTitleOwner,
): ChatProjection | null {
  const { chatId, sessionHostId, owner } = tile;
  if (!hasThreadHeader(state, chatId, owner)) return null;
  const chats = state.chats.byId;
  const thread = chats[chatId];
  if (!threadMatchesTile(thread, sessionHostId, owner, titleOwner)) {
    return null;
  }
  const botChatId = thread.threadOf;
  if (botChatId === undefined || !Object.hasOwn(chats, botChatId)) return null;
  const bot = chats[botChatId];
  return bot.chatKind === "agent" || knownChatOwnerMismatch(thread, bot)
    ? null
    : bot;
}

/**
 * Brings the bot's own chat back as its tab in the task's bots pane, which
 * opens on the left when the task has none.
 */
export function openBotChat(input: {
  readonly taskId: string;
  readonly threadChatId: string;
  readonly botChatId: string;
  readonly sessionHostId: string;
  readonly owner: TileChatOwner;
  readonly instanceId: string;
}): void {
  const { taskId, threadChatId, botChatId, sessionHostId, owner } = input;
  const titleOwner = readChatTitleOwner(
    threadTitleAddress(taskId, threadChatId, sessionHostId, owner),
    input.instanceId,
    owner.userId ?? undefined,
  );
  if (titleOwner.withheld) return;
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const bot = tileThreadBot(
    handle.store.getState(),
    { chatId: threadChatId, sessionHostId, owner },
    titleOwner,
  );
  if (bot === null || bot.id !== botChatId) return;
  openInBotsPaneOnLeft(
    taskId,
    taskChatTileRef({
      taskId,
      chatId: bot.id,
      name: displayTitle(bot.title, "bot"),
      ownerHostId: bot.hostId,
      ownerUserId: bot.userId,
      sessionHostId: handle.hostId,
    }),
  );
}
