import { toast } from "sonner";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import {
  createBotThread,
  sideConversationOf,
} from "@/lib/bots-in-tasks/start-thread";
import { chatForkSource } from "@/lib/chats/chat-fork-source";
import { sourceOwnerUserId } from "@/lib/chats/cross-question-thread";
import { threadForkWorktreeIntent } from "@/lib/worktree/fork-workspace-seed";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";

/**
 * Create thread on a bubble in a thread: a new thread of the same bot beside
 * it, routed as `/side` and Cross Question are (`sideConversationOf`). It is
 * a fork of `chatId` through the finished turn `assistantMessageId`, and works
 * where the thread's message box shows: its binding with any unsent pick
 * staged over it (`threadForkWorktreeIntent`). It names no message it started
 * from: the host looks a thread's starting message up in its bot's own
 * conversation, which a thread's message is not in. Untitled until its first
 * message names it, as a thread from a bot's bubble is. Nothing is created
 * until the person sends from the draft it opens.
 */
export function startThreadFromThreadMessage(input: {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the thread's tab is bound to. */
  readonly hostId: string;
  readonly assistantMessageId: string;
  readonly worktreeBinding: WorktreeBinding | null;
}): void {
  const side = sideConversationOf(input.taskId, input.chatId, input.hostId);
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
  createBotThread(input.taskId, side.botChatId, null, {
    forkSource: chatForkSource(
      {
        sourceChatId: input.chatId,
        assistantMessageId: input.assistantMessageId,
        interviewBlockId: null,
        carriedInterviews: "settled",
      },
      sourceOwnerUserId(input.taskId, input.chatId),
    ),
    worktreeIntent: threadForkWorktreeIntent(
      input.worktreeBinding,
      stagedIntent,
    ),
    titlePrefix: null,
  });
}
