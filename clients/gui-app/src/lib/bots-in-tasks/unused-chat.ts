import { isStoredBotGreeting } from "@/lib/bots-in-tasks/bot-greeting-row";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  readComposerDraftSnapshot,
  readStoredComposerDraftContent,
} from "@/stores/composer/composer-draft-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { readChatGreeting } from "@/stores/task-bots/chat-greeting-store";

/**
 * Whether a new bot or fresh thread of the person's is still unused, read
 * from what outlives this window: the chat's record, this device's greeting,
 * the transcript its session loaded and this device's draft.
 *
 * - `unused`: the viewer's own live new bot or fresh thread, loaded with
 *   nothing in it, nothing of this window's on its way to it and nothing
 *   typed for it in any window of this device.
 * - `kept`: anything else that has answered.
 * - `unknown`: its record or its transcript has not arrived here yet.
 */
export type ChatUse = "unused" | "kept" | "unknown";

/** The use of `chatId` in task `taskId`, read through its session on `sessionHostId`. */
export function readChatUse(
  taskId: string,
  chatId: string,
  sessionHostId: string,
): ChatUse {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return "unknown";
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return "unknown";
  if (!isViewersNewChat(chats[chatId])) return "kept";
  const session = getChatSessionRegistry().peek(taskId, chatId, sessionHostId);
  if (session === null) return "unknown";
  const conversation = session.store.getState();
  if (!conversation.snapshotLoaded) return "unknown";
  if (!isUnwritten(conversation)) return "kept";
  const address = { epicId: taskId, chatId };
  if (!isEmptyLandingDraftContent(readComposerDraftSnapshot(address).content)) {
    return "kept";
  }
  const stored = readStoredComposerDraftContent(address);
  return stored === null || isEmptyLandingDraftContent(stored)
    ? "unused"
    : "kept";
}

/**
 * Calls `answered` once the use of `chatId`, read now as `unknown`, is known,
 * or with `unknown` once `timeoutMs` has passed (`null`: it waits as long as
 * it is not cancelled). Returns the cancel; `answered` never runs before this
 * returns.
 */
export function whenChatUseKnown(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string;
  readonly timeoutMs: number | null;
  readonly answered: (use: ChatUse) => void;
}): () => void {
  const { taskId, chatId, sessionHostId } = input;
  const sessions = getChatSessionRegistry();
  const task = getOpenEpicRegistry().peek(taskId);
  let done = false;
  let watched: ChatSessionStoreHandle | null = null;
  let unwatchSession = (): void => undefined;
  let unwatchSessions = (): void => undefined;
  let unwatchRows = (): void => undefined;
  let timer: number | null = null;
  const stop = (): void => {
    done = true;
    unwatchSession();
    unwatchSessions();
    unwatchRows();
    if (timer !== null) window.clearTimeout(timer);
  };
  const finish = (use: ChatUse): void => {
    if (done) return;
    stop();
    input.answered(use);
  };
  // The session can come and go while the chat waits: watch whichever is live.
  const watchSession = (): void => {
    const session = sessions.peek(taskId, chatId, sessionHostId);
    if (session === watched) return;
    unwatchSession();
    watched = session;
    unwatchSession =
      session === null ? () => undefined : session.store.subscribe(check);
  };
  const check = (): void => {
    if (done) return;
    watchSession();
    const use = readChatUse(taskId, chatId, sessionHostId);
    if (use !== "unknown") finish(use);
  };
  watchSession();
  unwatchSessions = sessions.subscribe(check);
  if (task !== null) unwatchRows = task.store.subscribe(check);
  if (input.timeoutMs !== null) {
    timer = window.setTimeout(() => {
      finish("unknown");
    }, input.timeoutMs);
  }
  return () => {
    if (!done) stop();
  };
}

/**
 * A loaded conversation the person has not written in, and nothing of this
 * window's on its way to it. A new bot's own greeting (Traycer's opening and
 * the bot's turn answering it) is not the person's use: such a bot is reused
 * rather than another one added, which would greet, and cost, again.
 */
export function isUnwritten(state: ChatSessionState): boolean {
  return (
    state.snapshotLoaded &&
    state.transcriptWindow.rowCount === state.messages.length &&
    state.messages.every(
      (message) => message.role !== "user" || isStoredBotGreeting(message),
    ) &&
    state.queue.items.length === 0 &&
    state.pendingUserMessages.length === 0 &&
    Object.keys(state.pendingActions).length === 0
  );
}

/** The viewer's own live bot this device added, or a thread of theirs started fresh rather than from a message. */
function isViewersNewChat(chat: ChatProjection): boolean {
  if (!chat.ownedByViewer || chat.archivedAt !== null) return false;
  const freshThread =
    chat.threadOf !== undefined &&
    chat.threadOf.length > 0 &&
    (chat.anchorMessageId ?? null) === null;
  return freshThread || readChatGreeting(chat.id)?.script === "bot";
}
