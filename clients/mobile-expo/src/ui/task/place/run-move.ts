import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  beginChatLiveMove,
  clearChatLiveMoveForOperation,
  completeChatLiveMoveRequest,
  failChatLiveMove,
  isChatLiveMoveSuperseded,
} from "@/lib/chats/chat-live-move-state";
import type { Chat, ComputerClient, Task } from "../../../client";
import { toast } from "../../shell/toast";
import { refreshTask } from "../live";
import {
  failureText,
  moveChat,
  onOwner,
  type MoveAnswer,
  type MoveRefusal,
} from "../writes";
import { reach } from "./destinations";

export interface ChatMove {
  readonly computer: ComputerClient;
  readonly task: Task;
  readonly chat: Chat;
  /** The computer the chat leaves. */
  readonly hostId: string;
  readonly target: HostScopeOption;
  readonly noun: string;
  readonly refusalText: (reason: MoveRefusal) => string;
  readonly open: (moved: Chat) => void;
}

export function movedChat({ computer, chat }: ChatMove, hostId: string): Chat {
  return {
    ...chat,
    remoteHostId: hostId === computer.remote?.hostId ? undefined : hostId,
  };
}

function begin(move: ChatMove, operationId: string): void {
  beginChatLiveMove({
    epicId: move.task.id,
    chatId: move.chat.id,
    operationId,
    sourceHostId: move.hostId,
    targetHostId: move.target.hostId,
    targetLabel: move.target.name,
    carriedMessages: null,
    carriedTranscriptWindow: null,
    retry: null,
  });
}

/**
 * Moves the chat, and has its page say so from the moment it is sent. Ending
 * `signal` before that calls the move off, after that it runs on. Null when it
 * was called off, or when a later press took over.
 */
export async function runMove(
  move: ChatMove,
  operationId: string,
  signal: AbortSignal,
  onProgress: (label: string) => void,
): Promise<MoveAnswer | null> {
  const { computer, task, chat, hostId, target, noun } = move;
  try {
    onProgress("Moving…");
    await reach(computer, target, signal, onProgress);
    if (signal.aborted) return null;
    onProgress("Moving…");
    begin(move, operationId);
    const answer = await onOwner(computer, target.hostId, (client) =>
      moveChat(
        client,
        { taskId: task.id, chatId: chat.id, hostId },
        operationId,
        noun,
      ),
    );
    if (isChatLiveMoveSuperseded(task.id, chat.id, operationId)) return null;
    if (answer.kind === "moved") {
      completeChatLiveMoveRequest({
        epicId: task.id,
        chatId: chat.id,
        operationId,
        sourceHostId: hostId,
        ownerHostId: answer.hostId,
        targetLabel: answer.hostId === target.hostId ? target.name : null,
      });
      refreshTask(computer, task.id);
    } else clearChatLiveMoveForOperation(task.id, chat.id, operationId);
    return answer;
  } catch (error) {
    failChatLiveMove({
      epicId: task.id,
      chatId: chat.id,
      operationId,
      sourceHostId: hostId,
      targetHostId: target.hostId,
      targetLabel: target.name,
      errorMessage: moveFailure(move, error),
      retry: () => void moveAgain(move),
    });
    throw error;
  }
}

export function moveFailure({ noun }: ChatMove, error: unknown): string {
  return failureText(error, `Couldn’t continue this ${noun} there.`);
}

/** Says how a move ended that no screen is showing any more. */
export function reportMove(move: ChatMove, answer: MoveAnswer): void {
  switch (answer.kind) {
    case "moved":
      return toast({
        message: `Moved to ${move.target.name}.`,
        action: {
          label: "Open",
          onPress: () => move.open(movedChat(move, answer.hostId)),
        },
      });
    case "refused":
      return toast({
        tone: "error",
        message: move.refusalText(answer.reason),
      });
    case "ended":
      return toast({ tone: "error", message: answer.message });
  }
}

/** Retry, pressed in the chat, whose page says so if it fails again. */
async function moveAgain(move: ChatMove): Promise<void> {
  const operationId = globalThis.crypto.randomUUID();
  begin(move, operationId);
  const run = new AbortController();
  try {
    const answer = await runMove(
      move,
      operationId,
      run.signal,
      () => undefined,
    );
    if (answer !== null) reportMove(move, answer);
  } catch {
    return;
  } finally {
    run.abort();
  }
}
