import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { openChatInTaskAt } from "@/components/task-bots/task-panel/open-chat-in-task";
import type { SavedByAgent } from "@/lib/skill-store/skill-store-answers";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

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
      openChatInTaskAt(navigate, agent, {
        kind: "block",
        blockId: agent.blockId,
      });
    },
    [close, navigate],
  );
}
