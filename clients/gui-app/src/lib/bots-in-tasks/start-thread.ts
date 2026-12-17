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
import { withoutMarkdownMarks } from "@/lib/composer/mentions/mention-names-in-text";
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
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPaneOnLeft,
  openInSidePane,
  taskChatTileRef,
} from "./open-task-pane";
import { olderComputerCreateRefusal } from "./older-computer";
import { chatPowersNotice } from "./chat-powers";
import { readChatPowers } from "./use-chat-powers";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";

export interface BotThreadAnchor {
  readonly messageId: string;
  readonly at: number | null;
  readonly text: string;
}

const TITLE_MAX_CHARS = 48;
const THREAD_NEEDS_NEWER_COMPUTER_MESSAGE =
  "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.";

export function createsThreads(version: NegotiatedMethodVersion): boolean {
  const required = CREATE_CHAT_THREAD_REQUIREMENT.version;
  return (
    version !== null &&
    version !== false &&
    version.major === required.major &&
    version.minor >= required.minor
  );
}

export function threadPreviewLine(text: string): string {
  return (
    text
      .split(/\r\n?|\n/)
      .map((candidate) =>
        candidate
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
          .trim(),
      )
      .find((candidate) => withoutMarkdownMarks(candidate).trim().length > 0) ??
    ""
  );
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A preview line cut to a tab's width. */
export function threadPreviewTitle(line: string): string {
  const trimmed = line.trim();
  if (trimmed.length <= TITLE_MAX_CHARS) return trimmed;
  // Cut between graphemes, so an emoji or an accented letter is never split.
  let cut = 0;
  for (const { index, segment } of GRAPHEMES.segment(trimmed)) {
    if (index + segment.length > TITLE_MAX_CHARS - 1) break;
    cut = index + segment.length;
  }
  return `${trimmed.slice(0, cut).trimEnd()}…`;
}

export interface ThreadFork {
  readonly forkSource: CreateChatForkSourceV11;
  readonly worktreeIntent: WorktreeIntent | null;
}

function openDraft(
  epicId: string,
  thread: CreateChatThread | null,
  fork: ThreadFork | null,
  quote: JsonContent | null,
): void {
  const handle = getOpenEpicRegistry().peek(epicId);
  const userId = useAuthStore.getState().profile?.userId;
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(epicId);
  if (!handle || !userId || tabId === null) {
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
  void createChatDraft({ epicId, userId, hostId, thread, fork }, quote)
    .then((draft) => {
      if (
        useAuthStore.getState().profile?.userId !== userId ||
        useEpicCanvasStore.getState().resolveTabIdForEpic(epicId) !== tabId
      ) {
        return closeChatDraft(userId, draft.id);
      }
      const ref: ChatDraftTileRef = {
        type: "chat-draft",
        id: draft.id,
        instanceId: uuidv4(),
        hostId,
        name: displayTitle("", thread ? "thread" : "bot"),
      };
      if (thread) openInSidePane(epicId, ref);
      else openInBotsPaneOnLeft(epicId, ref);
    })
    .catch(() =>
      toast.error("Couldn't save the draft on this device. Try again."),
    );
}

export function createTaskBot(taskId: string): void {
  openDraft(taskId, null, null, null);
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

export function createBotThreadWithDraft(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  start: {
    readonly draft: JsonContent | null;
    readonly fork: ThreadFork | null;
  },
): void {
  openDraft(
    taskId,
    {
      botChatId,
      anchorMessageId: anchor?.messageId ?? null,
      anchorAt:
        anchor === null || anchor.at === null ? null : Math.round(anchor.at),
    },
    start.fork,
    start.draft,
  );
}

export type SideConversation =
  | { readonly kind: "thread"; readonly botChatId: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "fork" };

/** A worker can be forked. Failure to resolve a bot never authorizes a fork. */
export function sideConversationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (!handle)
    return {
      kind: "refused",
      message: "Reopen this conversation and try again.",
    };
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId))
    return {
      kind: "refused",
      message: "Reopen this conversation and try again.",
    };
  const source = chats[chatId];
  if (source.chatKind === "agent") return { kind: "fork" };
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  if (!botId || !Object.hasOwn(chats, botId))
    return {
      kind: "refused",
      message: "The bot for this conversation is unavailable.",
    };
  const bot = chats[botId];
  if (
    !bot.ownedByViewer ||
    bot.archivedAt !== null ||
    bot.hostId !== hostId ||
    source.hostId !== hostId ||
    bot.userId !== source.userId
  ) {
    return {
      kind: "refused",
      message: "Start the thread from your bot on its own computer.",
    };
  }
  const powers = readChatPowers(handle, bot.id, hostId);
  if (powers !== "full")
    return { kind: "refused", message: chatPowersNotice(powers, "bot") };
  if (bot.chatKind !== "bot")
    return {
      kind: "refused",
      message: "The bot for this conversation is unavailable.",
    };
  return threadDestination(taskId, hostId, bot.id);
}

function threadDestination(
  taskId: string,
  hostId: string,
  botChatId: string,
): SideConversation {
  const version = readNegotiatedMethodVersion(hostId, "epic.createChat");
  if (version === null)
    return {
      kind: "refused",
      message: "Reconnect to the bot's computer and try again.",
    };
  if (!createsThreads(version))
    return { kind: "refused", message: THREAD_NEEDS_NEWER_COMPUTER_MESSAGE };
  const older = olderComputerCreateRefusal(taskId, hostId);
  if (older !== null) return { kind: "refused", message: older };
  return { kind: "thread", botChatId };
}

export function openAskedThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string;
}): void {
  const handle = getOpenEpicRegistry().peek(input.taskId);
  if (handle === null) return;
  useEpicCanvasStore.getState().markArtifactPendingCreate(input.chatId);
  openInSidePane(
    input.taskId,
    taskChatTileRef({
      taskId: input.taskId,
      chatId: input.chatId,
      name: NEW_THREAD_TITLE,
      ownerHostId: input.hostId,
      ownerUserId: input.ownerUserId,
      sessionHostId: handle.hostId,
    }),
  );
}

export function openForkedThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | null;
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
    toast.error(TASK_UPDATING_MESSAGE, {
      id: `task-updating:${hostId}:${taskId}`,
    });
    return true;
  }
  return false;
}
