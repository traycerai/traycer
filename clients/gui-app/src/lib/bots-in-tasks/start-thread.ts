import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type {
  CreateChatForkSourceV11,
  CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  CREATE_CHAT_THREAD_REQUIREMENT,
  readNegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createChatDraft,
  closeChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPaneOnLeft,
  openInSidePane,
  openThread,
  taskChatTileRef,
} from "./open-task-pane";
import { olderComputerCreateRefusal } from "./older-computer";
import { chatPowersNotice } from "./chat-powers";
import { readChatPowers } from "./use-chat-powers";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  prefixedThreadTitle,
  threadNameFromAnchor,
  threadPreviewLine,
  threadPreviewTitle,
} from "./thread-title";

export { prefixedThreadTitle, threadPreviewLine, threadPreviewTitle };

/** The bot message a thread is branched from. */
export interface BotThreadAnchor {
  /** The bubble's content-block id. */
  readonly messageId: string;
  /** When the bubble was sent, in ms, or `null` when the transcript does not say. */
  readonly at: number | null;
  /** The displayed text, used for replies and to name a thread from it. */
  readonly text: string;
}

const THREAD_NEEDS_NEWER_COMPUTER_MESSAGE =
  "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.";

/** Whether the host can represent a thread. First Send requires 1.8 at dispatch. */
export function createsThreads(version: NegotiatedMethodVersion): boolean {
  const required = CREATE_CHAT_THREAD_REQUIREMENT.version;
  return (
    version !== null &&
    version !== false &&
    version.major === required.major &&
    version.minor >= required.minor
  );
}

/** What a thread forked from its bot or from a thread of that bot carries. */
export interface ThreadFork {
  readonly forkSource: CreateChatForkSourceV11;
  /** The source thread's own workspace, or `null` for the bot's folders. */
  readonly worktreeIntent: WorktreeIntent | null;
  /**
   * Preamble prepended to the thread's title (e.g. `"Cross Question"` ->
   * `"Cross Question - …"`), or `null` to leave the thread untitled until its
   * first message names it on the host.
   */
  readonly titlePrefix: string | null;
}

function openDraft(
  epicId: string,
  target: {
    readonly thread: CreateChatThread | null;
    readonly fork: ThreadFork | null;
    readonly anchorTitle: string | null;
  },
  quote: JsonContent | null,
): void {
  const { thread, fork, anchorTitle } = target;
  const handle = getOpenEpicRegistry().peek(epicId);
  const userId = useAuthStore.getState().profile?.userId;
  const initialCanvas = useEpicCanvasStore.getState();
  const tabId = initialCanvas.resolveTabIdForEpic(epicId);
  if (
    !handle ||
    !userId ||
    tabId === null ||
    !initialCanvas.openTabOrder.includes(tabId)
  ) {
    toast.error("Open this task and sign in to start a conversation.");
    return;
  }
  let hostId = handle.hostId;
  if (thread !== null) {
    const chats = handle.store.getState().chats.byId;
    const bot = Object.hasOwn(chats, thread.botChatId)
      ? chats[thread.botChatId]
      : null;
    if (bot?.chatKind !== "bot" || bot.archivedAt !== null || !bot.hostId) {
      toast.error(
        "This bot or its computer is unavailable. Reopen the bot and try again.",
      );
      return;
    }
    hostId = bot.hostId;
    const powers = readChatPowers(handle, bot.id, hostId);
    if (powers !== "full") {
      toast.error(chatPowersNotice(powers, "bot"));
      return;
    }
  }
  void createChatDraft(
    { epicId, userId, hostId, thread, fork, anchorTitle },
    quote,
  )
    .then((draft) => {
      const canvas = useEpicCanvasStore.getState();
      if (
        useAuthStore.getState().profile?.userId !== userId ||
        canvas.resolveTabIdForEpic(epicId) !== tabId ||
        !canvas.openTabOrder.includes(tabId)
      ) {
        return closeChatDraft(userId, draft.id);
      }
      const initialTitle =
        fork === null || fork.titlePrefix === null
          ? (anchorTitle ?? "")
          : prefixedThreadTitle(
              fork.titlePrefix,
              extractPlainTextFromComposerJSONContent(draft.content),
            );
      const ref: ChatDraftTileRef = {
        type: "chat-draft",
        id: draft.id,
        instanceId: uuidv4(),
        hostId,
        name: displayTitle(initialTitle, thread ? "thread" : "bot"),
      };
      if (thread) openInSidePane(epicId, ref);
      else openInBotsPaneOnLeft(epicId, ref);
    })
    .catch(() =>
      toast.error("Couldn't save the draft on this device. Try again."),
    );
}

export function createTaskBot(taskId: string): void {
  openDraft(taskId, { thread: null, fork: null, anchorTitle: null }, null);
}

export function startFreshThread(taskId: string, botChatId: string): void {
  createBotThread(taskId, botChatId, null, null);
}

export function createBotThread(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  fork: ThreadFork | null,
): void {
  createBotThreadWithDraft(taskId, botChatId, anchor, { draft: null, fork });
}

/**
 * Whether `chat` is the person's own live thread of `bot` from the message
 * `anchorMessageId`, on the bot's computer.
 */
export function isViewersThreadAt(
  chat: ChatProjection,
  bot: { readonly id: string; readonly hostId: string | null },
  anchorMessageId: string,
): boolean {
  return (
    chat.threadOf === bot.id &&
    chat.anchorMessageId === anchorMessageId &&
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    chat.hostId === bot.hostId
  );
}

/**
 * The person's thread of `botChatId` from the message `anchorMessageId`: the
 * earliest created, which is the one the host adds a first Send from that
 * message to. `null` when the app knows of none.
 */
export function viewersThreadAt(
  chats: Readonly<Record<string, ChatProjection>>,
  botChatId: string,
  anchorMessageId: string,
): ChatProjection | null {
  if (!Object.hasOwn(chats, botChatId)) return null;
  const bot = chats[botChatId];
  let earliest: ChatProjection | null = null;
  for (const chat of Object.values(chats)) {
    if (!isViewersThreadAt(chat, bot, anchorMessageId)) continue;
    if (earliest === null || chat.createdAt < earliest.createdAt)
      earliest = chat;
  }
  return earliest;
}

/**
 * Open the person's thread from `anchor` when the app knows of one, with its
 * box as it is; otherwise open a draft of a new one, created at its first
 * Send. `null` makes a fresh thread.
 */
export function createBotThreadWithDraft(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  start: {
    readonly draft: JsonContent | null;
    readonly fork: ThreadFork | null;
  },
): void {
  if (anchor !== null) {
    const chats = getOpenEpicRegistry().peek(taskId)?.store.getState()
      .chats.byId;
    const existing =
      chats === undefined
        ? null
        : viewersThreadAt(chats, botChatId, anchor.messageId);
    if (existing !== null) {
      openThread(taskId, existing.id);
      return;
    }
  }
  openDraft(
    taskId,
    {
      thread: {
        botChatId,
        anchorMessageId: anchor?.messageId ?? null,
        anchorAt:
          anchor === null || anchor.at === null ? null : Math.round(anchor.at),
      },
      fork: start.fork,
      anchorTitle: anchorTitle(anchor),
    },
    start.draft,
  );
}

/** The name `anchor` gives a thread from it, or `null` when it gives none. */
function anchorTitle(anchor: BotThreadAnchor | null): string | null {
  if (anchor === null) return null;
  const name = threadNameFromAnchor(anchor.text);
  return name.length === 0 ? null : name;
}

export type SideConversation =
  | { readonly kind: "thread"; readonly botChatId: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "fork" };

const FORK: SideConversation = { kind: "fork" };

const BOT_ON_ANOTHER_COMPUTER: SideConversation = {
  kind: "refused",
  message: "Start the thread from your bot on its own computer.",
};

/**
 * Where `/btw`, `/side` and Cross Question send a fork of `chatId`: the same
 * place as an explicit Fork ({@link forkDestinationOf}), except that the
 * person's own bot asked from another computer than its own, or from a chat
 * that is not that person's, is refused rather than forked without a word.
 */
export function sideConversationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  return threadOrForkOf(taskId, chatId, hostId, BOT_ON_ANOTHER_COMPUTER);
}

/**
 * Where `ChatForkDialog` routes an explicit Fork: a same-host fork of the
 * viewer's live bot (or one of its threads) on a thread-capable computer makes
 * a thread of that bot, while cross-host, teammate, archived, worker, older-host
 * and unprojected forks stay plain forks.
 */
export function forkDestinationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  return threadOrForkOf(taskId, chatId, hostId, FORK);
}

/**
 * A fork of the person's own live bot, or of one of its threads, becomes a
 * thread of that bot. Every other chat is forked as before: a worker, a chat
 * whose kind or bot is not settled, a teammate's bot, an archived bot, a chat
 * on a computer that cannot make threads, and any chat of a task with no live
 * session. `onMismatch` is what the person's own bot gets when it is asked
 * from another computer or from someone else's chat.
 */
function threadOrForkOf(
  taskId: string,
  chatId: string,
  hostId: string,
  onMismatch: SideConversation,
): SideConversation {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (!handle) return FORK;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return FORK;
  const source = chats[chatId];
  if (source.chatKind === "agent") return FORK;
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  if (!botId || !Object.hasOwn(chats, botId)) return FORK;
  const bot = chats[botId];
  if (bot.chatKind !== "bot" || !bot.ownedByViewer || bot.archivedAt !== null) {
    return FORK;
  }
  if (
    bot.userId !== source.userId ||
    bot.hostId !== hostId ||
    source.hostId !== hostId
  ) {
    return onMismatch;
  }
  if (!createsThreads(readNegotiatedMethodVersion(hostId, "epic.createChat")))
    return FORK;
  const powers = readChatPowers(handle, bot.id, hostId);
  if (powers !== "full")
    return { kind: "refused", message: chatPowersNotice(powers, "bot") };
  const older = olderComputerCreateRefusal(taskId, hostId);
  return older === null
    ? { kind: "thread", botChatId: bot.id }
    : { kind: "refused", message: older };
}

/**
 * Open the thread `chatId` this client is creating for `/btw` in the task's
 * side pane, as soon as it is asked. It is marked as being created, so the
 * tab stays open until the thread is among the task's rows; the question's
 * handoff then owns that mark.
 */
export function openAskedThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string;
  /** The title it was created with, `""` for untitled. */
  readonly name: string;
}): void {
  const handle = getOpenEpicRegistry().peek(input.taskId);
  if (handle === null) return;
  useEpicCanvasStore.getState().markArtifactPendingCreate(input.chatId);
  openInSidePane(
    input.taskId,
    taskChatTileRef({
      taskId: input.taskId,
      chatId: input.chatId,
      name: input.name.length === 0 ? NEW_THREAD_TITLE : input.name,
      ownerHostId: input.hostId,
      ownerUserId: input.ownerUserId,
      sessionHostId: handle.hostId,
    }),
  );
}

/**
 * Open the thread `chatId` this client has just forked on `hostId` in the
 * task's side pane, once it is among the task's rows (`openCreatedThread`).
 * A fork that asks a question opens through {@link openAskedThread} instead.
 */
export function openForkedThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | null;
  /** The title it was created with, `""` for untitled. */
  readonly name: string;
}): void {
  const handle = getOpenEpicRegistry().peek(input.taskId);
  if (handle === null) return;
  openCreatedThread({
    taskId: input.taskId,
    chatId: input.chatId,
    name: input.name,
    ownerHostId: input.hostId,
    ownerUserId: input.ownerUserId,
    sessionHostId: handle.hostId,
  });
}

/**
 * Say why a thread was not made, for the refusals only a thread meets: its
 * computer turned out to run a Traycer that cannot make threads, its store
 * cannot hold one yet, or its task is being updated. Returns whether it was
 * one of them; any other error is the caller's to report.
 */
export function reportThreadCreateRefusal(
  taskId: string,
  hostId: string,
  error: HostRpcError,
): boolean {
  if (error instanceof HostMethodVersionUnsatisfiedError) {
    toast.error(THREAD_NEEDS_NEWER_COMPUTER_MESSAGE);
    return true;
  }
  if (error.code === "CHAT_STORE_FEATURE_UNAVAILABLE") {
    toast.error("This task can't hold threads yet.");
    return true;
  }
  if (error.code === "TASK_UPDATING") {
    const handle = getOpenEpicRegistry().peek(taskId);
    if (handle === null) toast.error(TASK_UPDATING_MESSAGE);
    else showTaskUpdatingToast(handle, hostId);
    return true;
  }
  return false;
}

const taskUpdatingToastWatches = new Map<string, () => void>();

/** Only the task's own status lane can dismiss this host's refusal. */
function showTaskUpdatingToast(
  handle: OpenEpicStoreHandle,
  hostId: string,
): void {
  const id = `task-updating:${hostId}:${handle.epicId}`;
  const stopWatching = (): void => {
    taskUpdatingToastWatches.get(id)?.();
    taskUpdatingToastWatches.delete(id);
  };
  stopWatching();
  toast.error(TASK_UPDATING_MESSAGE, {
    id,
    onDismiss: stopWatching,
    onAutoClose: stopWatching,
  });
  if (hostId !== handle.hostId) return;
  taskUpdatingToastWatches.set(
    id,
    handle.store.subscribe((state) => {
      if (state.chatMigration.result?.chatCreateReadiness !== "ready") return;
      stopWatching();
      toast.dismiss(id);
    }),
  );
}
