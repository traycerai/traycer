import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { whenTaskChatReady } from "@/components/task-bots/task-panel/when-task-chat-ready";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { retireStaleTerminalTiles } from "@/lib/canvas/tile-open/retire-stale-terminal-tiles";
import type { NotificationNavigate } from "@/lib/notifications";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const TASK_TOOK_TOO_LONG =
  "Couldn't open the chat: the task took too long to load.";

/** A chat, for a caller that knows nothing else of its task. */
export interface ChatInTask {
  readonly taskId: string;
  readonly chatId: string;
}

/** Opens the task, and runs `act` once its chat list holds the chat. */
export function openTaskForChat(
  navigate: NotificationNavigate,
  { taskId, chatId }: ChatInTask,
  act: (handle: OpenEpicStoreHandle, chat: ChatProjection) => void,
): void {
  navigateToTabIntent(
    navigate,
    openOrFocusEpicIntent({ epicId: taskId, focus: undefined }),
    undefined,
  );
  whenTaskChatReady(taskId, chatId, act, {
    message: TASK_TOOK_TOO_LONG,
    retry: () => openTaskForChat(navigate, { taskId, chatId }, act),
  });
}

/**
 * Opens a chat as the task's own list opens it. The jump to `target` is parked
 * for the tile that shows it: the owner's live tile, or the session host's
 * published copy when the owner cannot serve it.
 */
export function openChatInTaskAt(
  navigate: NotificationNavigate,
  { taskId, chatId }: ChatInTask,
  target: ChatTranscriptJumpTarget,
): void {
  openTaskForChat(navigate, { taskId, chatId }, (handle, chat) => {
    // The list holds it as a chat, so a terminal tile left with its id
    // from before it became one would take the open and never the jump.
    retireStaleTerminalTiles(taskId, chatId, chat.hostId);
    if (!openTaskChat(taskId, chatId, null)) return;
    const { node: tile } = taskChatTileRef({
      taskId,
      chatId,
      name: chat.title,
      ownerHostId: chat.hostId,
      ownerUserId: listedChatOwner(taskId, {
        id: chatId,
        hostId: chat.hostId ?? handle.hostId,
      }),
      sessionHostId: handle.hostId,
    });
    useChatTranscriptJumpStore
      .getState()
      .requestJump(tile.hostId, chatId, target);
  });
}
