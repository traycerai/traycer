import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import { chatRow } from "@/components/task-bots/chat-rows";
import { startedByViewer } from "@/components/task-bots/task-panel/task-thread-state";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  isSettledBot,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { threadNameFromAnchor } from "@/lib/bots-in-tasks/thread-title";
import { contentHasInput } from "@/lib/composer/composer-content";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { Chat, ComputerClient } from "../../client";
import { onAccountLeft } from "../auth/account-scope";
import { addChat } from "../create/creation";
import type { Navigator, TaskRef } from "../shell/navigator";
import { toast } from "../shell/toast";
import { readTask, type TaskLive, withTask } from "./live";
import {
  createThread,
  failureText,
  ownerOf,
  Refusal,
  type ChatPlace,
  type ThreadAnchor,
} from "./writes";

/**
 * The computer of the newest bot this person started in the task, which is
 * where the reference puts the next one. Null before there is one.
 */
function lastBotHostId(live: TaskLive, viewerId: string): string | null {
  const census = censusOf({
    chatIds: live.rows.map((chat) => chat.id),
    uncheckedChatIds: live.uncheckedChatIds,
  });
  return (
    live.rows
      .filter(
        (chat) =>
          chat.hostId !== null &&
          chat.hostId !== POOL_HOST_ID &&
          isSettledBot(classifiableChat(chat), census) &&
          startedByViewer(chat, viewerId),
      )
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .at(0)?.hostId ?? null
  );
}

/** Creations still running, so a second tap gets the chat of the first. */
const creating = new Map<string, Promise<Chat>>();

function once(key: string, create: () => Promise<Chat>): Promise<Chat> {
  const running = creating.get(key);
  if (running) return running;
  const started = create().finally(() => creating.delete(key));
  creating.set(key, started);
  return started;
}

/** The last empty bot New made in a task, and the last empty thread of a bot. */
const made = new Map<string, Chat>();
onAccountLeft(() => made.clear());

/** Not for a chat that was still being created when its person signed out. */
function remember(computer: ComputerClient, key: string, chat: Chat): void {
  if (computer.remote?.signal.aborted === false) made.set(key, chat);
}

/**
 * The chat last made under `key` while nothing was typed, sent or set in it,
 * so that a second New does not leave an empty one behind.
 */
function unusedOf(
  computer: ComputerClient,
  taskId: string,
  key: string,
): Chat | null {
  const chat = made.get(key);
  if (chat === undefined) return null;
  const { census, activity } = readTask(computer, taskId);
  const row = chatRow(census.chats.byId, chat.id);
  if (row === null) return null;
  const unused =
    row.firstMessageAt === null &&
    row.archivedAt === null &&
    row.title === "" &&
    row.description === undefined &&
    row.appearance === undefined &&
    !activity.working.has(chat.id) &&
    !contentHasInput(
      readComposerDraftSnapshot({ epicId: taskId, chatId: chat.id }).content,
    );
  if (unused) return chat;
  made.delete(key);
  return null;
}

/** `chat` as the serving computer's screens open it. */
function placed(chat: Chat, owner: ComputerClient, serving: ComputerClient) {
  const hostId = owner.remote?.hostId;
  return hostId === undefined || hostId === serving.remote?.hostId
    ? chat
    : { ...chat, remoteHostId: hostId };
}

/**
 * Creates an empty bot in the task and returns its chat, ready for
 * `navigator.openChat`. `hostId` null puts it on the computer of the person's
 * last bot in the task, or on the serving one when that cannot be reached.
 */
export function createBot(
  computer: ComputerClient,
  task: TaskRef,
  hostId: string | null,
): Promise<Chat> {
  return once(JSON.stringify([task.id, "bot", hostId]), async () => {
    const chatId = globalThis.crypto.randomUUID();
    const { remote } = computer;
    if (remote === null) {
      const chat = await addChat(null, task.id, null, chatId);
      computer.addSample?.(task, chat, "");
      return chat;
    }
    const owner =
      hostId === null
        ? await ownerOf(
            computer,
            lastBotHostId(readTask(computer, task.id), remote.userId),
          ).catch(() => computer)
        : await ownerOf(computer, hostId);
    if (owner.remote === null) throw new Refusal("Reconnect to this computer.");
    return placed(
      await addChat(owner.remote, task.id, null, chatId),
      owner,
      computer,
    );
  });
}

/** The bot New bot opens: the last one it made while that is still unused. */
export async function freshBot(
  computer: ComputerClient,
  task: TaskRef,
): Promise<Chat> {
  const unused = unusedOf(computer, task.id, task.id);
  if (unused !== null) return unused;
  const chat = await createBot(computer, task, null);
  remember(computer, task.id, chat);
  return chat;
}

/**
 * An empty worker or thread of `bot`, on the bot's computer. For a thread it
 * is the last one made while that is still unused.
 */
export function createUnder(
  computer: ComputerClient,
  task: TaskRef,
  kind: "worker" | "thread",
  bot: ChatPlace,
): Promise<Chat> {
  if (kind === "thread") return createThreadOf(computer, task, bot, "", null);
  return once(JSON.stringify([task.id, kind, bot.chatId]), async () => {
    const chatId = globalThis.crypto.randomUUID();
    if (computer.remote === null) {
      const chat = await addChat(null, task.id, bot.chatId, chatId);
      computer.addSample?.(task, chat, "");
      return chat;
    }
    const owner = await ownerOf(computer, bot.hostId);
    if (owner.remote === null) throw new Refusal("Reconnect to this computer.");
    return placed(
      await addChat(owner.remote, task.id, bot.chatId, chatId),
      owner,
      computer,
    );
  });
}

function createThreadOf(
  computer: ComputerClient,
  task: TaskRef,
  bot: ChatPlace,
  title: string,
  anchor: ThreadAnchor | null,
): Promise<Chat> {
  const key = JSON.stringify([
    task.id,
    "thread",
    bot.chatId,
    anchor?.messageId ?? null,
  ]);
  const unused = anchor === null ? unusedOf(computer, task.id, key) : null;
  if (unused !== null) return Promise.resolve(unused);
  return once(key, async () => {
    const chatId = globalThis.crypto.randomUUID();
    const now = Date.now();
    const chat: Chat = {
      id: chatId,
      title: title || "New thread",
      kind: "thread",
      parentId: bot.chatId,
      threadOf: bot.chatId,
      createdAt: now,
      updatedAt: now,
    };
    if (computer.remote === null) {
      computer.addSample?.(task, chat, "");
      return chat;
    }
    const owner = await ownerOf(computer, bot.hostId);
    const id = await createThread(computer, bot, chatId, title, anchor);
    const opened = placed({ ...chat, id }, owner, computer);
    if (anchor === null) remember(computer, key, opened);
    return opened;
  });
}

/** The person's first live thread of `botId` from this message, or null. */
function threadAt(
  { census }: TaskLive,
  botId: string,
  messageId: string,
): ChatProjection | null {
  const { byId } = census.chats;
  const bot = chatRow(byId, botId);
  if (bot === null) return null;
  return (
    Object.values(byId)
      .filter(
        (chat) =>
          chat.anchorMessageId === messageId &&
          chat.ownedByViewer &&
          chat.archivedAt === null &&
          (chat.hostId === null) === (bot.hostId === null) &&
          threadListedUnderBot(
            {
              threadOf: chat.threadOf,
              hostId: chat.hostId,
              userId: chat.userId,
            },
            bot,
          ),
      )
      .sort((a, b) => a.createdAt - b.createdAt)
      .at(0) ?? null
  );
}

/** How long to wait for the task's chats before starting another thread. */
const LIST_TIMEOUT_MS = 5_000;

/**
 * Opens the person's thread from a message of their bot, starting one named
 * after the message when there is none. `computer` is the one the app works
 * through, not the bot's own.
 */
export async function openThreadAt(
  navigator: Navigator,
  computer: ComputerClient,
  task: TaskRef,
  bot: ChatPlace,
  anchor: ThreadAnchor & { readonly text: string },
): Promise<void> {
  const existing = await withTask(computer, task.id, async (held) => {
    await held.until(({ status }) => status !== "loading", LIST_TIMEOUT_MS);
    return threadAt(held.current(), bot.chatId, anchor.messageId);
  });
  if (existing !== null) {
    navigator.openChatId(task, existing.id, null);
    return;
  }
  await openNew(navigator, task, "thread", () =>
    createThreadOf(
      computer,
      task,
      bot,
      threadNameFromAnchor(anchor.text),
      anchor,
    ),
  );
}

/** The person's live bots, which a new worker or thread can go under. */
export function ownBots(live: TaskLive) {
  const census = censusOf({
    chatIds: live.rows.map((chat) => chat.id),
    uncheckedChatIds: live.uncheckedChatIds,
  });
  return live.rows.filter(
    (chat) =>
      chat.archivedAt === null &&
      chat.ownedByViewer &&
      !chat.pendingMove &&
      classifyTaskChat(classifiableChat(chat), census) === "bot",
  );
}

/** Creates the chat and shows it, or says why it could not. */
export async function openNew(
  navigator: Navigator,
  task: TaskRef,
  what: "bot" | "worker" | "thread",
  create: () => Promise<Chat>,
): Promise<void> {
  try {
    navigator.openChat(task, await create(), null);
  } catch (error) {
    toast({
      tone: "error",
      message: failureText(error, `Couldn’t create the ${what}. Try again.`),
    });
  }
}
