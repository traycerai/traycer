import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { whenTaskChatReady } from "@/components/task-bots/task-panel/when-task-chat-ready";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import {
  routeNotificationForHost,
  type NotificationNavigate,
} from "@/lib/notifications";
import type { SavedByAgent } from "@/lib/skill-store/skill-store-answers";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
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
  const effectiveHostId = useEffectiveHostId();
  const { close } = useSystemTabModalActions();
  return useCallback(
    (agent: SavedByAgent) => {
      close();
      openSkillSaveInChat(navigate, agent, effectiveHostId);
    },
    [close, effectiveHostId, navigate],
  );
}

/**
 * A chat opens, and takes a jump, on the computer it lives on, and the save
 * names only the task, the chat and the block. The task's chat list knows the
 * computer, so the task opens first, and once its list holds the chat, the
 * chat opens on that computer at the save's `tool_call` block. That last step
 * is the route a feedback draft's notification takes to the `tool_call` block
 * it names, reused rather than restated: it focuses the chat's tile on that
 * computer or opens one bound to it, and parks the block jump the tile lands
 * and highlights.
 */
function openSkillSaveInChat(
  navigate: NotificationNavigate,
  agent: SavedByAgent,
  effectiveHostId: string | null,
): void {
  navigateToTabIntent(
    navigate,
    openOrFocusEpicIntent({ epicId: agent.taskId, focus: undefined }),
    undefined,
  );
  whenTaskChatReady(
    agent.taskId,
    agent.chatId,
    (_handle, chat) => {
      routeNotificationForHost(
        navigate,
        {
          kind: "feedbackDraft",
          epicId: agent.taskId,
          chatId: agent.chatId,
          blockId: agent.blockId,
        },
        Date.now(),
        { originHostId: chat.hostId, effectiveHostId },
      );
    },
    {
      message: TASK_TOOK_TOO_LONG,
      retry: () => {
        openSkillSaveInChat(navigate, agent, effectiveHostId);
      },
    },
  );
}
