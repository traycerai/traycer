import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { whenTaskChatReady } from "@/components/task-bots/task-panel/when-task-chat-ready";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { retireStaleTerminalTiles } from "@/lib/canvas/tile-open/retire-stale-terminal-tiles";
import type { NotificationNavigate } from "@/lib/notifications";
import type { SavedByAgent } from "@/lib/skill-store/skill-store-answers";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const TASK_TOOK_TOO_LONG =
  "Couldn't open the chat: the task took too long to load.";

/**
 * Opens the chat of the agent whose save made a skill version, scrolled to
 * the card the save left there and highlighted. Settings closes, since the
 * chat shows in its task.
 */
export function useOpenSkillSaveInChat(): (agent: SavedByAgent) => void {
  const navigate = useNavigate();
  const { close } = useSystemTabModalActions();
  return useCallback(
    (agent: SavedByAgent) => {
      close();
      openSkillSaveInChat(navigate, agent);
    },
    [close, navigate],
  );
}

/**
 * The save names only the task, the chat and the block, so the task opens
 * first; once its chat list holds the chat, the chat opens as the task's own
 * list opens it, and the jump to the save's block is parked for the tile
 * that shows it: the owner's live tile, or the session host's published copy
 * when the owner cannot serve it.
 */
function openSkillSaveInChat(
  navigate: NotificationNavigate,
  agent: SavedByAgent,
): void {
  navigateToTabIntent(
    navigate,
    openOrFocusEpicIntent({ epicId: agent.taskId, focus: undefined }),
    undefined,
  );
  whenTaskChatReady(
    agent.taskId,
    agent.chatId,
    (handle, chat) => {
      // The list holds it as a chat, so a terminal tile left with its id
      // from before it became one would take the open and never the jump.
      retireStaleTerminalTiles(agent.taskId, agent.chatId, chat.hostId);
      if (!openTaskChat(agent.taskId, agent.chatId, null)) return;
      const tile = taskChatTileRef({
        taskId: agent.taskId,
        chatId: agent.chatId,
        name: chat.title,
        ownerHostId: chat.hostId,
        ownerUserId: chat.userId,
        sessionHostId: handle.hostId,
      });
      useChatTranscriptJumpStore
        .getState()
        .requestJump(tile.hostId, agent.chatId, {
          kind: "block",
          blockId: agent.blockId,
        });
    },
    {
      message: TASK_TOOK_TOO_LONG,
      retry: () => openSkillSaveInChat(navigate, agent),
    },
  );
}
