import { toast } from "sonner";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import {
  createForkedBotThread,
  sideConversationOf,
  type ThreadFork,
} from "@/lib/bots-in-tasks/start-thread";
import { chatForkSource } from "@/lib/chats/chat-fork-source";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { threadForkWorktreeIntent } from "@/lib/worktree/fork-workspace-seed";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";

/**
 * Create thread on a bot's reply in a thread: a draft of a new thread of the
 * same bot, forked from `chatId` through the chosen turn
 * `assistantMessageId`. It starts untitled.
 */
export function startThreadFromThreadMessage(input: {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the thread's tab is bound to. */
  readonly hostId: string;
  readonly assistantMessageId: string;
  /** The text of the bubble it is started from. */
  readonly text: string;
  readonly worktreeBinding: WorktreeBinding | null;
}): void {
  const side = sideConversationOf(
    input.taskId,
    input.chatId,
    input.hostId,
    sourceOwnerUserId(input.taskId, input.chatId),
  );
  if (side.kind === "refused") {
    toast.error(side.message);
    return;
  }
  // A worker forks through the dialog, and a bot's own bubble starts its
  // thread from the message instead (`CourierCreateThreadButton`).
  if (side.kind === "fork" || side.botChatId === input.chatId) return;
  const stagedIntent = readStagedWorktreeIntent({
    surface: "owner",
    hostId: input.hostId,
    epicId: input.taskId,
    ownerKind: "chat",
    ownerId: input.chatId,
  });
  const fork: ThreadFork = {
    forkSource: chatForkSource(
      {
        sourceChatId: input.chatId,
        assistantMessageId: input.assistantMessageId,
      },
      sourceOwnerUserId(input.taskId, input.chatId),
    ),
    worktreeIntent: threadForkWorktreeIntent(
      input.worktreeBinding,
      stagedIntent,
    ),
  };
  createForkedBotThread(input.taskId, side.botChatId, {
    fork,
    startMessage: { from: "bot", text: input.text },
  });
}

/** The owner the task's rows give `chatId`, for the fork's owner hint. */
function sourceOwnerUserId(taskId: string, chatId: string): string | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const chats = handle.store.getState().chats.byId;
  return Object.hasOwn(chats, chatId) ? chats[chatId].userId : null;
}
